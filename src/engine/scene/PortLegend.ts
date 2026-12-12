// Shared by the cached faceplate texture, catalog canvas and Pixi vector fallback.
interface Path {
  moveTo(x:number,y:number):unknown;
  lineTo(x:number,y:number):unknown;
}

export function portNumber(name:string):string | undefined {
  return name.match(/(?:^|\D)(\d{1,2})$/)?.[1]?.padStart(2,'0');
}

// The printed strip shares the six-jack chassis boundaries. Its dividers
// fall halfway between real sockets, including nonuniform catalog spacing.
export function patchStrips(ports:readonly {x:number;y:number;type:string}[]) {
  if (!ports.length || ports.some(p=>p.type!=='rj45' || p.y!==ports[0]!.y || p.y<14 || p.y>16)) return [];
  const centers=ports.map(p=>p.x).sort((a,b)=>a-b);
  const strips=[];
  for (let i=0;i<centers.length;i+=6) {
    const group=centers.slice(i,i+6);
    const first=group[0]!,last=group[group.length-1]!;
    const left=first-Math.min(5.1,(first-(centers[i-1] ?? -Infinity))*.46);
    const right=last+Math.min(5.1,((centers[i+6] ?? Infinity)-last)*.46);
    strips.push({left,width:right-left,dividers:group.slice(1).map((x,k)=>(x+group[k]!)/2)});
  }
  return strips;
}

const digitMasks = [63, 6, 91, 79, 102, 109, 125, 7, 127, 111];
const segments = [[0,0,2,0],[2,0,2,2],[2,2,2,4],[2,4,0,4],[0,4,0,2],[0,2,0,0],[0,2,2,2]] as const;

export function drawDigits(g: Path, digits: string, center: number, y: number, scale=1): void {
  let x = center - (digits.length * 3 - 1) * scale / 2;
  for (const digit of digits) {
    // A single vertical stroke sits in the middle of its character cell.
    if (digit==='1') {
      g.moveTo(x+scale,y);
      g.lineTo(x+scale,y+4*scale);
      x+=3*scale;
      continue;
    }
    const mask = digitMasks[Number(digit)]!;
    for (let i = 0; i < segments.length; i++) {
      if (!(mask & (1 << i))) continue;
      const [a,b,c,d] = segments[i]!;
      g.moveTo(x+a*scale, y+b*scale);
      g.lineTo(x+c*scale, y+d*scale);
    }
    x += 3*scale;
  }
}
