import {describe,it,expect} from 'vitest';
import {ductLoad,failurePoints,feedStatus,poeLoad,polarity,portInfo,weightCenter} from '../../src/core/domain/workspaceAnalysis';
import type {CableRun,DeviceCatalogItem} from '../../src/core/types';
import type {DeviceInstance,RackModel} from '../../src/core/persistence/schemas';

function cable(id:string,a:string,b:string,category:CableRun['category']='copper'):CableRun {
  const end=(deviceInstanceId:string)=>({deviceInstanceId,rackId:'rack',portId:id,face:'front' as const});
  return {id,category,from:end(a),to:end(b),color:'#abc',routingStyle:'structured'};
}
function device(instanceId:string,catalogId='sw'):DeviceInstance{
  return {instanceId,catalogId,startU:1,uHeight:1,rackId:'rack',face:'front'};
}
describe('Engineering overlays and physical topology',()=>{
  it('respects parallel links, rings, isolated power links and separate components',()=>{
    const result=failurePoints([cable('a','A','B'),cable('b','B','A'),cable('c','B','C'),
      cable('d','C','D'),cable('e','D','E'),cable('f','E','C'),cable('g','D','P','power'),cable('h','X','Y')]);
    expect(result.bridges).toEqual(new Set(['c','h']));
    expect(result.cuts).toEqual(new Set(['B','C']));
  });
  it('handles a long chain without recursion',()=>{
    expect(failurePoints(Array.from({length:5000},(_,i)=>cable('c'+i,''+i,''+(i+1)))).bridges.size).toBe(5000);
  });
  it('distinguishes separate PDUs from independent feeds',()=>{
    const sw=device('sw'),a=device('a','pdu'),b=device('b','pdu');
    const catalog=new Map<string,DeviceCatalogItem>([['pdu',{id:'pdu',category:'pdu',name:'PDU',u:1,manufacturer:'generic',ports:[]}]]);
    const state=()=>feedStatus(sw,new Map([['a',a],['b',b]]),[cable('1','a','sw','power'),cable('2','sw','b','power')],catalog);
    expect(state()).toBe('Unknown feed');
    a.extensions=b.extensions={powerFeed:'A'};
    expect(state()).toBe('Shared feed');
    b.extensions={powerFeed:'B'};
    expect(state()).toBe('A + B');
  });
  it('uses only known weights and computes distance from the base',()=>{
    const rack:RackModel={id:'rack',name:'A',totalU:42,widthMm:600,depthMm:800,positionX:0,maxLoadKg:800,
      devices:[{...device('a'),extensions:{weightKg:3}},{...device('b'),startU:5,extensions:{weightKg:1}},device('c')]};
    expect(weightCenter(rack,new Map())).toEqual({mass:4,missing:1,heightU:1.5});
  });
  it('checks port IDs, VLAN range and known PoE loads',()=>{
    const d=device('a');
    expect(poeLoad(d).ratio).toBeUndefined();
    d.portsConfig={p1:{vlan:'42',poeWatts:30},p2:{vlan:4095,poeWatts:3,poeState:'off'}};
    d.extensions={poeBudgetWatts:25};
    expect(portInfo(d,'p1').vlan).toBe(42);
    expect(portInfo(d,'p2').vlan).toBeUndefined();
    expect(poeLoad(d).ratio).toBe(1.2);
  });
  it('distinguishes unknown fiber ends and missing cable diameters',()=>{
    const c=cable('a','A','B','fiber');
    expect(polarity(c)).toBe('Unknown');
    c.extensions={fromSignal:'TX',toSignal:'TX',diameterMm:4};
    expect(polarity(c)).toBe('Mismatch');
    c.extensions.toSignal='RX';
    expect(polarity(c)).toBe('Matched');
    expect(ductLoad([c,cable('b','X','Y')],8)).toMatchObject({missing:1,ratio:Math.PI/2});
  });
});
