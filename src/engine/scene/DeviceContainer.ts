// ============================================================================
// DeviceContainer: 3-Tier Multi-LOD Device Twin
// Uses lazy DETAILED faceplate construction + PortAtlas shared GraphicsContext
// + deterministic parametric port coordinates (assignParametricPortCoords).
// ============================================================================

import { measureRows } from './FaceplateArtwork';
import { acquirePlate, releasePlate } from './FaceplateTexture';
import { Container, DestroyOptions, Graphics, Sprite, Text } from 'pixi.js';
import type { DeviceInstance, DeviceCatalogItem, PortDefinition } from '../../core/types';
import { computeParametricPortGeometry } from '../../core/catalog/faceplateLayout';
import { createPortGlyph, getPortGlyphSpec, rj45Width } from './PortAtlas';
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
  private heat?: Graphics;
  private _selectionBorder: Graphics;
  private _portBays: Graphics;
  private sharedPlate = false;
  private _detailedBuilt = false;
  private _detailLabelScale = 1;
  private _labelWidth = 0;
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
    this._portBays = new Graphics();

    this.addChild(this.overviewView);
    this.addChild(this.standardView);
    this.addChild(this._portBays);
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
    const faceChanged = this._instance.face !== instance.face || this._instance.customLabel !== instance.customLabel;
    this._instance = instance;
    if (faceChanged) {
      this.rebuildFaceViews();
    }
  }

  public setActiveFace(face: 'front' | 'rear'): void {
    if (this.activeFace === face) return;
    this.activeFace = face;
    this.rebuildFaceViews();
  }

  public setViewFace(face: 'front' | 'rear'): void {
    this.setActiveFace(face);
  }

  private clearDetailedView(): void {
    this._portBays.clear();
    for (let i = this.detailedView.children.length - 1; i >= 0; i--) {
      const c = this.detailedView.children[i];
      if (c) {
        this.detailedView.removeChild(c);
        // Preserve shared PortAtlas GraphicsContext instances
        c.destroy({ children: true, context: false });
      }
    }
    if (this.sharedPlate) releasePlate(this.catalogItem);
    this.sharedPlate = false;
    this._detailedBuilt = false;
    this._detailLabelScale = 1;
    this._resolvedPorts = [];
  }

  private rebuildFaceViews(): void {
    for (let i = this.standardView.children.length - 1; i >= 0; i--) {
      const c = this.standardView.children[i];
      if (c) {
        this.standardView.removeChild(c);
        c.destroy({ children: true });
      }
    }
    this.clearDetailedView();
    this.buildStandard();
    this.setLOD(this.currentLOD ?? LODTier.STANDARD, true, true);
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
    this._portBays.visible = tier === LODTier.DETAILED;
    this.updateModelLabel();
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
    this.updateModelLabel();
    return true;
  }

  private updateModelLabel(): void {
    const label = this.standardView.children[1];
    const preview = this.standardView.children[2];
    if (preview) preview.visible = !this._detailedBuilt || !this._resolvedPorts.length || this.currentLOD !== LODTier.DETAILED;
    if (label) {
      const scale = this.currentLOD === LODTier.DETAILED ? this._detailLabelScale : 1;
      label.visible = scale >= .48;
      label.scale.set(scale);
    }
  }

  public showPower(enabled: boolean): void {
    if (!enabled) {
      if (this.heat) this.heat.visible = false;
      return;
    }
    const watts = this.instance.powerWatts ?? this.catalogItem.powerWatts;
    if (!this.heat) this.heat = this.addChildAt(new Graphics(), this.children.length - 1);
    this.heat.visible = true;
    this.heat.clear();
    if (watts == null) return;
    const load = Math.min(1, watts / this.uHeight / 500);
    const color = load < .25 ? 0x4aa8ff : load < .5 ? 0x38c99a : load < .75 ? 0xf5b94c : 0xf06b75;
    this.heat.rect(24, 1, 480, this.heightPx - 2).fill({color, alpha:.34})
      .rect(24, this.heightPx - 4, 480 * load, 3).fill({color});
  }

  public setSelected(selected: boolean): void {
    if (selected === this._isSelected) return;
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
    if (this.activeFace !== this._instance.face) {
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
        text: `${this.catalogItem.modelTag || this.catalogItem.name} · Arka`,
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
    const sku = this.catalogItem.modelTag || this.catalogItem.name;
    const nexus = /nexus|^N[23579]K/i.test(sku);
    const bodyColor = nexus ? 0x27323b : /C?9200/i.test(sku) ? 0x65767b
      : /C?9300/i.test(sku) ? 0x485e67 : /C?9500/i.test(sku) ? 0x38434c
      : isSwitch ? 0x3e4b50 : isPatch ? 0x22282b : 0x252e38;
    g.roundRect(24, 0, 480, this.heightPx, 2)
      .fill({ color: bodyColor })
      .stroke({ color: 0x10161b, width: 1 });
    g.rect(26, 1, 476, 1).fill({ color: 0xffffff, alpha: 0.22 });
    g.rect(26, this.heightPx - 3, 476, 2).fill({ color: 0x080d10, alpha: 0.62 });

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

    const labelWidth = this.catalogItem.ports.length || ['organizer', 'server'].includes(this.catalogItem.category) ? 164 : 448;
    for (const x of [12, 516]) {
      g.circle(x, 16, 4).fill(0x83909a).circle(x, 16, 3).fill(0x39434c);
      g.rect(x - 2, 15.5, 4, 1).fill(0x101318);
    }
    // The layout preview stays legible when individual ports are below the detail threshold.
    if (isSwitch && this.catalogItem.manufacturer === 'Cisco') {
      g.rect(34, 19, 24, 7).fill({ color: 0x222d31 });
      for (let i = 0; i < 4; i++) {
        g.circle(38 + i * 5, 22.5, 1).fill({ color: i === 0 ? 0x82bd87 : 0x575e56 });
      }
    }
    this.standardView.addChild(g);
    const model = this.instance.customLabel || this.catalogItem.modelTag || this.catalogItem.name;
    const fontSize = !this.catalogItem.ports.length && model.length > 17
      ? Math.max(10, Math.min(15, labelWidth / (model.length * .62))) : 15;
    const charWidth = fontSize * 0.62;
    const maxChars = Math.floor(labelWidth / charWidth + .001);
    const text = model.length > maxChars ? model.slice(0, maxChars - 1) + '…' : model;
    this._labelWidth = text.length * charWidth;
    const label = new Text({
      text,
      style: { fill: 0xe2e8f0, fontSize, fontFamily: 'monospace', fontWeight: '600' },
      resolution: 2,
    });
    label.position.set(34, isSwitch ? 3 : Math.max(0, (this.heightPx - 16) / 2));
    this.standardView.addChild(label);
    // At planning scale draw a compact schematic bank, never a second picking surface.
    const preview = new Graphics();
    this.standardView.addChild(preview);
    if (isSwitch || isPatch || nexus) {
      const rows = this.catalogItem.ports.length > 28 ? 2 : 1;
      const columns = Math.ceil(this.catalogItem.ports.length / rows);
      const step = Math.min(18, 272 / Math.max(1, columns));
      for (let i = 0; i < this.catalogItem.ports.length; i++) {
        const port = this.catalogItem.ports[i]!;
        const x = 208 + Math.floor(i / rows) * step;
        const y = rows === 1 ? 11 : 5 + i % 2 * 12;
        const width = port.type === 'rj45' ? rj45Width(step) : step * .77;
        preview.rect(x + (step - width) / 2, y, width, 9).fill(0x0b1117)
          .stroke({width: 1, color: /sfp/i.test(port.type) ? 0x90cef1 : 0x85959c});
      }
      if (isPatch) preview.rect(206, 3, 280, 5).fill(0xdee3da);
    } else if (this.catalogItem.category === 'organizer' || this.catalogItem.category === 'server') {
      const server = this.catalogItem.category === 'server';
      for (let x = 214; x < 484; x += server ? 34 : 12) {
        preview.rect(x, 4, server ? 30 : 8, this.heightPx - 8).fill(0x0c1116);
        if (server) preview.rect(x + 3, 8, 3, 3).fill(0x38c99a);
      }
    }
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

    const plateEligible = (this.heightPx === 32 || (this.heightPx === 64 && this.catalogItem.category === 'organizer' && !rawPorts.length))
      && this.activeFace === this.instance.face &&
      ['switch','fiber-switch','compact','patch','patch-panel','organizer'].includes(this.catalogItem.category);
    if (rawPorts.length === 0 && !plateEligible) {
      this._detailedBuilt = true;
      return;
    }

    // Deterministic parametric [0, 1] layout eliminating hardcoded port position drift
    const parametricPorts = computeParametricPortGeometry(rawPorts, this.uHeight, {
      preserveExisting: true,
      category: this.catalogItem.category,
      defaultFacing,
    });

    const banks = new Map<string, { minX: number; maxX: number; minY: number; maxY: number }>();
    const rowPitch = measureRows(parametricPorts);
    if (plateEligible) {
      const resolved = parametricPorts.map(p => ({
        id: p.id, name: p.name, type: p.type, xPct: p.xPct, yPct: p.yPct,
        x: 24+p.xPct*480, y: p.yPct*32,
      }));
      const plate = acquirePlate(this.catalogItem, resolved, rowPitch);
      if (plate) {
        this.sharedPlate = true;
        const sprite = new Sprite(plate.texture);
        sprite.width = this.widthPx;
        sprite.height = this.heightPx;
        this.detailedView.addChild(sprite);
        if (plate.labelWidth) {
          const label = new Text({
            text: this.instance.customLabel || this.catalogItem.modelTag || this.catalogItem.name,
            style: {fontFamily:'Arial',fontWeight:'bold',fontSize:6.5,fill:0xffffff},resolution:4,
          });
          label.anchor.set(.5);
          label.position.set(29+plate.labelWidth/2,24);
          if (label.width > plate.labelWidth-3) label.width = plate.labelWidth-3;
          this.detailedView.addChild(label);
        }
        this._resolvedPorts = resolved;
        this._detailedBuilt = true;
        return;
      }
    }
    // Keep the label in the bezel for layouts that have one. Fully populated
    // layouts retain their model label at standard zoom.
    const firstX = parametricPorts.reduce((min, port) => Math.min(min, 24 + port.xPct * 480), 504);
    const width = this.activeFace === this.instance.face ? this._labelWidth : 200;
    this._detailLabelScale = Math.max(0, Math.min(1, (firstX - 44) / Math.max(1, width)));

    const resolved: ResolvedDevicePort[] = [];

    for (let i = 0; i < parametricPorts.length; i++) {
      const port = parametricPorts[i]!;
      const xPct = port.xPct ?? 0.5;
      const yPct = port.yPct ?? 0.5;
      const px = 24 + xPct * 480;
      const py = yPct * this.heightPx;

      const glyph = createPortGlyph(port.type, px, py, port.id);
      const spec = getPortGlyphSpec(port.type);
      const pitch = rowPitch.get(yPct) ?? Infinity;
      const glyphWidth = spec.key === 'rj45' ? rj45Width(pitch) : Math.min(spec.width, pitch * .8);
      const glyphHeight = Math.min(spec.height, this.heightPx * 0.24);
      glyph.scale.set(glyphWidth / spec.width, glyphHeight / spec.height);
      this.detailedView.addChild(glyph);
      const groupKey = `${port.type}:${port.group ?? ''}`;
      const bank = banks.get(groupKey) ?? { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity };
      bank.minX = Math.min(bank.minX, px - glyphWidth / 2);
      bank.maxX = Math.max(bank.maxX, px + glyphWidth / 2);
      bank.minY = Math.min(bank.minY, py - glyphHeight / 2);
      bank.maxY = Math.max(bank.maxY, py + glyphHeight / 2);
      banks.set(groupKey, bank);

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

    for (const [key, bank] of banks) {
      this._portBays.roundRect(bank.minX - 1, bank.minY - 1, bank.maxX - bank.minX + 2, bank.maxY - bank.minY + 2, 1)
        .fill({ color: 0x171f24 });
      if (/sfp/i.test(key)) this._portBays.stroke({ color: 0xa7bac3, width: 1 });

    }
    // A single vector path for the printed port legends, with no Text nodes per port.
    const patch = (this.catalogItem.category === 'patch' || this.catalogItem.category === 'patch-panel') &&
      resolved.every(port => port.y > 12 && port.y <= this.heightPx / 2);
    if (patch) this._portBays.rect(32, 2, 464, 6).fill(0xd3d9da);
    let drewLegend = false;
    for (const port of resolved) {
      const digits = port.name.match(/(?:^|\D)(\d{1,2})$/)?.[1];
      if (!digits || (rowPitch.get(port.yPct) ?? 0) < 7) continue;
      const y = patch ? 3 : port.yPct <= .5 ? port.y - 9.5 : port.y + 5;
      if (y < .4 || y + 4.4 > this.heightPx) continue;
      drawDigits(this._portBays, digits, port.x, y);
      drewLegend = true;
    }
    if (drewLegend) this._portBays.stroke({color: patch ? 0x19252b : 0xe5eef2, width:.6});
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

const digitMasks = [63, 6, 91, 79, 102, 109, 125, 7, 127, 111];
const segments = [[0,0,2,0],[2,0,2,2],[2,2,2,4],[2,4,0,4],[0,4,0,2],[0,2,0,0],[0,2,2,2]] as const;

function drawDigits(g: Graphics, digits: string, center: number, y: number): void {
  let x = center - (digits.length * 3 - 1) / 2;
  for (const digit of digits) {
    const mask = digitMasks[Number(digit)]!;
    for (let i = 0; i < segments.length; i++) {
      if (!(mask & (1 << i))) continue;
      const [a,b,c,d] = segments[i]!;
      g.moveTo(x+a, y+b).lineTo(x+c, y+d);
    }
    x += 3;
  }
}
