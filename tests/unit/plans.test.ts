// @vitest-environment node
import {it,expect} from 'vitest';
import {DEFAULT_INITIAL_PROJECT} from '../../src/core/state/projectStore';
import {ProjectSchemaV3} from '../../src/core/persistence/schemas';
import {FloorCommand} from '../../src/core/history/commands/FloorCommand';
import {footprints,rooms,applyFloorEdit,snap} from '../../src/core/domain/floorPlan';
import type {CommandContext} from '../../src/core/history/types';

function setup(){
  const p=structuredClone(DEFAULT_INITIAL_PROJECT);
  p.racks.push({...p.racks[0]!,id:'second',positionX:1200});
  const store={getState:()=>p,setState:(fn:(s:typeof p)=>void)=>fn(p)};
  const ctx:CommandContext={projectStore:store,selectionStore:store,catalogRegistry:new Map()};
  return {p,ctx};
}
it('rejects collisions and outside drops, preserves 2D and supports undo/redo',()=>{
  const {p,ctx}=setup();
  const drop=(x:number)=>new FloorCommand({rackId:'second',room:'',pose:{x,y:800,turn:1}});
  expect(drop(800).execute(ctx).success).toBe(false);
  expect(drop(5900).execute(ctx).success).toBe(false);
  const move=drop(snap(3030));
  expect(move.execute(ctx).success).toBe(true);
  const box=()=>footprints(p,rooms(p)[0]!)[1]!;
  expect(box()).toMatchObject({x:3000,w:p.racks[1]!.depthMm,h:p.racks[1]!.widthMm});
  expect(p.racks[1]!.positionX).toBe(1200);
  move.undo(ctx);
  expect(box().automatic).toBe(true);
  move.redo(ctx);
  expect(box().turn).toBe(1);
});
it('serializes room assignments and replays floor edits without moving the elevation',()=>{
  const {p,ctx}=setup();
  const recovered=structuredClone(p);
  const room={id:'r',name:'Lab',width:4000,height:3000};
  const add=new FloorCommand({room,add:true});
  const assign=new FloorCommand({room:'r',rackId:'second',pose:{x:1200,y:1100,turn:2}});
  for(const cmd of [add,assign]){
    const result=cmd.execute(ctx);
    expect(result.success).toBe(true);
    applyFloorEdit(recovered,JSON.parse(JSON.stringify(result.walDeltas![0]!.delta)));
  }
  expect(recovered).toEqual(p);
  expect(rooms(ProjectSchemaV3.parse(p))).toContainEqual(room);
  expect(new FloorCommand({room:{...room,width:1000}}).execute(ctx).success).toBe(false);
  assign.undo(ctx);add.undo(ctx);
  expect(rooms(p)).toHaveLength(1);
});
