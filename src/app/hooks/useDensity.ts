import {create} from 'zustand';
import {useLayoutEffect} from 'react';

export const densities=['compact','normal','relaxed'] as const;
type Density=typeof densities[number];
const key='rackstudio.density';
function readDensity():Density {
  try {return densities.find(d=>d===localStorage.getItem(key))??'normal';}
  catch {return 'normal';}
}

export const useDensity=create<{density:Density;setDensity:(value:Density)=>void}>(set=>({
  density:readDensity(),
  setDensity:density=>{
    set({density});
    try {localStorage.setItem(key,density);} catch { /* Session preference only. */ }
  },
}));

export function useApplyDensity(){
  const density=useDensity(s=>s.density);
  useLayoutEffect(()=>{
    document.documentElement.dataset.density=density;
    return ()=>{delete document.documentElement.dataset.density;};
  },[density]);
}
