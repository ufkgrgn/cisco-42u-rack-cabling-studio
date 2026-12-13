import {PortInteractionController} from '../../src/engine/interaction/PortInteractionController';
import {engineBridge} from '../../src/engine/bridge/EngineBridge';
import {expect,it} from 'vitest';
import {buildCableRouteInput} from '../../src/engine/canvas/PixiCanvas';
import {buildWorldGeometryIndex} from '../../src/engine/spatial/worldGeometry';
import {routeCablesPacked} from '../../src/engine/cabling/cableRouter';
import {readMetrics,physicalRun,guideLoads,allowances} from '../../src/core/domain/physicalCable';
import {catalogRegistry} from '../../src/core/catalog/catalogRegistry';
import {stockLength} from '../../src/core/domain/smartPatch';
import type {CableRun,RackModel} from '../../src/core/types';

const model='cisco-catalyst-9200l-24p';
const sw=catalogRegistry.get(model)!;
const rack=(id:string,widthMm=600):RackModel=>({id,widthMm,name:id,totalU:42,depthMm:1000,positionX:0,maxLoadKg:1000,
  devices:[20,10].map((startU,i)=>({instanceId:id+i,rackId:id,catalogId:model,uHeight:1,startU,face:'front'}))});
const ep=(id:string,i:number)=>({rackId:id,deviceInstanceId:id+i,face:'front' as const,portId:sw.ports[0]!.id});
const cable:CableRun={id:'c',category:'copper',color:'red',from:ep('a',0),to:ep('a',1),ductSide:'left',routingStyle:'structured'};
function route(racks:RackModel[],c=cable){
  const input=buildCableRouteInput(buildWorldGeometryIndex(racks,catalogRegistry,'front'),[c]);
  const packed=routeCablesPacked(structuredClone(input));
  return {...readMetrics(packed.physical!,0),order:packed.lengthMeters[0]!};
}
it('preserves physical data across per-rack scene cache reuse',()=>{
  const controller=new PortInteractionController({bridge:engineBridge});
  const b=rack('b');
  for(const width of [600,800]){
    const world=controller.rebuildPortIndex([rack('a',width),b],catalogRegistry,'front');
    expect(world.racksById.get('b')?.cabinet?.rowCenter).toBe(width+300);
    const packed=routeCablesPacked(buildCableRouteInput(world,[cable]));
    expect(readMetrics(packed.physical!,0).horizontalMm).toBeGreaterThan(0);
    expect(packed.lengthMeters[0]).toBe(route([rack('a',width)]).order);
  }
});
it('measures both horizontal legs from actual switch ports and adds ten U of travel',()=>{
  const m=route([rack('a')]);
  const x=(sw.ports[0]!.xPct!-.5)*445;
  expect(m.horizontalMm).toBeCloseTo(2*(x+(600+482.6)/4),3);
  expect(m.verticalMm).toBeGreaterThanOrEqual(444.5);
  expect(m.pathMm).toBeCloseTo(m.horizontalMm+m.verticalMm-m.trimMm,3);
  const calibrated={...rack('a'),extensions:{leftInset:50}};
  expect(route([calibrated]).horizontalMm).toBeCloseTo(2*(250+x),3);
  expect(route([rack('a',800)]).horizontalMm-m.horizontalMm).toBeCloseTo(100,3);
  expect(route([rack('a')],{...cable,ductSide:'right'}).horizontalMm-m.horizontalMm).toBeCloseTo(-4*x,3);
});
it('separates real inter-rack span from canvas spacing and retains both risers',()=>{
  const c={...cable,to:ep('b',1)};
  const a=rack('a'),b=rack('b');
  const m=route([a,b],c);
  b.positionX=9000;
  expect(route([a,b],c).pathMm).toBe(m.pathMm);
  const n=route([a,b],{...c,extensions:{trayMm:3000}});
  expect(n.verticalMm).toBe(m.verticalMm);
  expect(n.pathMm-m.pathMm).toBeCloseTo(3000-m.trayMm,2);
  const placed=(r:RackModel,x:number)=>({...r,extensions:{studioFloor:{x,y:0,turn:0}}});
  expect(route([placed(a,0),placed(b,2400)],c).trayMm).toBeCloseTo(2400,2);
});
it('preserves stock boundaries, measurements and conservative organizer loads',()=>{
  expect(stockLength(allowances(921,{tolerancePct:0}).meters)).toBe(1.5);
  const c={...cable,measuredLengthMeters:2,purchaseLengthMeters:1,
    extensions:{diameterMm:6,minBend:80,plugMm:25,bootMm:20,doorMm:40,pullN:30,pullLimitN:20}};
  const r=physicalRun(c,route([rack('a')],c));
  expect(r.needed).toBe(2);
  expect(r.warnings).toHaveLength(4);
  const loads=guideLoads([c,cable],()=>['g','g']);
  expect(loads.get('g')).toMatchObject({count:2,missing:1,area:Math.PI*9});
});
