import {useEffect,useId,type RefObject} from 'react';

export function useToolHints(ref:RefObject<HTMLElement|null>){
  const id=useId();
  useEffect(()=>{
    const host=ref.current;
    if(!host)return;
    const tip=document.createElement('div');
    tip.className='canvas-hint';
    tip.id=id;
    tip.role='tooltip';
    let current:HTMLElement|undefined,timer=0;
    function clear(){
      window.clearTimeout(timer);
      current?.removeAttribute('aria-describedby');
      current=undefined;
      tip.remove();
    }
    function enter(e:PointerEvent|FocusEvent){
      if(!(e.target instanceof Element)||('pointerType' in e&&e.pointerType==='touch'))return;
      const button=e.target.closest<HTMLElement>('button[data-hint]:enabled');
      if(!button||current===button||!host||button.closest('.context'))return;
      clear();
      current=button;
      timer=window.setTimeout(()=>{
        if(!button.isConnected||!button.offsetWidth)return;
        const a=button.getBoundingClientRect(),base=host.getBoundingClientRect();
        tip.textContent=button.dataset.hint??'';
        const key=button.getAttribute('aria-keyshortcuts');
        if(key){
          const k=document.createElement('kbd');
          k.textContent=key;
          tip.append(k);
        }
        host.append(tip);
        button.setAttribute('aria-describedby',id);
        const left=(a.left+a.right)/2-base.left-tip.offsetWidth/2;
        tip.style.left=Math.max(6,Math.min(host.clientWidth-tip.offsetWidth-6,left))+'px';
        const top=a.top-base.top-tip.offsetHeight-12;
        tip.style.top=(top>6?top:a.bottom-base.top+12)+'px';
      },e.type==='focusin'?80:380);
    }
    function leave(e:PointerEvent|FocusEvent){
      if(current&&current.contains(e.target as Node)&&!current.contains(e.relatedTarget as Node|null))clear();
    }
    const controller=new AbortController(),opts={signal:controller.signal};
    host.addEventListener('pointerover',enter,opts);
    host.addEventListener('focusin',enter,opts);
    host.addEventListener('pointerout',leave,opts);
    host.addEventListener('focusout',leave,opts);
    host.addEventListener('pointerdown',clear,opts);
    host.addEventListener('wheel',clear,{...opts,passive:true});
    window.addEventListener('keydown',clear,opts);
    return ()=>{controller.abort();clear();};
  },[ref,id]);
}
