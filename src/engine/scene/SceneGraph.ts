import {stackArtwork} from './HardwareArtwork';
import {LODTier} from './types';
// ============================================================================
// SceneGraph: Root Spatial Multi-Rack Coordinator
// ============================================================================

import { Container } from 'pixi.js';
import { RackContainer } from './RackContainer';
import { FrustumCuller } from './FrustumCuller';
import { LODManager } from './LODManager';
import { CableBatchRenderer, CableBatchRenderStats } from './CableBatchRenderer';
import type { CableRenderBatchData } from './CableBatchRenderer';
import { RackModel, DeviceCatalogItem } from '../../core/types';
import { CullingStats } from './types';

export interface SceneViewportUpdateResult {
  culling: CullingStats;
  lodChanged: boolean;
  cables: CableBatchRenderStats;
  pendingDetailBuilds: boolean;
}

export class SceneGraph {
  public worldContainer: Container;
  public backgroundLayer: Container;
  public rackLayer: Container;
  public cablingLayer: Container;
  private readonly guides = new Container();
  public interactionLayer: Container;
  public cableBatchRenderer: CableBatchRenderer;

  public rackContainers = new Map<string, RackContainer>();
  public culler: FrustumCuller;
  public lodManager: LODManager;
  private lodDirty = false;
  private rackModels = new WeakMap<RackContainer, RackModel>();

  constructor() {
    this.worldContainer = new Container({ isRenderGroup: true });

    this.backgroundLayer = new Container();
    this.rackLayer = new Container();
    this.cablingLayer = new Container();
    this.interactionLayer = new Container();

    this.cableBatchRenderer = new CableBatchRenderer(this.cablingLayer);
    this.cablingLayer.addChild(this.cableBatchRenderer);

    this.worldContainer.addChild(this.backgroundLayer);
    this.worldContainer.addChild(this.rackLayer);
    this.worldContainer.addChild(this.cablingLayer);
    this.cablingLayer.addChild(this.guides);
    this.worldContainer.addChild(this.interactionLayer);

    this.culler = new FrustumCuller(100);
    this.lodManager = new LODManager();
  }

  private stacks?:ReturnType<typeof stackArtwork>;
  private syncStacks(){
    this.stacks?.destroy();
    this.stacks=stackArtwork(this.rackContainers,this.activeFace);
    if(this.stacks)this.cableBatchRenderer.addChild(this.stacks);
  }
  public activeFace: 'front' | 'rear' = 'front';

  public setActiveFace(face: 'front' | 'rear'): void {
    if (face === this.activeFace) return;
    this.activeFace = face;
    for (const container of this.rackContainers.values()) {
      container.setActiveFace(face);
    }
    this.syncStacks();
    this.lodDirty = true;
  }

  public setViewFace(face: 'front' | 'rear'): void {
    this.setActiveFace(face);
  }

  public syncRacks(racks: RackModel[], catalog: Map<string, DeviceCatalogItem>, catalogChanged = false): void {
    this.lodDirty = true;
    const activeRackIds = new Set(racks.map((r) => r.id));

    // Remove deleted racks
    for (const [id, container] of this.rackContainers.entries()) {
      if (!activeRackIds.has(id)) {
        this.rackLayer.removeChild(container);
        container.destroy({ children: true });
        this.rackContainers.delete(id);
      }
    }

    // Add or update racks
    racks.forEach((rackModel, idx) => {
      let container = this.rackContainers.get(rackModel.id);
      const targetX =
        rackModel.positionX !== undefined && rackModel.positionX !== 0
          ? rackModel.positionX
          : idx * 754;

      if (!container) {
        container = new RackContainer(rackModel);
        this.guides.addChild(container.guideLayer);
        container.x = targetX;
        container.setActiveFace(this.activeFace);
        this.rackContainers.set(rackModel.id, container);
        this.rackLayer.addChild(container);
      } else {
        container.x = targetX;
        if (container.totalU !== rackModel.totalU || this.rackModels.get(container)?.name !== rackModel.name) {
          container.setTotalU(rackModel.totalU, rackModel.name);
        }
        if (container.activeFace !== this.activeFace) {
          container.setActiveFace(this.activeFace);
        }
      }
      container.guideLayer.position.copyFrom(container.position);
      if (catalogChanged || this.rackModels.get(container) !== rackModel) {
        container.syncDevices(rackModel.devices, catalog, true);
        this.rackModels.set(container, rackModel);
      }
    });
    this.syncStacks();
  }

  public setCableGeometry(geometry: CableRenderBatchData | null): void {
    this.cableBatchRenderer.setGeometry(geometry);
  }

  public setCableHighlight(hoveredCableId: string | null, selectedCableId: string | null): void {
    this.cableBatchRenderer.setHighlight(hoveredCableId, selectedCableId);
  }

  public hasPendingDetailBuilds(): boolean {
    return this.lodManager.hasPendingDetailBuilds() || this.cableBatchRenderer.hasPendingFinish();
  }

  public updateViewport(
    screenWidth: number,
    screenHeight: number,
    cameraZoom: number,
    screenToWorld: (sx: number, sy: number) => { x: number; y: number },
    detailBudgetMs = this.lodManager.detailBuildBudgetMs
  ): SceneViewportUpdateResult {
    // 1. Frustum Culling (Racks)
    const bounds = this.culler.computeViewportBounds(screenWidth, screenHeight, screenToWorld);
    const culling = this.culler.cullRacks(this.rackContainers, bounds);

    // 2. 3-Tier LOD evaluation with time-sliced cold DETAILED port builds
    const { changed } = this.lodManager.evaluateScale(cameraZoom);
    if (changed || this.lodDirty) {
      this.lodManager.applyLOD(this.rackContainers.values(), false, true);
      this.lodDirty = false;
    }
    this.lodManager.syncVisibleRacks(this.rackContainers.values(), true);
    const started = performance.now();
    this.lodManager.processDetailQueue(detailBudgetMs);
    if(this.lodManager.currentTier===LODTier.MICRO) {
      for(const rack of this.rackContainers.values()) {
        if(!rack.visible) continue;
        for(const dev of rack.deviceMap.values()) {
          const y=rack.y+dev.y;
          if(y<=bounds.bottom && y+dev.heightPx>=bounds.top && rack.x+dev.x<bounds.right &&
            rack.x+dev.x+dev.widthPx>bounds.left) dev.showMicro();
        }
      }
    }

    // 3. Batched Cable Frustum Culling & LOD Clarity
    this.cableBatchRenderer.updateViewport(
      {
        minX: bounds.left,
        minY: bounds.top,
        maxX: bounds.right,
        maxY: bounds.bottom,
      },
      this.lodManager.currentTier,
      Math.max(0, detailBudgetMs - (performance.now() - started))
    );
    if(this.stacks)this.stacks.visible=this.lodManager.currentTier!==LODTier.OVERVIEW;
    const cables = this.cableBatchRenderer.getStats();

    return {
      culling,
      lodChanged: changed,
      cables,
      pendingDetailBuilds: this.hasPendingDetailBuilds(),
    };
  }

  public findRackAt(
    worldX: number,
    margin = 40,
    worldY?: number,
    marginY = 50
  ): RackContainer | null {
    for (const rack of this.rackContainers.values()) {
      const inX = worldX >= rack.x - margin && worldX <= rack.x + rack.rackWidth + margin;
      if (!inX) continue;
      if (worldY !== undefined) {
        const inY = worldY >= rack.y - marginY && worldY <= rack.y + rack.rackHeight + marginY;
        if (!inY) continue;
      }
      return rack;
    }
    return null;
  }

  public destroy(): void {
    this.lodManager.clearDetailQueue();
    for (const container of this.rackContainers.values()) {
      if (container.parent) {
        container.parent.removeChild(container);
      }
      if (!container.destroyed) {
        container.destroy({ children: true });
      }
    }
    this.rackContainers.clear();

    if (!this.cableBatchRenderer.destroyed) {
      if (this.cableBatchRenderer.parent) {
        this.cableBatchRenderer.parent.removeChild(this.cableBatchRenderer);
      }
      this.cableBatchRenderer.destroy({ children: true });
    }

    if (!this.worldContainer.destroyed) {
      if (this.worldContainer.parent) {
        this.worldContainer.parent.removeChild(this.worldContainer);
      }
      this.worldContainer.destroy({ children: true });
    }
  }
}
