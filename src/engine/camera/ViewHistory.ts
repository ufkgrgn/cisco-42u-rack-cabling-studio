export type View = {x:number;y:number;zoom:number;face:'front'|'rear'};

// Store world centers, so history survives viewport resizes and Zen transitions.
export class ViewHistory {
  private views:View[]=[];
  private index=-1;
  get back() {return this.index>0;}
  get forward() {return this.index+1<this.views.length;}
  push(next:View) {
    const last=this.views[this.index];
    if (last && last.face===next.face && Math.abs(last.zoom-next.zoom)<.0001 &&
        Math.hypot(last.x-next.x,last.y-next.y)*next.zoom<1) return;
    this.views.splice(this.index+1);
    this.views.push(next);
    if (this.views.length>40) this.views.shift();
    this.index=this.views.length-1;
  }
  step(direction:1|-1) {
    const view=this.views[this.index+direction];
    if (view) this.index+=direction;
    return view;
  }
}
