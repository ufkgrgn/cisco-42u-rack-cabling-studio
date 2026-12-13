import {chromium} from 'playwright';
import {preview} from 'vite';
import {resolve} from 'node:path';
import {readFile} from 'node:fs/promises';
import assert from 'node:assert/strict';

// node scripts/benchmark-plans.mjs <production build directory>
// Measures browser frame intervals, not GPU execution times.
const server=await preview({build:{outDir:resolve(process.argv[2]??'dist')},preview:{host:'127.0.0.1',open:false}});
let browser;
try{
browser=await chromium.launch({channel:process.platform==='win32'?'msedge':undefined,headless:true});

const p=await browser.newPage({viewport:{width:1440,height:900}});
const errors=[];
p.on('pageerror',e=>errors.push(e.message));
p.setDefaultTimeout(15000);
await p.addInitScript(()=>{
  const original=CanvasRenderingContext2D.prototype.setTransform;
  window.planFrames=0;
  CanvasRenderingContext2D.prototype.setTransform=function(...args){
    if(this.canvas.closest?.('.plan-stage'))window.planFrames++;
    return original.apply(this,args);
  };
});
await p.goto(server.resolvedUrls.local[0]+'studio.html');
await p.waitForSelector('[data-engine-status="ready"]');

const obj=JSON.parse(await readFile(new URL('../tests/fixtures/product/project-rich-v1.json',import.meta.url),'utf8')),t=obj.topology;
t.customCatalog['pilot-switch'].ports=Array.from({length:50},(_,i)=>({id:'p'+i,name:'GE'+i,type:'rj45'}));
t.racks=Array.from({length:100},(_,i)=>({id:'rack-'+(i+1),name:'Rack '+(i+1),heightU:42,devices:['a','b'].map((k,j)=>({instanceId:k+i,name:k+i,topU:30-j*4,uHeight:1,catalogKey:'pilot-switch',face:'front'}))}));
t.cables=Array.from({length:5000},(_,i)=>{let a=Math.floor(i/50),b=(a+1)%100;return {id:'C-'+i,from:{rackId:t.racks[a].id,instanceId:'a'+a,portId:'p'+i%50},to:{rackId:t.racks[b].id,instanceId:'b'+b,portId:'p'+i%50},color:'#2563eb',medium:'Cat6A',lengthMeters:2}});
await p.getByTestId('toolbar-mode-topology').click();await p.locator('.plan-stage canvas').waitFor();
await p.getByTestId('shared-project-import-input').setInputFiles({name:'large.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify({schemaVersion:1,projectId:obj.projectId,metadata:obj.metadata,revision:1,topology:t}))});
await p.locator('footer').filter({hasText:'Cables: 5000'}).waitFor();
for(const name of ['topology','floor']){
 await p.getByTestId('toolbar-mode-'+name).click();await p.locator('.plan-stage canvas').waitFor();await p.waitForTimeout(400);
 console.log(name,await p.locator('.plan-count').innerText());
 const stats=await p.evaluate(async()=>{
 const frames=[],next=()=>new Promise(r=>requestAnimationFrame(r)),el=document.querySelector('.plan-stage canvas');
 const idle=window.planFrames;
 await new Promise(r=>setTimeout(r,500));
 const before=window.planFrames;
 let prev=await next();
 for(let i=0;i<125;i++){
 el.dispatchEvent(new WheelEvent('wheel',{clientX:450,clientY:400,deltaY:i%40<20?-30:30}));
 const time=await next();
 if(i>4)frames.push(time-prev);
 prev=time;
 }
 frames.sort((a,b)=>a-b);
 return {idle:before-idle,draws:window.planFrames-before,p95:frames[113],max:frames.at(-1),over25:frames.filter(t=>t>25).length}
 });
 console.log(stats);
 assert.equal(stats.idle,0);
 assert.ok(stats.draws>=120);
}

assert.deepEqual(errors,[]);
}finally{
  await browser?.close();
  server.httpServer.close();
}
