import {afterEach, expect, it, vi} from 'vitest';
import {runPulse,transition} from '../../src/engine/interaction/Feedback';
import type {Graphics} from 'pixi.js';
import type {PackedCableGeometry} from '../../src/engine/cabling/types';

afterEach(()=>{vi.unstubAllGlobals();vi.restoreAllMocks();});

it('uses distance along bends and stops requesting frames after one pass',()=>{
  const queue:FrameRequestCallback[]=[];
  vi.spyOn(performance,'now').mockReturnValue(0);
  vi.stubGlobal('requestAnimationFrame',(cb:FrameRequestCallback)=>queue.push(cb));
  vi.stubGlobal('matchMedia',()=>({matches:false}));
  const data={cableIds:['A'],vertexCounts:[4],vertexOffsets:[0],vertices:[0,0,0,0,0,10,30,10]};
  const light={visible:false,position:{set:vi.fn()}};
  runPulse(data as unknown as PackedCableGeometry,'A',light as unknown as Graphics,vi.fn());
  queue.shift()!(275);
  expect(light.position.set).toHaveBeenLastCalledWith(10,10);
  queue.shift()!(550);
  expect(light.visible).toBe(false);
  expect(queue).toHaveLength(0);
});

it('respects reduced motion without scheduling animation',()=>{
  const frame=vi.fn(),paint=vi.fn();
  vi.stubGlobal('requestAnimationFrame',frame);
  vi.stubGlobal('matchMedia',()=>({matches:true}));
  transition(145,paint);
  expect(paint).toHaveBeenCalledWith(1);
  expect(frame).not.toHaveBeenCalled();
});
