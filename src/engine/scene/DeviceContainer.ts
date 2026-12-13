import {extraWatts} from '../../core/domain/hardware';
import {hardwareArtwork} from './HardwareArtwork';
import {poeLoad,portInfo,vlanColor} from '../../core/domain/workspaceAnalysis';
import { drawDigits, patchStrips, portNumber } from './PortLegend';
// ============================================================================
// DeviceContainer: 3-Tier Multi-LOD Device Twin
// Uses lazy DETAILED faceplate construction + PortAtlas shared GraphicsContext
// + deterministic parametric port coordinates (assignParametricPortCoords).
// ============================================================================

import { portPreview } from './PortPreview';
import { acquirePlate, releasePlate } from './FaceplateTexture';
import { Container, DestroyOptions, Graphics, GraphicsContext, Sprite, Text } from 'pixi.js';
import type { DeviceInstance, DeviceCatalogItem, PortDefinition } from '../../core/types';
import { createPortGlyph, getPortGlyphSpec, rj45Width } from './PortAtlas';
import { LODTier, detailed as isDetail } from './types';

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
  private rearPlate = false;
  public guide?: Sprite;
  private _detailedBuilt = false;
  private _detailLabelScale = 1;
  private _labelWidth = 0;
  private sockets?: Graphics;
  private standardLabelX=34;
  private standardLabelWidth=0;

  private clearSockets() {
    this.sockets?.destroy({context:false});
    this.sockets=undefined;
  }
  private hardware?:Graphics;
  private refreshHardware(){
    this.hardware?.destroy();
    this.hardware=hardwareArtwork(this.instance,this.catalogItem,this.activeFace);
    if(this.hardware){
      this.hardware.visible=this.currentLOD!==LODTier.OVERVIEW;
      this.addChildAt(this.hardware,this.getChildIndex(this._selectionBorder));
    }
  }
  private _resolvedPorts: ResolvedDevicePort[] = [];

  constructor(instance: DeviceInstance, catalogItem: DeviceCatalogItem, private readonly guides?: Container) {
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
    this.refreshHardware();
    // Lazy DETAILED build: do NOT eagerly build detailedView in constructor

    // Default to standard view
    this.setLOD(LODTier.STANDARD, true);
  }

  public get instance(): DeviceInstance {
    return this._instance;
  }

  // Expose the existing faceplate source without pulling Pixi into inspector imports.
  public lensSource(): OffscreenCanvas | undefined {
    if (this.activeFace!==this.instance.face || !this.sharedPlate) return;
    const plate=this.detailedView.children.find(child=>child instanceof Sprite);
    return plate?.texture.source.resource;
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
    const changed=this._instance!==instance;
    this._instance = instance;
    if(changed&&!faceChanged)this.refreshHardware();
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

  private static readonly microCache=new WeakMap<DeviceCatalogItem,GraphicsContext>();
  private micro?:Graphics;
  // A separate, reusable inspection overlay. Plate and socket coordinates stay fixed.
  public showMicro() {
    if (!this._detailedBuilt || this.micro || !this.visible || !this.sharedPlate || this.rearPlate || !this._resolvedPorts.length) return;
    let context=DeviceContainer.microCache.get(this.catalogItem);
    if (!context) {
      context=new GraphicsContext();
      const copper=this._resolvedPorts.filter(p=>p.type==='rj45');
      const pitch=portPreview(this.catalogItem,this.instance,this.activeFace,this.uHeight).rows;
      // Match the contact pitch and orientation on the base plate.
      for (const p of copper) {
        const w=rj45Width(pitch.get(p.yPct)??Infinity);
        const h=Math.min(w*.84,Math.abs(p.y-16)<2 ? 12 : Math.min(10,Math.abs(p.y-16)*1.96),p.y*2-1,(32-p.y)*2-1);
        const y=p.y>16?p.y-h/2+1.6:p.y+h/2-1.9;
        for(let n=0;n<8;n++)context.rect(p.x+w*(-.316+n*.084),y,w*.046,.42);
      }
      if(copper.length)context.fill({color:0xffedaf,alpha:.68});
      for(const p of copper)context.rect(p.x-1.46,p.y+(p.y>16?1:-1)*2.72,2.92,.28);
      if(copper.length)context.fill(0x8793a2);
      for(let y=1;y<this.heightPx-1;y+=1.4)context.rect(31,y,36,.11);
      context.fill({color:0xffffff,alpha:.22});
      DeviceContainer.microCache.set(this.catalogItem,context);
    }
    this.micro=this.detailedView.addChild(new Graphics({context}));
  }

  private clearDetailedView(): void {
    this.micro=undefined;
    if (this._portBays.parent === this.detailedView) this.addChildAt(this._portBays,2);
    this._portBays.clear();
    for (let i = this.detailedView.children.length - 1; i >= 0; i--) {
      const c = this.detailedView.children[i];
      if (c) {
        this.detailedView.removeChild(c);
        // Preserve shared PortAtlas GraphicsContext instances
        c.destroy({ children: true, context: false });
      }
    }
    this.guide?.destroy();
    this.guide = undefined;
    if (this.sharedPlate) releasePlate(this.catalogItem,this.rearPlate);
    this.rearPlate = false;
    this.sharedPlate = false;
    this._detailedBuilt = false;
    this._detailLabelScale = 1;
    this._resolvedPorts = [];
  }

  private rebuildFaceViews(): void {
    this.clearSockets();
    for (let i = this.standardView.children.length - 1; i >= 0; i--) {
      const c = this.standardView.children[i];
      if (c) {
        this.standardView.removeChild(c);
        c.destroy({ children: true });
      }
    }
    this.clearDetailedView();
    this.buildStandard();
    this.refreshHardware();
    this.setLOD(this.currentLOD ?? LODTier.STANDARD, true, true);
  }

  public setLOD(tier: LODTier, force = false, deferDetailedBuild = false): void {
    const needsSyncDetailBuild =
      isDetail(tier) && !deferDetailedBuild && !this._detailedBuilt;
    if (!force && !needsSyncDetailBuild && this.currentLOD === tier) {
      return;
    }
    this.currentLOD = tier;
    if(this.hardware)this.hardware.visible=tier!==LODTier.OVERVIEW;
    if(this.micro)this.micro.visible=tier===LODTier.MICRO;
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
      case LODTier.MICRO:
      case LODTier.DETAILED:
        if (!this._detailedBuilt && !deferDetailedBuild) {
          this.buildDetailed();
        }
        this.overviewView.visible = false;
        this.standardView.visible = true;
        this.detailedView.visible = true;
        break;
    }
    if (this.guide) this.guide.visible = tier !== LODTier.OVERVIEW;
    this._portBays.visible = isDetail(tier);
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

  private namesVisible=true;
  public showName(visible:boolean) {
    if (this.namesVisible===visible) return;
    this.namesVisible=visible;
    this.updateModelLabel();
  }

  private updateModelLabel(): void {
    for (const child of this.detailedView.children) if (child instanceof Text) child.visible=this.namesVisible;
    const label = this.standardView.children[1];
    if (this.sockets) this.sockets.visible = !isDetail(this.currentLOD) || !this._detailedBuilt;
    const preview = this.standardView.children[2];
    if (preview) preview.visible = !this._detailedBuilt || !this._resolvedPorts.length || !isDetail(this.currentLOD);
    if (label instanceof Text) {
      const detailed = isDetail(this.currentLOD) && this._detailedBuilt;
      label.x = detailed ? 34 : this.standardLabelX;
      const scale = detailed ? this._detailLabelScale : Math.min(1,this.standardLabelWidth/Math.max(1,this._labelWidth));
      label.visible = this.namesVisible && scale >= .48;
      label.scale.set(scale);
    }
  }

  public showPower(enabled: boolean,layer:'power'|'poe'|'vlan'='power'): void {
    if (!enabled) {
      if (this.heat) this.heat.visible = false;
      return;
    }
    const base=this.instance.powerWatts??this.catalogItem.powerWatts;
    const watts=base===undefined?undefined:base+extraWatts(this.instance);
    if (!this.heat) this.heat = this.addChildAt(new Graphics(), this.children.length - 1);
    this.heat.visible = true;
    this.heat.clear();
    if(layer==='vlan'){
      const {layout}=portPreview(this.catalogItem,this.instance,this.activeFace,this.uHeight);
      for(const port of layout){
        const {vlan}=portInfo(this.instance,port.id);
        if(vlan)this.heat.roundRect(24+480*port.xPct-4.5,this.heightPx*port.yPct-3.6,9,7.2,1)
          .fill({color:vlanColor(vlan),alpha:.88});
      }
      return;
    }
    if(layer==='poe'){
      const {ratio}=poeLoad(this.instance,this.catalogItem);
      if(ratio===undefined)return;
      const color=ratio>1?0xff5266:ratio>=.8?0xffb64c:0x27dea0;
      this.heat.rect(24,1,480,this.heightPx-2).fill({color,alpha:.35})
        .rect(24,this.heightPx-4,480*Math.min(1,ratio),3).fill(color);
      return;
    }
    if (watts == null) return;
    const load = Math.min(1, watts / this.uHeight / 500);
    const color = load < .25 ? 0x4aa8ff : load < .5 ? 0x38c99a : load < .75 ? 0xf5b94c : 0xf06b75;
    this.heat.rect(24, 1, 480, this.heightPx - 2).fill({color, alpha:.34})
      .rect(24, this.heightPx - 4, 480 * load, 3).fill({color});
  }

  public get selectionBorder() { return this._selectionBorder; }

  public setSelected(selected: boolean, zoom = 1): void {
    if (!selected && !this._isSelected) return;
    this._isSelected = selected;
    this._selectionBorder.clear();
    if (selected) {
      this._selectionBorder
        .roundRect(0,0,this.widthPx,this.heightPx,2)
        .stroke({color:0x061622,width:3.5/zoom,alpha:.85})
        .roundRect(0,0,this.widthPx,this.heightPx,2)
        .stroke({color:0x39caff,width:1.6/zoom});
      for (const x of [0,this.widthPx]) for (const y of [0,this.heightPx]) {
        const tick = Math.min(10,8/zoom);
        this._selectionBorder.moveTo(x+(x?-tick:tick),y).lineTo(x,y).lineTo(x,y+(y?-tick:tick))
          .stroke({color:0x9ff2ff,width:2.6/zoom});
      }
    }
  }

  public get isSelected(): boolean {
    return this._isSelected;
  }

  public override destroy(options?: DestroyOptions): void {
    // Ensure port glyphs sharing PortAtlas contexts are detached safely before destroy(true)
    this.clearDetailedView();
    this.clearSockets();
    super.destroy(options);
  }

  private buildOverview(): void {
    const g = new Graphics();
    // Keep the chassis neutral so selected cable colors remain legible.
    const catColor = this.getCategoryColor(this.catalogItem.category);
    g.rect(0, 0, 528, this.heightPx - 2).fill(0x222c38);
    g.rect(24, 0, 480, this.heightPx - 2).fill(this.catalogItem.category==='organizer' ? 0x191f26 : 0x394652);
    g.rect(24, 0, 10, this.heightPx - 2).fill(catColor);
    this.overviewView.addChild(g);
  }

  private buildStandard(): void {
    this.zIndex = this.activeFace === this.instance.face ? 1 : 0;
    this.visible = this.activeFace === 'rear' || this.instance.face !== 'rear';
    if (!this.visible) return;
    if (this.activeFace === this.instance.face && this.catalogItem.category === 'organizer' && !this.catalogItem.ports.length) {
      if (this.uHeight > 2) {
        const channel = new Graphics();
        for (const x of [24,456]) {
          channel.rect(x,0,48,this.heightPx).fill(0x111418);
          for (let y=2;y<this.heightPx;y+=16) channel.rect(x,y,48,8).fill(0x454b51);
          channel.rect(x+9,0,30,this.heightPx).fill(0x2c3034);
        }
        this.standardView.addChild(channel);
        return;
      }
      const plate = acquirePlate(this.catalogItem, [], new Map());
      if (plate) {
        this.sharedPlate = true;
        for (const texture of [plate.texture, plate.front]) {
          if (!texture) continue;
          const sprite = new Sprite(texture);
          sprite.width = 528;
          sprite.height = this.heightPx;
          if (texture === plate.front && this.guides) {
            this.guide = this.guides.addChild(sprite);
            sprite.position.copyFrom(this.position);
          } else {
            this.standardView.addChild(sprite);
          }
        }
        return;
      }
    }
    const bank=portPreview(this.catalogItem,this.instance,this.activeFace,this.uHeight);
    this.standardLabelX=bank.labelX;
    this.standardLabelWidth=bank.labelWidth;
    if (bank.layout.length) {
      this.sockets=new Graphics({context:bank.context});
      this.addChildAt(this.sockets,this.getChildIndex(this._selectionBorder));
    }
    const g = new Graphics();
    if (this.activeFace !== this._instance.face) {
      // Rear silhouette and mounting hardware at planning zoom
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

      g.rect(26,1,476,1).fill(0x565e67);
      g.rect(26,this.heightPx-2,476,1).fill(0x06090d);
      this.standardView.addChild(g);

      // Rear label
      const label = new Text({
        text: `${this.catalogItem.modelTag || this.catalogItem.name} · REAR`,
        style: { fill: 0x94a3b8, fontSize: 10, fontFamily: 'monospace', fontWeight: 'bold' },
        resolution: 2,
      });
      this._labelWidth=label.text.length*6.2;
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
    if (isSwitch && bank.labelX===34 && bank.labelWidth>28 && this.catalogItem.manufacturer === 'Cisco') {
      g.rect(34, 19, 24, 7).fill({ color: 0x222d31 });
      for (let i = 0; i < 4; i++) {
        g.circle(38 + i * 5, 22.5, 1).fill({ color: i === 0 ? 0x82bd87 : 0x575e56 });
      }
    }
    this.standardView.addChild(g);
    const model = this.instance.customLabel || this.catalogItem.modelTag || this.catalogItem.name;
    const available = Math.max(42,Math.min(labelWidth,bank.labelWidth));
    const fontSize = Math.max(9, Math.min(11.5, available / (Math.max(1,model.length)*.62)));
    const charWidth = fontSize * 0.62;
    const maxChars = Math.floor(available / charWidth + .001);
    const text = model.length > maxChars ? model.slice(0, maxChars - 1) + '…' : model;
    this._labelWidth = text.length * charWidth;
    const label = new Text({
      text,
      style: { fill: 0xe2e8f0, fontSize, fontFamily: 'monospace', fontWeight: '600' },
      resolution: 2,
    });
    label.position.set(34, isSwitch ? 3 : Math.max(0, (this.heightPx - fontSize*1.2) / 2));
    this.standardView.addChild(label);
    if (!bank.layout.length && (this.catalogItem.category === 'organizer' || this.catalogItem.category === 'server')) {
      const preview=this.standardView.addChild(new Graphics());
      const server = this.catalogItem.category === 'server';
      for (let x = 214; x < 484; x += server ? 34 : 12) {
        preview.rect(x, 4, server ? 30 : 8, this.heightPx - 8).fill(0x0c1116);
        if (server) preview.rect(x + 3, 8, 3, 3).fill(0x38c99a);
      }
    }
  }

  private buildDetailed(): void {
    if (!this.visible || (this.activeFace === this.instance.face && this.catalogItem.category === 'organizer' && !this.catalogItem.ports.length)) {
      this._detailedBuilt = true;
      return;
    }
    this.clearDetailedView();

    const {layout:parametricPorts,rows:rowPitch}=portPreview(this.catalogItem,this.instance,this.activeFace,this.uHeight);

    const plateEligible = this.heightPx === 32
      && this.activeFace === this.instance.face &&
      ['switch','fiber-switch','compact','patch','patch-panel','organizer'].includes(this.catalogItem.category);
    const rear = this.activeFace !== this.instance.face && this.uHeight <= 2;
    if (parametricPorts.length === 0 && !plateEligible && !rear) {
      this._detailedBuilt = true;
      return;
    }

    const banks = new Map<string, { minX: number; maxX: number; minY: number; maxY: number }>();
    if (plateEligible || rear) {
      const resolved = parametricPorts.map(p => ({
        id: p.id, name: p.name, type: p.type, xPct: p.xPct, yPct: p.yPct,
        x: 24+p.xPct*480, y: p.yPct*this.heightPx,
      }));
      const plate = acquirePlate(this.catalogItem, resolved, rowPitch,rear);
      if (plate) {
        this.sharedPlate = true;
        this.rearPlate = rear;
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
          label.position.set((rear ? 32 : 29)+plate.labelWidth/2,rear ? 19*this.uHeight : 24);
          if (label.width > plate.labelWidth-3) label.width = plate.labelWidth-3;
          this.detailedView.addChild(label);
        }
        if (!rear) {
          this._resolvedPorts = resolved;
          this._detailedBuilt = true;
          return;
        }
        // Keep the port bays and glyphs above the mechanical backplate.
        this.detailedView.addChild(this._portBays);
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
    if (patch) {
      const strips=patchStrips(resolved);
      for (const {left,width,dividers} of strips) {
        this._portBays.rect(left,2.1,width,6.4).fill(0xe6e9ed);
        for (const x of dividers) this._portBays.rect(x-.12,2.45,.24,5.7).fill(0xb5bcc2);
      }
      if (!strips.length) for (const p of resolved) this._portBays.rect(p.x-4,2.1,8,6.4).fill(0xe6e9ed);
    }
    let drewLegend = false;
    for (const port of resolved) {
      const digits = ['switch','fiber-switch','compact','patch','patch-panel'].includes(this.catalogItem.category)
        ? portNumber(port.name) : port.name.match(/(?:^|\D)(\d{1,2})$/)?.[1];
      if (!digits || (rowPitch.get(port.yPct) ?? 0) < 7) continue;
      const y = patch ? 3.3 : port.yPct <= .5 ? port.y - 9.5 : port.y + 5;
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
