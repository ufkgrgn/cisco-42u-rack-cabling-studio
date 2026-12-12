import { expect, it } from 'vitest';
import { portNumber, patchStrips } from '../../src/engine/scene/PortLegend';

it('prints two digits from the actual interface number without renumbering ports',()=>{
  expect(['Gi1/0/1','P02','Port 9','GE 24','Gi1/0/48','Console'].map(portNumber))
    .toEqual(['01','02','09','24','48',undefined]);
});

it('separates every six jacks and centers print dividers between neighboring sockets',()=>{
  const ports=Array.from({length:24},(_,i)=>({type:'rj45',x:70+i*14,y:16}));
  const banks=patchStrips([...ports].reverse());
  expect(banks).toHaveLength(4);
  expect(banks[0]!.dividers).toEqual([77,91,105,119,133]);
  expect(banks[0]!.left+banks[0]!.width).toBeLessThan(banks[1]!.left);
  expect(patchStrips([...ports,{...ports[0]!,y:22}])).toHaveLength(0);
});
