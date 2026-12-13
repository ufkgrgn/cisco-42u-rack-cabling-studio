// ============================================================================
// RackContainer: 42U EIA-310-D Cabinet Twin with RenderGroup Isolation
// Reuses DeviceContainer instances across moves and computes live power/BTU
// overview telemetry via Phase 1's pure calculateRackPowerBudget engine.
// ============================================================================

import { Container, Graphics, Rectangle, Text } from 'pixi.js';
import { RackModel, DeviceCatalogItem } from '../../core/types';
import { calculateRackPowerBudget, RackPowerBudget } from '../../core/domain/powerBudget';
import { DeviceContainer } from './DeviceContainer';
import { LODTier } from './types';

export class RackContainer extends Container {
  public readonly rackId: string;
  public totalU: number;
  public readonly rackWidth = 634; // EIA-310-D: 53 + 24 + 480 + 24 + 53
  public rackHeight: number; // totalU * 32 + 64px
  public activeFace: 'front' | 'rear' = 'front';

  // Sub-containers
  public frameGraphics: Graphics;
  public railsGraphics: Graphics;
  public uSlotsContainer: Container;
  public devicesContainer: Container;
  public badgeContainer: Container; // Overview LOD summary badge
  public highlightGraphics: Graphics;

  public deviceMap = new Map<string, DeviceContainer>();
  public currentLOD = LODTier.STANDARD;

  private _rackName: string;
  private _widthMm: number;
  private _depthMm: number;
  private _maxLoadKg: number;
  private _lastDevices: RackModel['devices'];
  private _lastCatalog: Map<string, DeviceCatalogItem> | undefined;
  private _powerBudget: RackPowerBudget | null = null;
  private _headerTitle: Text | null = null;

  // Sibling of the cable batch in world space. Rack-local render groups have their own transforms.
  public readonly guideLayer = new Container({eventMode:'none'});

  public override destroy(options?: import('pixi.js').DestroyOptions): void {
    super.destroy(options);
    this.guideLayer.destroy({children:true});
  }

  constructor(rack: RackModel) {
    super({
      isRenderGroup: true, // Crucial: isolates GPU batch & transforms!
      cullable: true,
      cullArea: new Rectangle(0, 0, 634, rack.totalU * 32 + 64),
    });

    this.rackId = rack.id;
    this._rackName = rack.name;
    this._widthMm = rack.widthMm ?? 600;
    this._depthMm = rack.depthMm ?? 1000;
    this._maxLoadKg = rack.maxLoadKg ?? 1000;
    this._lastDevices = rack.devices ?? [];
    this.totalU = rack.totalU;
    this.rackHeight = this.totalU * 32 + 64;
    this.position.set(rack.positionX ?? 0, 0);

    this.frameGraphics = new Graphics();
    this.railsGraphics = new Graphics();
    this.uSlotsContainer = new Container();
    this.devicesContainer = new Container({sortableChildren:true});
    this.badgeContainer = new Container();
    this.highlightGraphics = new Graphics();

    this.addChild(this.frameGraphics);
    this.addChild(this.railsGraphics);
    this.addChild(this.uSlotsContainer);
    this.addChild(this.devicesContainer);
    this.addChild(this.badgeContainer);
    this.addChild(this.highlightGraphics);

    this.renderRackFrame(this._rackName);
    this.renderEIAMountingRails();
    this.renderUSlots();
    this.renderOverviewBadge(rack);
    this.setLOD(LODTier.STANDARD);
  }

  public get powerBudget(): RackPowerBudget | null {
    return this._powerBudget;
  }

  public setLOD(tier: LODTier, defer = false): void {
    if (this._headerTitle) this._headerTitle.visible = tier !== LODTier.OVERVIEW;
    this.currentLOD = tier;
    switch (tier) {
      case LODTier.OVERVIEW:
        this.railsGraphics.visible = false;
        this.uSlotsContainer.visible = false;
        this.badgeContainer.visible = true;
        break;
      case LODTier.STANDARD:
      case LODTier.MICRO:
      case LODTier.DETAILED:
        this.railsGraphics.visible = true;
        this.uSlotsContainer.visible = true;
        this.badgeContainer.visible = false;
        break;
    }

    for (const dev of this.deviceMap.values()) {
      dev.setLOD(tier, false, defer);
    }
  }

  public setTotalU(newTotalU: number, name?: string): void {
    if (name) this._rackName = name;
    this.totalU = newTotalU;
    this.rackHeight = newTotalU * 32 + 64;
    this.cullArea = new Rectangle(0, 0, this.rackWidth, this.rackHeight);

    this.renderRackFrame(this._rackName);
    this.renderEIAMountingRails();
    this.renderUSlots();
    this.renderOverviewBadge(this._buildRackSnapshot(), this._lastCatalog);

    // Re-align mounted device containers according to the new totalU
    for (const dev of this.deviceMap.values()) {
      const topUnit = dev.instance.startU + dev.instance.uHeight - 1;
      const localY = 32 + (this.totalU - topUnit) * 32;
      dev.position.set(53, localY);
      dev.guide?.position.copyFrom(dev.position);
    }
  }

  public setActiveFace(face: 'front' | 'rear'): void {
    this.activeFace = face;
    if (this._headerTitle) {
      this._headerTitle.text = `${this._rackName.toUpperCase()} (${this.totalU}U EIA-310-D) [${face.toUpperCase()}]`;
    }
    for (const dev of this.deviceMap.values()) {
      dev.setActiveFace(face);
    }
    this.renderOverviewBadge(this._buildRackSnapshot(), this._lastCatalog);
  }

  public setViewFace(face: 'front' | 'rear'): void {
    this.setActiveFace(face);
  }

  public syncDevices(
    devices: RackModel['devices'],
    catalog: Map<string, DeviceCatalogItem>,
    deferDetailedBuild = false
  ): void {
    const safeDevices = Array.isArray(devices) ? devices : [];
    this._lastDevices = safeDevices;
    this._lastCatalog = catalog;

    const activeInstanceIds = new Set(safeDevices.map((d) => d.instanceId));

    // Remove deleted devices
    for (const [id, container] of this.deviceMap.entries()) {
      if (!activeInstanceIds.has(id)) {
        this.devicesContainer.removeChild(container);
        container.destroy({ children: true });
        this.deviceMap.delete(id);
      }
    }

    // Add or update devices (reusing existing DeviceContainers on instanceId match)
    for (const d of safeDevices) {
      const resolved = catalog.get(d.catalogId);
      const catalogItem = resolved || {
        id: d.catalogId,
        name: d.catalogId,
        category: 'switch',
        u: d.uHeight,
        manufacturer: 'Cisco',
        ports: [],
      };

      let devContainer = this.deviceMap.get(d.instanceId);
      if (devContainer && (devContainer.uHeight !== d.uHeight ||
        devContainer.instance.catalogId !== d.catalogId || (resolved && resolved !== devContainer.catalogItem))) {
        this.devicesContainer.removeChild(devContainer);
        devContainer.destroy({ children: true });
        devContainer = undefined;
      }
      if (!devContainer) {
        devContainer = new DeviceContainer(d, catalogItem, this.guideLayer);
        devContainer.setActiveFace(this.activeFace);
        this.deviceMap.set(d.instanceId, devContainer);
        this.devicesContainer.addChild(devContainer);
      } else {
        // Keep instance reference fresh so moves/updates never leave stale startU/face
        devContainer.updateInstance(d);
      }

      // Position device in EIA-310-D coordinates:
      // X = 53px (left cable channel offset)
      // Y = 32px (top header offset) + (totalU - (startU + uHeight - 1)) * 32px
      const localX = 53;
      const topUnit = d.startU + d.uHeight - 1;
      const localY = 32 + (this.totalU - topUnit) * 32;

      if (devContainer.x !== localX || devContainer.y !== localY) {
        devContainer.position.set(localX, localY);
        devContainer.guide?.position.copyFrom(devContainer.position);
      }
      if (devContainer.currentLOD !== this.currentLOD) {
        devContainer.setLOD(this.currentLOD, false, deferDetailedBuild);
      }
    }

    this.renderOverviewBadge(this._buildRackSnapshot(), catalog);
  }

  public getSlotBounds(startU: number, uHeight: number): { x: number; y: number; width: number; height: number } {
    const topUnit = startU + uHeight - 1;
    return {
      x: this.x + 53,
      y: this.y + 32 + (this.totalU - topUnit) * 32,
      width: 528,
      height: uHeight * 32,
    };
  }

  private _buildRackSnapshot(): RackModel {
    return {
      id: this.rackId,
      name: this._rackName,
      totalU: this.totalU,
      widthMm: this._widthMm,
      depthMm: this._depthMm,
      maxLoadKg: this._maxLoadKg,
      positionX: this.x,
      devices: this._lastDevices,
    };
  }

  private renderRackFrame(name: string): void {
    const g = this.frameGraphics;
    g.clear();

    // Outer Cabinet Silhouette
    g.roundRect(0, 0, this.rackWidth, this.rackHeight, 4)
      .fill({ color: 0x0c1017 })
      .stroke({ color: 0x2b394f, width: 2 });

    // Top Header
    g.rect(0, 0, this.rackWidth, 32).fill({ color: 0x26313c });
    // Bottom Plinth
    g.rect(0, this.rackHeight - 32, this.rackWidth, 32).fill({ color: 0x161f2f });

    // Recessed left/right vertical cable channel troughs (leaves U1..U42 labels at x=1..19 untouched)
    const railH = this.totalU * 32;
    g.rect(20, 32, 32, railH);
    g.rect(582, 32, 32, railH);
    g.fill({ color: 0x070a10 });
    g.rect(20, 32, 1, railH);
    g.rect(613, 32, 1, railH);
    g.fill({ color: 0x1e293b, alpha: 0.65 });
    g.rect(50, 32, 3, railH);
    g.rect(581, 32, 3, railH);
    g.fill({ color: 0x020408, alpha: 0.8 });

    // Header Title
    const titleText = `${name.toUpperCase()} (${this.totalU}U EIA-310-D) [${this.activeFace.toUpperCase()}]`;
    if (!this._headerTitle) {
      this._headerTitle = new Text({
        text: titleText,
        style: { fill: 0x86c6ff, fontSize: 15, fontFamily: 'monospace', fontWeight: 'bold' },
      });
      this._headerTitle.position.set(16, 9);
      this.addChild(this._headerTitle);
    } else {
      this._headerTitle.text = titleText;
    }
  }

  private renderEIAMountingRails(): void {
    const g = this.railsGraphics;
    g.clear();

    // Vertical Left & Right Rails
    g.rect(53, 32, 24, this.totalU * 32);
    g.rect(557, 32, 24, this.totalU * 32);
    g.fill({ color: 0x50565c });
    for (const x of [53,557]) {
      g.rect(x,32,1,this.totalU*32).fill(0x848a92);
      g.rect(x+22,32,2,this.totalU*32).fill(0x272a2e);
    }

    // EIA-310-D standard 3-hole pattern per 1U (Batched into a single fill)
    // Centers at 0.25", 0.875", 1.50" relative to U top (offsets: [4.57, 16.0, 27.43] px)
    const holeOffsets = [4.57, 16.0, 27.43];
    for (let u = 0; u < this.totalU; u++) {
      const yBase = 32 + u * 32;
      holeOffsets.forEach((offset) => {
        g.rect(62, yBase + offset - 1.5, 4, 3);
        g.rect(566, yBase + offset - 1.5, 4, 3);
      });
    }
    g.fill({ color: 0x06080b });
  }

  private renderUSlots(): void {
    for (let i = this.uSlotsContainer.children.length - 1; i >= 0; i--) {
      const child = this.uSlotsContainer.children[i];
      if (child) {
        this.uSlotsContainer.removeChild(child);
        child.destroy({ children: true });
      }
    }
    const g = new Graphics();

    // Batched slot divider lines (Single fill call for all U slots)
    for (let u = 1; u <= this.totalU; u++) {
      const slotY = 32 + (this.totalU - u) * 32;
      g.rect(77, slotY, 480, 1);

      // U Number Label (on left rail)
      const uLabel = new Text({
        text: `U${u}`,
        style: { fill: 0xd6dde6, fontSize: 10, fontFamily: 'monospace' },
        resolution: 2,
      });
      uLabel.position.set(1, slotY + 9);
      this.uSlotsContainer.addChild(uLabel);
    }
    g.fill({ color: 0x2a333c });
    this.uSlotsContainer.addChildAt(g, 0);
  }

  private renderOverviewBadge(rack: RackModel, catalog?: Map<string, DeviceCatalogItem>): void {
    for (let i = this.badgeContainer.children.length - 1; i >= 0; i--) {
      const child = this.badgeContainer.children[i];
      if (child) {
        this.badgeContainer.removeChild(child);
        child.destroy({ children: true });
      }
    }

    const devices = Array.isArray(rack.devices) ? rack.devices : [];
    const safeRack: RackModel = { ...rack, devices };
    const budget = calculateRackPowerBudget(safeRack, catalog);
    this._powerBudget = budget;

    const borderColor =
      budget.status === 'critical'
        ? 0xef4444
        : budget.status === 'warn'
          ? 0xf59e0b
          : 0x38bdf8;

    // Place the summary below the plinth, leaving even a fully occupied rack unobscured.
    const y = this.rackHeight;
    const g = new Graphics();
    g.rect(0, y, this.rackWidth, 126).fill(0x192330);
    g.rect(0, y, this.rackWidth, 4).fill(borderColor);
    this.badgeContainer.addChild(g);
    const pdu = budget.pduUtilizationPct === null ? '' : ' · PDU '+Math.round(budget.pduUtilizationPct)+'%';
    const summary = new Text({
      text: 'Devices: '+devices.length+' · Power: '+Math.round(budget.totalWatts)+'W'+
        '\n'+Math.round(budget.totalBtuPerHour)+' BTU/h'+pdu+
        '\n'+budget.totalAmps.toFixed(1)+' A · Max '+(rack.maxLoadKg || 1000)+' kg',
      style: {fill:0xe0ebf6,fontSize:32,fontFamily:'monospace',lineHeight:38,align:'center'}
    });
    summary.anchor.set(.5);
    summary.position.set(this.rackWidth/2,y+65);
    this.badgeContainer.addChild(summary);
    const title = new Text({
      text: (rack.name.length>18 ? rack.name.slice(0,17)+'…' : rack.name)+' · '+this.totalU+'U '+this.activeFace.toUpperCase(),
      style: {fill:0xe0ebf6,fontSize:30,fontFamily:'monospace',fontWeight:'bold'}
    });
    title.anchor.set(.5);
    title.position.set(this.rackWidth/2,16);
    this.badgeContainer.addChild(title);
  }
}
