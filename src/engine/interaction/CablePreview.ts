import { Graphics } from 'pixi.js';
import { makePortKey } from '../spatial/worldGeometry';
import { estimateDropMeters } from '../cabling/cableRouter';
import type { PortInteractionController } from './PortInteractionController';
import type { CableEndpoint } from '../../core/types';

// One temporary path, no routing or project writes during pointer motion.
export class CablePreview {
  readonly line = new Graphics();
  private badge = document.createElement('div');
  private last?: CableEndpoint | null;
  private valid?: boolean;
  private issue?:string;

  constructor(canvas: HTMLCanvasElement) {
    this.badge.className = 'drop-meter';
    this.badge.hidden = true;
    canvas.parentElement?.append(this.badge);
  }

  clear() {
    this.last = undefined;
    if (this.badge.hidden) return;
    this.badge.hidden = true;
    this.line.clear();
  }

  destroy() { this.badge.remove(); }

  draw(controller: PortInteractionController, world: {x:number;y:number}, screen: {x:number;y:number}, zoom:number, target:CableEndpoint|null, bounds:DOMRectReadOnly|null) {
    const from = controller.getPendingConnection();
    const ports = controller.getWorldGeometry()?.portsByKey;
    const a = from && ports?.get(makePortKey(from.deviceInstanceId,from.portId));
    if (!a) return this.clear();
    const b = target && ports?.get(makePortKey(target.deviceInstanceId,target.portId));
    if (this.last !== target) {
      const result=target ? controller.previewTarget(target) : undefined;
      this.valid=result?.valid;
      this.issue=result?.errors[0]?.code.replaceAll('_',' ').toLowerCase();
      this.last = target;
    }
    const color = this.valid === undefined ? '#55aaff' : this.valid ? '#43edac' : '#ff6578';
    const {x,y} = b || world;
    const mid = (a.y+y)/2;
    this.line.clear().moveTo(a.x,a.y).lineTo(a.x,mid).lineTo(x,mid).lineTo(x,y)
      .stroke({color,width:2.5/zoom,join:'round'})
      .roundRect(a.x-5,a.y-4,10,8,1).stroke({color:0x438aff,width:2/zoom});
    if (b) this.line.roundRect(x-6,y-5,12,10,1).fill({color,alpha:.24}).roundRect(x-6,y-5,12,10,1).stroke({color,width:2.5/zoom});
    const label = (this.valid === undefined ? 'Preview' : this.valid ? '✓ Compatible' : '× '+(this.issue || 'Unavailable')) +
      ' · ≈ ' + estimateDropMeters(x-a.x,y-a.y).toFixed(1) + ' m';
    if (this.badge.textContent !== label) this.badge.textContent = label;
    this.badge.hidden = false;
    this.badge.style.color = color;
    const left = bounds && screen.x > bounds.width - 312 ? Math.max(-10,screen.x-320) : screen.x;
    const top = bounds && screen.y > bounds.height - 60 ? screen.y - 70 : screen.y;
    this.badge.style.transform = 'translate(' + left + 'px,' + top + 'px)';
  }
}
