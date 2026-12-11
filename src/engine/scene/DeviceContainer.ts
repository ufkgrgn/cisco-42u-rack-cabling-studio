// ============================================================================
// DeviceContainer: 3-Tier Multi-LOD Device Twin
// Uses lazy DETAILED faceplate construction + PortAtlas shared GraphicsContext
// + deterministic parametric port coordinates (assignParametricPortCoords).
// ============================================================================

import { Container, DestroyOptions, Graphics, Text } from 'pixi.js';
import type { DeviceInstance, DeviceCatalogItem, PortDefinition } from '../../core/types';
import { assignParametricPortCoords } from '../../core/catalog/faceplateLayout';
import { createPortGlyph } from './PortAtlas';
import { LODTier } from './types';

export interface ResolvedDevicePort {
  readonly id: string;
  readonly name: string;
  readonly type: PortDefinition['type'];
  readonly xPct: number;
  readonly yPct: number;
  readonly x: number;
  readonly y: number;
}

export class DeviceContainer extends Container {
  private _instance: DeviceInstance;
  public readonly catalogItem: DeviceCatalogItem;
  public readonly uHeight: number;
  public readonly heightPx: number;
  public readonly widthPx = 528; // 480px chassis + 2 * 24px rack ears

  // Sub-containers for zero-GC LOD switching
  public overviewView: Container;
  public standardView: Container;
  public detailedView: Container;

  public activeFace: 'front' | 'rear' = 'front';
  public currentLOD: LODTier | null = null;
  private _isSelected = false;
  private _selectionBorder: Graphics;
  private _detailedBuilt = false;
  private _resolvedPorts: ResolvedDevicePort[] = [];

  constructor(instance: DeviceInstance, catalogItem: DeviceCatalogItem) {
    super();
    this._instance = instance;
    this.catalogItem = catalogItem;
    this.uHeight = instance.uHeight || catalogItem.u || 1;
    this.heightPx = this.uHeight * 32;

    this.overviewView = new Container();
    this.standardView = new Container();
    this.detailedView = new Container();
    this._selectionBorder = new Graphics();

    this.addChild(this.overviewView);
    this.addChild(this.standardView);
    this.addChild(this.detailedView);
    this.addChild(this._selectionBorder);

    this.buildOverview();
    this.buildStandard();
    // Lazy DETAILED build: do NOT eagerly build detailedView in constructor

    // Default to standard view
    this.setLOD(LODTier.STANDARD, true);
  }

  public get instance(): DeviceInstance {
    return this._instance;
  }

  public get isDetailedBuilt(): boolean {
    return this._detailedBuilt;
  }

  /**
   * Returns the resolved parametric local coordinates for ports rendered in `detailedView`.
   * Empty until `buildDetailed()` runs on first `LODTier.DETAILED` transition.
   */
  public getResolvedPorts(): readonly ResolvedDevicePort[] {
    return this._resolvedPorts;
  }

  /**
   * Synchronizes the backing DeviceInstance reference when a device is moved or updated
   * without recreating the Pixi container.
   */
  public updateInstance(instance: DeviceInstance): void {
    const faceChanged = this._instance.face !== instance.face;
    this._instance = instance;
    if (faceChanged) {
      this.rebuildAllViews();
    }
  }

  public setActiveFace(face: 'front' | 'rear'): void {
    if (this.activeFace === face) return;
    this.activeFace = face;
    this.rebuildAllViews();
  }

  public setViewFace(face: 'front' | 'rear'): void {
    this.setActiveFace(face);
  }

  private clearDetailedView(): void {
    for (let i = this.detailedView.children.length - 1; i >= 0; i--) {
      const c = this.detailedView.children[i];
      if (c) {
        this.detailedView.removeChild(c);
        // Preserve shared PortAtlas GraphicsContext instances
        c.destroy({ children: true, context: false });
      }
    }
    this._detailedBuilt = false;
    this._resolvedPorts = [];
  }

  private rebuildAllViews(): void {
    for (let i = this.overviewView.children.length - 1; i >= 0; i--) {
      const c = this.overviewView.children[i];
      if (c) {
        this.overviewView.removeChild(c);
        c.destroy({ children: true });
      }
    }
    for (let i = this.standardView.children.length - 1; i >= 0; i--) {
      const c = this.standardView.children[i];
      if (c) {
        this.standardView.removeChild(c);
        c.destroy({ children: true });
      }
    }
    // Invalidate detailedView lazily; it will only rebuild immediately if currently at DETAILED LOD
    this.clearDetailedView();

    this.buildOverview();
    this.buildStandard();
    this.setLOD(this.currentLOD ?? LODTier.STANDARD, true);
  }

  public setLOD(tier: LODTier, force = false, deferDetailedBuild = false): void {
    const needsSyncDetailBuild =
      tier === LODTier.DETAILED && !deferDetailedBuild && !this._detailedBuilt;
    if (!force && !needsSyncDetailBuild && this.currentLOD === tier) {
      return;
    }
    this.currentLOD = tier;
    switch (tier) {
      case LODTier.OVERVIEW:
        this.overviewView.visible = true;
        this.standardView.visible = false;
        this.detailedView.visible = false;
        break;
      case LODTier.STANDARD:
        this.overviewView.visible = false;
        this.standardView.visible = true;
        this.detailedView.visible = false;
        break;
      case LODTier.DETAILED:
        if (!this._detailedBuilt && !deferDetailedBuild) {
          this.buildDetailed();
        }
        this.overviewView.visible = false;
        this.standardView.visible = true;
        this.detailedView.visible = true;
        break;
    }
  }

  /**
   * Builds detailed port geometry if not already built and not destroyed.
   * Returns true if a build was performed, false if already built or destroyed.
   */
  public ensureDetailedBuilt(): boolean {
    if (this.destroyed || this._detailedBuilt) {
      return false;
    }
    this.buildDetailed();
    return true;
  }

  public setSelected(selected: boolean): void {
    this._isSelected = selected;
    this._selectionBorder.clear();
    if (selected) {
      this._selectionBorder
        .rect(0, 0, this.widthPx, this.heightPx)
        .stroke({ color: 0x38bdf8, width: 2 });
    }
  }

  public get isSelected(): boolean {
    return this._isSelected;
  }

  public override destroy(options?: DestroyOptions): void {
    // Ensure port glyphs sharing PortAtlas contexts are detached safely before destroy(true)
    this.clearDetailedView();
    super.destroy(options);
  }

  private buildOverview(): void {
    const g = new Graphics();
    // Solid category-colored silhouette bar
    const catColor = this.getCategoryColor(this.catalogItem.category);
    g.rect(24, 0, 480, this.heightPx)
      .fill({ color: catColor, alpha: 0.85 })
      .stroke({ color: 0x334155, width: 1 });
    this.overviewView.addChild(g);
  }

  private buildStandard(): void {
    const g = new Graphics();
    const isViewingRearOfFrontDevice = this.activeFace === 'rear' && this._instance.face === 'front';

    if (isViewingRearOfFrontDevice) {
      // Rear metallic chassis facia with fan exhaust and PSU outlines
      g.roundRect(24, 0, 480, this.heightPx, 2)
        .fill({ color: 0x111622 })
        .stroke({ color: 0x2b394f, width: 1 });

      // Left and right mounting ears
      g.rect(0, 0, 24, this.heightPx).fill({ color: 0x1f293d });
      g.rect(504, 0, 24, this.heightPx).fill({ color: 0x1f293d });

      // Screw holes in ears
      for (let u = 0; u < this.uHeight; u++) {
        const cy = u * 32 + 16;
        g.circle(12, cy, 3).fill({ color: 0x475569 });
        g.circle(516, cy, 3).fill({ color: 0x475569 });
      }

      // PSU bay outline
      g.rect(380, 4, 100, Math.max(16, this.heightPx - 8))
        .fill({ color: 0x090d14 })
        .stroke({ color: 0x1e293b, width: 1 });

      // Fan exhaust grilles
      const fanRadius = Math.min(11, Math.max(6, (this.heightPx - 8) / 2));
      g.circle(280, this.heightPx / 2, fanRadius)
        .fill({ color: 0x090d14 })
        .stroke({ color: 0x334155, width: 1 });
      if (this.heightPx >= 64) {
        g.circle(320, this.heightPx / 2, fanRadius)
          .fill({ color: 0x090d14 })
          .stroke({ color: 0x334155, width: 1 });
      }

      this.standardView.addChild(g);

      // Rear label
      const label = new Text({
        text: `${this.catalogItem.id} [REAR]`,
        style: { fill: 0x94a3b8, fontSize: 10, fontFamily: 'monospace', fontWeight: 'bold' },
        resolution: 1,
      });
      label.position.set(34, Math.max(0, (this.heightPx - 12) / 2));
      this.standardView.addChild(label);
      return;
    }

    const isSwitch = this.catalogItem.category === 'switch' || this.catalogItem.category === 'fiber-switch';
    const isPatch = this.catalogItem.category === 'patch' || this.catalogItem.category === 'patch-panel';

    // Chassis body
    const bodyColor = isSwitch ? 0x141d2a : isPatch ? 0x17110c : 0x151c28;
    g.roundRect(24, 0, 480, this.heightPx, 2)
      .fill({ color: bodyColor })
      .stroke({ color: isSwitch ? 0x29384e : isPatch ? 0xf97316 : 0x1e2634, width: 1 });

    // Left and right mounting ears
    g.rect(0, 0, 24, this.heightPx).fill({ color: 0x1f293d });
    g.rect(504, 0, 24, this.heightPx).fill({ color: 0x1f293d });

    // Screw holes in ears
    for (let u = 0; u < this.uHeight; u++) {
      const cy = u * 32 + 16;
      g.circle(12, cy, 3).fill({ color: 0x475569 });
      g.circle(516, cy, 3).fill({ color: 0x475569 });
    }

    // Category accent stripe
    const catColor = isPatch ? 0xf97316 : this.getCategoryColor(this.catalogItem.category);
    g.rect(26, 0, 4, this.heightPx).fill({ color: catColor });

    // Major port outlines / blocks (starts at X=104 to leave 74px bezel space, matching switches)
    const portCount = this.catalogItem.ports?.length || 0;
    if (portCount > 0) {
      const blockWidth = Math.min(370, portCount * 7.5);
      if (isPatch) {
        // Signature white write-on identification label strip on patch panels with orange accent
        g.rect(104, 4, blockWidth, 3.5).fill({ color: 0xfff7ed });
        g.rect(104, 8.5, blockWidth, this.heightPx - 12.5)
          .fill({ color: 0x11151e })
          .stroke({ color: 0xf97316, width: 1 });
      } else {
        g.rect(104, 4, blockWidth, this.heightPx - 8)
          .fill({ color: 0x090e16 })
          .stroke({ color: 0x1e2a3c, width: 1 });
      }
    }

    this.standardView.addChild(g);

    // Label: Model Name & U Badge
    const label = new Text({
      text: `${this.catalogItem.id} [${this.uHeight}U]`,
      style: { fill: 0xe2e8f0, fontSize: 10, fontFamily: 'monospace', fontWeight: 'bold' },
      resolution: 1,
    });
    label.position.set(34, Math.max(0, (this.heightPx - 12) / 2));
    this.standardView.addChild(label);
  }

  private buildDetailed(): void {
    this.clearDetailedView();

    let rawPorts: PortDefinition[] = this.catalogItem.ports || [];
    let defaultFacing: 'front' | 'rear' = 'front';

    if (this.activeFace === 'rear') {
      if (this._instance.face === 'front') {
        rawPorts = this.catalogItem.rearPorts || [];
        defaultFacing = 'rear';
      } else {
        rawPorts = this.catalogItem.ports || [];
        defaultFacing = 'front';
      }
    } else if (this._instance.face === 'rear') {
      rawPorts = [];
    }

    if (rawPorts.length === 0) {
      this._detailedBuilt = true;
      return;
    }

    // Deterministic parametric [0, 1] layout eliminating hardcoded port position drift
    const parametricPorts = assignParametricPortCoords(rawPorts, this.uHeight, {
      preserveExisting: true,
      category: this.catalogItem.category,
      defaultFacing,
    });

    const resolved: ResolvedDevicePort[] = [];

    for (let i = 0; i < parametricPorts.length; i++) {
      const port = parametricPorts[i]!;
      const xPct = port.xPct ?? 0.5;
      const yPct = port.yPct ?? 0.5;
      const px = 24 + xPct * 480;
      const py = yPct * this.heightPx;

      const glyph = createPortGlyph(port.type, px, py, port.id);
      this.detailedView.addChild(glyph);

      resolved.push({
        id: port.id,
        name: port.name,
        type: port.type,
        xPct,
        yPct,
        x: px,
        y: py,
      });
    }

    this._resolvedPorts = resolved;
    this._detailedBuilt = true;
  }

  private getCategoryColor(category?: string): number {
    switch (category) {
      case 'router':
        return 0x3b82f6; // Blue
      case 'switch':
      case 'fiber-switch':
        return 0x00bceb; // Cisco Brand Cyan
      case 'server':
        return 0x10b981; // Emerald
      case 'patch':
      case 'patch-panel':
        return 0xf97316; // Industrial Amber / Orange
      case 'fiber':
        return 0x38bdf8; // Sky Blue
      case 'pdu':
        return 0xf59e0b; // Amber
      case 'organizer':
        return 0x64748b; // Slate
      default:
        return 0x475569;
    }
  }
}
