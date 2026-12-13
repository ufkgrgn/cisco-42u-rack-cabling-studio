import type {DeviceCatalogItem} from '../types';

// Only the dimensions and reference mass below are covered by these sources.
const references = {
  c9300: {
    url: 'https://www.cisco.com/c/en/us/td/docs/switches/lan/catalyst9300/hardware/install/b_c9300_hig/technical-specs.html',
    citation: 'Catalyst 9300 · Tables 3, 5–7 · 2026-05-15',
    configuration: 'Fans and default power supplies installed.'
  },
  c9200: {
    url: 'https://www.cisco.com/c/en/us/td/docs/switches/lan/catalyst9200/hardware/install/b-c9200-hig/technical_specifications.html',
    citation: 'Catalyst 9200 · Tables 3–4 · 2022-07-19',
    configuration: 'Depth includes fans and power supplies. Weight includes one PSU.'
  },
  c3850: {
    url: 'https://www.cisco.com/c/en_in/products/collateral/switches/catalyst-3850-series-switches/data_sheet_c78-720918.html',
    citation: 'Catalyst 3850 · Data sheet · Table 11',
    configuration: 'Shipping weight with fans, one PSU and a blank. Uplink module excluded.'
  }
} as const;

export interface PhysicalProfile {
  readonly pid:string;
  readonly widthMm:number;
  readonly heightMm:number;
  readonly depthMm:number;
  readonly bareDepthMm?:number;
  readonly weightKg:number;
  readonly source:typeof references[keyof typeof references];
  readonly reviewed:string;
}
const profiles = new Map<string,PhysicalProfile>();
function series(family:keyof typeof references,widthMm:number,heightMm:number,depthMm:number,
  masses:Record<string,number>,bareDepthMm?:number){
  for(const [pid,weightKg] of Object.entries(masses)){
    profiles.set(pid,{pid,widthMm,heightMm,depthMm,weightKg,bareDepthMm,
      source:references[family],reviewed:'2026-12-13'});
  }
}
series('c9200',445,44,329,{
  'C9200L-24P-4G':4.71,'C9200L-24P-4X':4.71,'C9200L-48P-4G':4.8,'C9200L-48P-4X':4.8
},288);
series('c9200',444,44,391,{'C9200-24P':5,'C9200-48P':5.2},350);
series('c9300',445,44,488,{
  'C9300L-24P-4X':6.81,'C9300L-48P-4X':7.03,
  'C9300-24P':7.4,'C9300-48P':7.59,'C9300-24U':7.54,'C9300-48U':7.72
});
series('c9300',445,44,483,{'C9300X-48HX':6.62});
series('c9300',445,44,526,{'C9300X-24Y':7.35});
series('c3850',445,44.5,450,{'WS-C3850-12S':7.02,'WS-C3850-24S':7.03});

// Explicit catalog variants only. Never infer a physical model from a family prefix.
const variants = new Map([
  ['WS-C3850-24S-S','WS-C3850-24S'],['WS-C3850-12S-S','WS-C3850-12S'],
  ['C9200-48P-4G','C9200-48P'], // local tag includes the uplink option
  ['C9300X-48HX UPOE+','C9300X-48HX']
]);
export function physicalProfile(item?:DeviceCatalogItem){
  if(!item || item.isCustom || item.manufacturer!=='Cisco' || !item.modelTag)return;
  // Ambiguous v1 alias maps to 48P in modern mode but describes a different chassis in v1.
  if(item.id==='cisco-9300-48u' && item.modelTag==='C9300-48P')return;
  const key=item.modelTag.trim().toUpperCase();
  return profiles.get(variants.get(key)??key);
}
export function withPhysicalProfile(item:DeviceCatalogItem):DeviceCatalogItem{
  const spec=physicalProfile(item);
  return spec?{...item,depthMm:spec.depthMm,weightKg:spec.weightKg}:item;
}
