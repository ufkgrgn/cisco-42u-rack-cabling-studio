import type { CableRouteItem } from './types';

// Group structured runs sharing both devices and the same routing constraints.
// Five parallel tracks fit a 1U guide. Larger looms reuse these tracks.
export class BundlePlanner {
  private groups=new Map<string,CableRouteItem[]>();
  private edges=new Map<CableRouteItem,readonly [number,number]>();
  private order=new Map<CableRouteItem,number>();
  add(route:CableRouteItem,a:string,b:string,guide:string,exits:readonly [number,number]|undefined,sortKey=0) {
    if (route.routingStyle!=='structured' || route.continuation) return;
    if (!route.organizerYs) guide=guide || 'inter-rack';
    if (exits) {
      // On unassisted exits only spread outward, never back over a row of ports.
      guide='edge:'+guide;
      this.edges.set(route,exits);
    }
    const key=JSON.stringify(a<b?[a,b,route.category,route.ductSide??'auto',guide]:
      [b,a,route.category,route.ductSide??'auto',guide]);
    let group=this.groups.get(key);
    if (!group) this.groups.set(key,group=[]);
    group.push(route);
    this.order.set(route,sortKey);
  }
  finish():string[][] {
    const bundles:string[][]=[];
    for (const [key,group] of this.groups) {
      if (group.length<2) continue;
      group.sort((x,y)=>(this.order.get(x)??0)-(this.order.get(y)??0));
      const usesRailOrTray=group.some(item=>
        !item.organizerYs || item.viaSideDuct ||
        Math.abs(item.organizerYs[0]!-item.organizerYs[item.organizerYs.length-1]!)>=0.5
      );
      if (usesRailOrTray) {
        bundles.push(group.map(item=>{
          item.bundleKey=key;
          return item.id;
        }));
      }
      const tracks=Math.min(group.length,5);
      for (let i=0;i<group.length;i++) {
        const item=group[i]!;
        const rows=item.organizerYs;
        if (!rows) continue;
        const offset=((i%tracks)-(tracks-1)/2)*2.8;
        const delta=rows[1]!-rows[0]!;
        // Separate the two legs of a side-channel loop inside the same guide.
        const exits=this.edges.get(item);
        if (exits) {
          const stagger=(i%tracks)*1.3;
          item.organizerYs=[rows[0]!+exits[0]*stagger,rows[1]!+exits[1]*stagger];
        } else if (item.viaSideDuct && Math.abs(delta)<10) {
          const center=(rows[0]!+rows[1]!)/2;
          const sign=delta<0?-1:1;
          item.organizerYs=[center-sign*(6+offset*.65),center+sign*(6+offset*.65)];
        } else if (offset) {
          item.organizerYs=[rows[0]!+offset,rows[1]!+offset];
        }
      }
    }
    return bundles;
  }
}
