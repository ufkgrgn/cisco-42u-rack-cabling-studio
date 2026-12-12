// ============================================================================
// 4-Tier LOD Manager with Hysteresis
// Overview (<0.35x) <-> Standard (0.35x..0.90x) <-> Detailed <-> Micro (>=2x)
// ============================================================================

import { LODTier, detailed as isDetail } from './types';
import { RackContainer } from './RackContainer';
import { DeviceContainer } from './DeviceContainer';

export interface LODThresholds {
  overviewToStandard: number; // 0.35
  standardToOverview: number; // 0.33
  standardToDetailed: number; // 0.90
  detailedToStandard: number; // 0.88
}

export class LODManager {
  public static readonly DEFAULT_DETAIL_BUDGET_MS = 4;

  private _currentTier: LODTier = LODTier.STANDARD;
  private _thresholds: LODThresholds = {
    overviewToStandard: 0.35,
    standardToOverview: 0.33,
    standardToDetailed: 0.90,
    detailedToStandard: 0.88,
  };

  private _detailQueue: DeviceContainer[] = [];
  private owners = new WeakMap<DeviceContainer,RackContainer>();
  private interrupted = new WeakSet<RackContainer>();
  private _detailQueueSet = new Set<DeviceContainer>();
  private _detailQueueHead = 0;
  public detailBuildBudgetMs = LODManager.DEFAULT_DETAIL_BUDGET_MS;

  public get currentTier(): LODTier {
    return this._currentTier;
  }

  public get pendingDetailBuildCount(): number {
    this.pruneQueueHead();
    return Math.max(0, this._detailQueue.length - this._detailQueueHead);
  }

  public hasPendingDetailBuilds(): boolean {
    if (!isDetail(this._currentTier)) {
      return false;
    }
    this.pruneQueueHead();
    return this._detailQueueHead < this._detailQueue.length;
  }

  public clearDetailQueue(): void {
    for (const dev of this._detailQueueSet) {
      const owner = this.owners.get(dev);
      if (owner) this.interrupted.add(owner);
    }
    this._detailQueue = [];
    this._detailQueueSet.clear();
    this._detailQueueHead = 0;
  }

  private pruneQueueHead(): void {
    while (this._detailQueueHead < this._detailQueue.length) {
      const dev = this._detailQueue[this._detailQueueHead]!;
      if (!dev.destroyed && !dev.isDetailedBuilt && isDetail(dev.currentLOD)) {
        return;
      }
      this._detailQueueSet.delete(dev);
      this._detailQueueHead++;
    }
    if (this._detailQueueHead > 0) {
      this.clearDetailQueue();
    }
  }

  private enqueueRackDetailBuilds(rack: RackContainer): void {
    this.interrupted.delete(rack);
    rack.setLOD(this._currentTier, true);

    for (const dev of rack.deviceMap.values()) {
      if (!dev.isDetailedBuilt && !dev.destroyed && !this._detailQueueSet.has(dev)) {
        this.owners.set(dev,rack);
        this._detailQueueSet.add(dev);
        this._detailQueue.push(dev);
      }
    }
  }

  /**
   * Processes queued DeviceContainer detailed port builds within the given millisecond budget.
   */
  public processDetailQueue(budgetMs = this.detailBuildBudgetMs): number {
    if (!isDetail(this._currentTier)) {
      if (this._detailQueueHead < this._detailQueue.length) {
        this.clearDetailQueue();
      }
      return 0;
    }

    if (budgetMs <= 0 || this._detailQueueHead >= this._detailQueue.length) {
      return 0;
    }

    const now = typeof performance !== 'undefined' ? () => performance.now() : () => Date.now();
    const start = now();
    let builtCount = 0;

    while (this._detailQueueHead < this._detailQueue.length) {
      // Build at least one item per non-empty tick so progress never stalls on slow frames
      if (builtCount > 0 && now() - start >= budgetMs) {
        break;
      }

      const dev = this._detailQueue[this._detailQueueHead++]!;
      this._detailQueueSet.delete(dev);

      if (dev.destroyed || dev.isDetailedBuilt || !isDetail(dev.currentLOD)) {
        continue;
      }

      const owner = this.owners.get(dev);
      if (owner && !owner.visible) {
        this.interrupted.add(owner);
        continue;
      }
      dev.ensureDetailedBuilt();
      builtCount++;
    }

    if (this._detailQueueHead >= this._detailQueue.length) {
      this.clearDetailQueue();
    } else if (this._detailQueueHead > 64) {
      this._detailQueue = this._detailQueue.slice(this._detailQueueHead);
      this._detailQueueHead = 0;
    }

    return builtCount;
  }

  /**
   * Evaluates scale with hysteresis to prevent rapid flickering
   */
  public evaluateScale(scale: number): { changed: boolean; tier: LODTier } {
    let nextTier = this._currentTier;

    switch (this._currentTier) {
      case LODTier.OVERVIEW:
        if (scale >= this._thresholds.overviewToStandard) {
          nextTier = scale >= this._thresholds.standardToDetailed ? LODTier.DETAILED : LODTier.STANDARD;
        }
        break;

      case LODTier.STANDARD:
        if (scale < this._thresholds.standardToOverview) {
          nextTier = LODTier.OVERVIEW;
        } else if (scale >= this._thresholds.standardToDetailed) {
          nextTier = LODTier.DETAILED;
        }
        break;

      case LODTier.MICRO:
      case LODTier.DETAILED:
        if (scale < this._thresholds.detailedToStandard) {
          nextTier = scale < this._thresholds.standardToOverview ? LODTier.OVERVIEW : LODTier.STANDARD;
        }
        break;
    }

    if (scale>=2) nextTier=LODTier.MICRO;
    else if (this._currentTier===LODTier.MICRO && scale<1.96 && isDetail(nextTier)) nextTier=LODTier.DETAILED;
    const changed = nextTier !== this._currentTier;
    this._currentTier = nextTier;
    if (changed && !isDetail(nextTier)) {
      this.clearDetailQueue();
    }
    return { changed, tier: nextTier };
  }

  /**
   * Propagates LOD changes to all visible rack containers (or all racks if force=true).
   * Direct calls (deferDetailedBuild = false) and force=true remain synchronous.
   */
  public applyLOD(
    racks: Iterable<RackContainer>,
    force = false,
    deferDetailedBuild = false
  ): void {
    if (!isDetail(this._currentTier) || force || !deferDetailedBuild) {
      if (!isDetail(this._currentTier) || force) {
        this.clearDetailQueue();
      }
      for (const rack of racks) {
        if (rack.visible || force) {
          rack.setLOD(this._currentTier);
        }
      }
      return;
    }

    for (const rack of racks) {
      if (rack.visible) {
        this.enqueueRackDetailBuilds(rack);
      }
    }
  }

  /**
   * Synchronizes culled racks that become visible to the active LOD tier.
   */
  public syncVisibleRacks(racks: Iterable<RackContainer>, deferDetailedBuild = false): void {
    const shouldDefer = deferDetailedBuild && isDetail(this._currentTier);
    for (const rack of racks) {
      if (rack.visible && (rack.currentLOD !== this._currentTier || (shouldDefer && this.interrupted.has(rack)))) {
        if (shouldDefer) {
          this.enqueueRackDetailBuilds(rack);
        } else {
          rack.setLOD(this._currentTier);
        }
      }
    }
  }
}
