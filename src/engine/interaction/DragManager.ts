// ============================================================================
// DragManager: Drag Lifecycle, Snapping & AABB Collision Engine
// ============================================================================

import { Graphics } from 'pixi.js';
import { DragGhost } from './DragGhost';
import { SceneGraph } from '../scene/SceneGraph';
import { RackContainer } from '../scene/RackContainer';
import { DeviceCatalogItem } from '../../core/types';
import { EngineBridge } from '../bridge/EngineBridge';
import { PlaceDeviceCommand } from '../../core/history/commands/PlaceDeviceCommand';
import { MoveDeviceCommand } from '../../core/history/commands/MoveDeviceCommand';
import { catalogRegistry } from '../../core/catalog/catalogRegistry';
import { checkAABBOverlap } from '../../core/placement';

export interface DragState {
  originU?: number;
  isActive: boolean;
  catalogItem: DeviceCatalogItem;
  instanceId?: string;
  sourceRackId?: string;
  face: 'front' | 'rear';
}

export class DragManager {
  public guidesEnabled=true;
  public smartSnap=true;

  // Keep the ghost and commit on the same legal U. Never jump across a full rack.
  public snap(rack:RackContainer,u:number,height:number):number {
    const start=Math.max(1,Math.min(rack.totalU-height+1,u));
    if(!this.smartSnap || !this._state)return start;
    const {face,instanceId}=this._state;
    for(const delta of [0,-1,1,-2,2]){
      if(!this.checkCollision(rack,start+delta,height,instanceId,face).hasCollision)return start+delta;
    }
    return start;
  }
  private guides=new Graphics();
  private _ghost: DragGhost;
  private _sceneGraph: SceneGraph;
  private _bridge: EngineBridge;
  private _state: DragState | null = null;
  private _unsubBridge: (() => void)[] = [];

  constructor(sceneGraph: SceneGraph, bridge: EngineBridge) {
    this._sceneGraph = sceneGraph;
    this._bridge = bridge;
    this.guides.label='UnitAlignment';
    this._ghost = new DragGhost();
    this._sceneGraph.interactionLayer.addChild(this.guides,this._ghost);

    this._registerBridgeEvents();
  }

  public get ghost(): DragGhost {
    return this._ghost;
  }

  public get state(): Readonly<DragState> | null {
    return this._state;
  }

  public startDrag(params: {
    originU?: number;
    catalogItem: DeviceCatalogItem;
    instanceId?: string;
    sourceRackId?: string;
    face?: 'front' | 'rear';
  }): void {
    this._state = {
      isActive: true,
      originU: params.originU,
      catalogItem: params.catalogItem,
      instanceId: params.instanceId,
      sourceRackId: params.sourceRackId,
      face: params.face ?? this._sceneGraph.activeFace,
    };
    this._ghost.show();
  }

  public handlePointerMove(worldX: number, worldY: number): void {
    if (!this._state || !this._state.isActive) return;

    const uHeight = this._state.catalogItem.u || 1;
    const targetRack = this.findTargetRack(worldX, worldY);

    this.guides.clear();
    if (!targetRack) {
      // Free floating outside racks
      this._ghost.position.set(worldX - 264, worldY - (uHeight * 32) / 2);
      this._ghost.updateVisuals({
        catalogId: this._state.catalogItem.id,
        uHeight,
        isValid: false,
        reason: 'OUTSIDE RACK BOUNDS',
      });
      return;
    }

    // EIA-310-D Slot Snapping Math:
    // Rail starts at targetRack.y + 32px
    const railTopY = targetRack.y + 32;
    const cursorTopY = worldY - (uHeight * 32) / 2;
    const deltaY = cursorTopY - railTopY;
    const slotFromTop = Math.round(deltaY / 32);

    const endU = targetRack.totalU - slotFromTop;
    const startU = endU - uHeight + 1;
    const clampedStartU = this.snap(targetRack,startU,uHeight);

    // AABB Unit Interval Collision Detection
    const collision = this.checkCollision(targetRack, clampedStartU, uHeight, this._state.instanceId, this._state.face);

    // Snapped position
    const snappedWorldX = targetRack.x + 53;
    const topUnit = clampedStartU + uHeight - 1;
    const snappedWorldY = railTopY + (targetRack.totalU - topUnit) * 32;

    if (this.guidesEnabled) {
      // Align by U number even when neighbouring racks have different heights.
      const color=collision.hasCollision?0xfba552:0x25d8ff;
      for (const rack of this._sceneGraph.rackContainers.values()) {
        if (!rack.visible || rack.totalU<topUnit) continue;
        const y=rack.y+32+(rack.totalU-topUnit)*32;
        this.guides.rect(rack.x,y,rack.rackWidth,uHeight*32).fill({color,alpha:.09});
        for(const yy of [y,y+uHeight*32]) {
          this.guides.moveTo(rack.x,yy).lineTo(rack.x+rack.rackWidth,yy).stroke({color,width:1.8});
        }
      }
    }
    this._ghost.position.set(snappedWorldX, snappedWorldY);
    this._ghost.updateVisuals({
      catalogId: this._state.catalogItem.id,
      uHeight,
      isValid: !collision.hasCollision,
      snappedU: clampedStartU,
      originU: this._state.originU,
      snapped:clampedStartU!==startU,
      reason: collision.reason,
    });

    this._bridge.emit('device:drag-move', {
      worldX,
      worldY,
      snappedU: clampedStartU,
      targetRackId: targetRack.rackId,
      isValid: !collision.hasCollision,
    });
  }

  public handlePointerUp(worldX: number, worldY: number): void {
    if (!this._state || !this._state.isActive) return;

    const targetRack = this.findTargetRack(worldX, worldY);
    const uHeight = this._state.catalogItem.u || 1;

    if (targetRack) {
      const railTopY = targetRack.y + 32;
      const cursorTopY = worldY - (uHeight * 32) / 2;
      const slotFromTop = Math.round((cursorTopY - railTopY) / 32);
      const clampedStartU = this.snap(targetRack,targetRack.totalU-slotFromTop-uHeight+1,uHeight);

      const collision = this.checkCollision(targetRack, clampedStartU, uHeight, this._state.instanceId, this._state.face);

      if (!collision.hasCollision) {
        if (this._state.instanceId) {
          // Move existing device
          this._bridge.dispatchCommand(
            new MoveDeviceCommand({
              instanceId: this._state.instanceId,
              targetRackId: targetRack.rackId,
              targetStartU: clampedStartU,
              targetFace: this._state.face,
            })
          );
        } else {
          // Place new device from catalog
          const rawId = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `dev-${Date.now()}`;
          this._bridge.dispatchCommand(
            new PlaceDeviceCommand({
              instanceId: rawId,
              catalogId: this._state.catalogItem.id,
              rackId: targetRack.rackId,
              startU: clampedStartU,
              face: this._state.face,
            })
          );
        }
      }
    }

    this._ghost.hide();
    this._state = null;
    this.guides.clear();
    this._bridge.emit('device:drag-end', {});
  }

  public cancelDrag(): void {
    if (this._ghost) this._ghost.hide();
    this._state = null;
    this.guides.clear();
    this._bridge.emit('device:drag-end', {});
  }

  public destroy(): void {
    this.cancelDrag();
    this.guides.destroy();
    this._unsubBridge.forEach((unsub) => unsub());
    this._unsubBridge = [];
  }

  private _registerBridgeEvents(): void {
    const unsubStart = this._bridge.on('device:drag-start', (data) => {
      const catItem = catalogRegistry.get(data.catalogId) || {
        id: data.catalogId,
        name: data.catalogId,
        category: 'switch' as const,
        u: 1,
        manufacturer: 'Cisco',
        ports: [],
      };
      this.startDrag({
        catalogItem: catItem,
        instanceId: data.instanceId,
        sourceRackId: data.sourceRackId,
      });
    });

    this._unsubBridge.push(unsubStart);
  }

  public findTargetRack(worldX: number, worldY?: number): RackContainer | null {
    return this._sceneGraph.findRackAt(worldX, 40, worldY, 50);
  }

  public checkCollision(
    rack: RackContainer,
    startU: number,
    uHeight: number,
    movingInstanceId?: string,
    face: 'front' | 'rear' = 'front'
  ): { hasCollision: boolean; reason?: string } {
    const candidateEndU = startU + uHeight - 1;

    if (startU < 1 || candidateEndU > rack.totalU) {
      return { hasCollision: true, reason: 'OUT OF BOUNDS' };
    }

    for (const dev of rack.deviceMap.values()) {
      if (dev.instance.instanceId === movingInstanceId) continue;
      if (dev.instance.face !== face) continue;

      const dStart = dev.instance.startU;
      const dHeight = dev.instance.uHeight;

      // Interval overlap test using placement domain checkAABBOverlap
      if (checkAABBOverlap(startU, uHeight, dStart, dHeight)) {
        return {
          hasCollision: true,
          reason: `COLLISION WITH ${dev.catalogItem.id} AT U${dStart}`,
        };
      }
    }

    return { hasCollision: false };
  }
}
