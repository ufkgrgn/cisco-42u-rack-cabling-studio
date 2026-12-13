import {mechanics,modeledPorts,accessChecks} from '../../src/core/catalog/mechanics';
import {computePort3DPosition} from '../../src/engine/viewer3d/cableGeometry3d';
import {WORLD_SCALE} from '../../src/engine/viewer3d/types';
import {it,expect} from 'vitest';
import {catalogRegistry,getCatalogItem,syncCustomCatalog} from '../../src/core/catalog/catalogRegistry';
import {physicalProfile,withPhysicalProfile} from '../../src/core/catalog/physicalProfiles';
import {DEFAULT_INITIAL_PROJECT} from '../../src/core/state/projectStore';
import {computeDevice3DPlacement,computeRack3DPlacements} from '../../src/engine/viewer3d/types';
import {runEngineeringChecks} from '../../src/core/domain/engineeringChecks';

it('resolves sourced chassis without changing port geometry or user-defined items',()=>{
  const covered=new Set([...catalogRegistry.values()].map(item=>physicalProfile(item)?.pid).filter(Boolean));
  expect(covered.size).toBe(16);
  const item=getCatalogItem('cisco-catalyst-9300l-24p')!;
  expect(item).toMatchObject({depthMm:488,weightKg:6.81});
  expect(withPhysicalProfile(item).ports).toBe(item.ports);
  const custom={...item,isCustom:true,depthMm:312};
  expect(withPhysicalProfile(custom)).toBe(custom);
  expect(physicalProfile(custom)).toBeUndefined();
  expect(physicalProfile({...item,modelTag:'C9300L-24P-4X-OTHER'})).toBeUndefined();
});

it('uses installed depth in 3D and engineering checks, preserving individual overrides',()=>{
  const catalogId='cisco-9200l-24p';
  const device={catalogId,rackId:'rack-1',instanceId:'test',face:'front' as const,startU:1,uHeight:1};
  const rack={...DEFAULT_INITIAL_PROJECT.racks[0]!,depthMm:310,devices:[device]};
  const placement=computeRack3DPlacements([rack])[0]!;
  const item=getCatalogItem(catalogId)!;
  expect(physicalProfile(item)).toMatchObject({bareDepthMm:288,depthMm:329,weightKg:4.71});
  expect(computeDevice3DPlacement(placement,device,item).chassisDepthM).toBe(.329);
  const review=runEngineeringChecks({...DEFAULT_INITIAL_PROJECT,racks:[rack]},getCatalogItem);
  expect(review.issues.some(i=>i.code==='DEPTH_OVERFLOW')).toBe(true);
  const measured={...device,extensions:{studioChassis:{depth:300}}};
  expect(computeDevice3DPlacement(placement,measured,item).chassisDepthM).toBe(.3);
});

it('applies the same specs in v1 port mode',()=>{
  try {
    syncCustomCatalog(undefined,true);
    expect(getCatalogItem('cisco-3850-24s')).toMatchObject({depthMm:450,weightKg:7.03});
    expect(getCatalogItem('cisco-9300l-24p')?.depthMm).toBe(488);
  } finally {syncCustomCatalog(undefined,false);}
});

it('distinguishes fixed and modular hardware and treats missing measurements as unknown',()=>{
  const fixed=mechanics(getCatalogItem('cisco-9200l-24p'))!;
  expect(fixed).toMatchObject({fanCount:2,fixedFans:true,fixedUplink:true});
  expect(fixed.bays).toHaveLength(4);
  expect(mechanics(getCatalogItem('cisco-9300-48p'))).toMatchObject({fanCount:3,fixedFans:false,fixedUplink:false});
  expect(accessChecks(fixed,{}).every(c=>c.status==='Unknown')).toBe(true);
  expect(accessChecks(fixed,{vent:0,adjacent:305,required:600,available:550}).map(c=>c.status)).toEqual(['Short','Short','OK']);
  expect(mechanics(getCatalogItem('cisco-3850-24s'))?.ventMm).toBe(76);
});

it.each(['front','rear'] as const)('keeps modeled cable centers registered for %s mounting',face=>{
  const catalogId='cisco-catalyst-9200l-24p';
  const item=getCatalogItem(catalogId)!;
  const device={catalogId,rackId:'rack-1',instanceId:'test',face,startU:1,uHeight:1};
  const placement=computeDevice3DPlacement(computeRack3DPlacements(DEFAULT_INITIAL_PROJECT.racks)[0]!,device,item);
  const ports=modeledPorts(item);
  expect(ports.some(p=>p.face==='rear')).toBe(true);
  for(const p of ports){
    const pos=computePort3DPosition(placement,item,p.id,p.face);
    const back=(face==='rear')!==(p.face==='rear');
    expect(pos.z).toBeCloseTo(back?placement.rearZ:placement.frontZ);
    expect(pos.x-placement.centerX).toBeCloseTo((p.x-222.5)*WORLD_SCALE/1000*(back?-1:1));
    expect(pos.y-placement.centerY).toBeCloseTo((22-p.y)*WORLD_SCALE/1000);
  }
});
