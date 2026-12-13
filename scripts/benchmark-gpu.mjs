import {chromium} from 'playwright';
import {preview} from 'vite';
import {resolve} from 'node:path';
import {writeFile} from 'node:fs/promises';

// Usage: node scripts/benchmark-gpu.mjs <production build directory> <project.json> [results.json] [--close-up]
// Test page only. Timestamp writes bracket actual render passes, with a single readback after zoom.
function installTimers() {
  const request=GPUAdapter.prototype.requestDevice;
  GPUAdapter.prototype.requestDevice=async function(options={}) {
    if (!this.features.has('timestamp-query') || this.info.isFallbackAdapter || /swiftshader|software|llvmpipe/i.test(this.info.architecture+' '+this.info.description))
      throw Error('Hardware WebGPU timestamp queries unavailable');
    const device=await request.call(this,{...options,
      requiredFeatures:[...new Set([...(options.requiredFeatures??[]),'timestamp-query'])]});
    const count=2048;
    const querySet=device.createQuerySet({type:'timestamp',count});
    const begin=GPUCommandEncoder.prototype.beginRenderPass;
    const rows=[];
    let measuring=false,pass=0,frame;
    const raf=window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame=cb=>raf(t=>{
      if (!measuring) return cb(t);
      const start=performance.now();
      const before=pass;
      cb(t);
      if (pass===before) return;
      const end=performance.now();
      if (frame?.t!==t) {
        frame={t,start,first:before,zoom:document.querySelector('.zoom-dock span')?.textContent};
        rows.push(frame);
      }
      frame.end=end;
      frame.last=pass-1;
      frame.lod=document.querySelector('.zoom-dock span')?.dataset.lod;
    });
    GPUCommandEncoder.prototype.beginRenderPass=function(desc) {
      if (!measuring) return begin.call(this,desc);
      if (pass>=count) throw Error('GPU sample buffer full');
      return begin.call(this,{...desc,timestampWrites:{querySet,beginningOfPassWriteIndex:pass++,endOfPassWriteIndex:pass++}});
    };
    window.startTrial=()=>{measuring=true};
    window.endTrial=async()=>{
      measuring=false;
      if (!rows.length) throw Error('No WebGPU frames');
      const size=pass*8;
      const tmp=device.createBuffer({size,usage:GPUBufferUsage.QUERY_RESOLVE|GPUBufferUsage.COPY_SRC});
      const result=device.createBuffer({size,usage:GPUBufferUsage.MAP_READ|GPUBufferUsage.COPY_DST});
      const enc=device.createCommandEncoder();
      enc.resolveQuerySet(querySet,0,pass,tmp,0);
      enc.copyBufferToBuffer(tmp,0,result,0,size);
      device.queue.submit([enc.finish()]);
      await result.mapAsync(GPUMapMode.READ);
      const stamps=new BigUint64Array(result.getMappedRange());
      const frames=rows.map(({t,start,end,first,last,zoom,lod},i)=>({
        zoom,lod,gpu:Number(stamps[last]-stamps[first])/1e6,cpu:end-start,
        interval:i?t-rows[i-1].t:null
      }));
      result.unmap();tmp.destroy();result.destroy();querySet.destroy();
      return {vendor:this.info.vendor,architecture:this.info.architecture,frames};
    };
    return device;
  };
}
const [build,project,output]=process.argv.slice(2);
if (!build || !project) throw Error('Provide production build directory and project JSON');
const server=await preview({build:{outDir:resolve(build)},preview:{host:'127.0.0.1',open:false}});
let browser;
try {
  browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL||'msedge',headless:true});
  const page=await browser.newPage({viewport:{width:1440,height:900}});
  page.on('pageerror',e=>console.error(e.message));
  await page.addInitScript(installTimers);
  await page.goto(server.resolvedUrls.local[0]+'studio.html');
  await page.waitForSelector('[data-engine-status="ready"]');
  await page.getByTestId('shared-project-import-input').setInputFiles(resolve(project));
  await page.waitForTimeout(1800);
  const closeUp=process.argv.includes('--close-up');
  if (closeUp) {
    await page.getByRole('button',{name:/^(Kablolama|Cabling)$/}).click();
    await page.waitForTimeout(1200);
    // Frame the U32/33 patch panel and switch of the MDF fixture at 1440x900.
    await page.mouse.move(230,743);
    await page.mouse.down();
    await page.mouse.move(440,215,{steps:14});
    await page.mouse.up();
  } else await page.getByLabel(/^(Ekrana Sığdır|Fit to Screen)$/).click();
  await page.waitForTimeout(500);
  const data=await page.evaluate(async(closeUp)=>{
    if (!window.startTrial) throw Error('Hardware WebGPU timing unavailable');
    const canvas=document.querySelector('[data-engine-status="ready"] canvas');
    const rect=canvas.getBoundingClientRect();
    const next=()=>new Promise(resolve=>requestAnimationFrame(resolve));
    const sweep=closeUp ? [[17,-26],[17,26]] : [[14,-90],[20,90],[6,-90]];
    window.startTrial();
    for (let cycle=0;cycle<4;cycle++) {
      for (const [steps,deltaY] of sweep) {
        for (let i=0;i<steps;i++) {
          canvas.dispatchEvent(new WheelEvent('wheel',{bubbles:true,cancelable:true,clientX:rect.left+rect.width*.5,clientY:rect.top+rect.height*(closeUp ? .5 : .33),deltaY}));
          await next();
          await next();
        }
      }
    }
    return window.endTrial();
  },closeUp);
  if (output) await writeFile(output,JSON.stringify(data));
  console.log(data.vendor,data.architecture,data.frames.length,new Set(data.frames.map(x=>x.lod)));
  if (closeUp && !data.frames.some(f=>parseInt(f.zoom)>=340)) throw Error('Close-up did not reach 340%');
  if (!closeUp && new Set(data.frames.map(f=>f.lod)).size!==4) throw Error('Zoom sweep did not reach all four tiers. Use a single 42U rack.');
  if (!data.frames.some(x=>x.gpu>0)) throw Error('No valid GPU timestamp spans');
  for(const key of ['gpu','cpu','interval']){
    const a=data.frames.map(f=>f[key]).filter(x=>x!=null).sort((a,b)=>a-b);
    const limit=key==='interval'?25:1000/120;
    console.log(key,'p50 p95 p99 max (ms)',[.5,.95,.99,1].map(q=>a[Math.ceil(a.length*q)-1].toFixed(2)), 'over '+limit.toFixed(2)+' ms',a.filter(v=>v>limit).length);
  }
} finally {
  await browser?.close();
  server.httpServer.close();
}
