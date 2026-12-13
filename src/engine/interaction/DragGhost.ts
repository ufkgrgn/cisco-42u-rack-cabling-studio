// ============================================================================
// DragGhost: Interactive Hardware Drag Ghost with Unit Snapping & Collision
// ============================================================================

import { Container, Graphics, Text } from 'pixi.js';

export class DragGhost extends Container {
  private _bg: Graphics;
  private _label: Text;
  private _width = 528;
  private _height = 32;

  public isValid = false;
  public reason = '';

  constructor() {
    super();
    this.visible = false;
    this.zIndex = 1000;

    this._bg = new Graphics();
    this._label = new Text({
      text: '',
      resolution: 3,
      style: { fill: 0xffffff, fontSize: 11, fontFamily: 'monospace', fontWeight: 'bold' },
    });
    this._label.position.set(16, 8);

    this.addChild(this._bg);
    this.addChild(this._label);
  }

  private lastVisual = '';

  public updateVisuals(params: {
    catalogId: string;
    uHeight: number;
    isValid: boolean;
    snappedU?: number;
    originU?: number;
    snapped?:boolean;
    reason?: string;
  }): void {
    const key = [params.catalogId, params.uHeight, params.originU, params.snappedU,params.snapped, params.reason, params.isValid].join('|');
    if (key === this.lastVisual) return;
    this.lastVisual = key;
    const origin = params.originU ? 'U' + params.originU + ' → ' : '';
    this.isValid = params.isValid;
    this.reason = params.reason ?? '';
    this._width = 528;
    this._height = params.uHeight * 32;
    this._bg.clear();

    if (params.isValid && params.snappedU !== undefined) {
      // Green highlight for valid slot snap
      this._bg
        .roundRect(0, 0, this._width, this._height, 3)
        .fill({ color: 0x046e51, alpha: 0.16 })
        .stroke({ color: 0x4fedb2, width: 2 });

      const uRange =
        params.uHeight > 1
          ? `U${params.snappedU}-U${params.snappedU + params.uHeight - 1}`
          : `U${params.snappedU}`;

      this._label.text = (params.snapped?'Snap · ':'')+`✓ ${origin}${uRange} | ${params.catalogId}`;
      this._label.style.fill = 0x92ffce;
    } else {
      // Crimson red tint for collision / invalid bounds
      this._bg
        .roundRect(0, 0, this._width, this._height, 3)
        .fill({ color: 0xef4444, alpha: 0.27 })
        .stroke({ color: 0xf87171, width: 2 });

      this._label.text = `✗ ${params.snappedU ? origin + "U" + params.snappedU + " · " : ""}${params.reason || 'CONFLICT'} | ${params.catalogId}`;
      this._label.style.fill = 0xf87171;
    }

    this._label.scale.set(1);
    this._bg.roundRect(9,(this._height-20)/2,Math.min(510,this._label.width+15),20,4)
      .fill({color:0x08121c,alpha:.96});
    this._label.scale.set(Math.min(1,490/Math.max(1,this._label.getLocalBounds().width)));
    this._label.position.set(16, Math.max(0, (this._height - 14) / 2));
  }

  public show(): void {
    this.visible = true;
  }

  public hide(): void {
    this.lastVisual = '';
    this.visible = false;
    this.isValid = false;
    this.reason = '';
  }
}
