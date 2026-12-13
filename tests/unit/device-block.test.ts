import { beforeEach, describe, expect, it } from 'vitest';
import { blockCommand, deviceBlock } from '../../src/core/history/commands/DeviceBlock';
import { GroupCommand } from '../../src/core/history/commands/GroupCommand';
import { useHistoryStore } from '../../src/core/state/historyStore';
import { DEFAULT_INITIAL_PROJECT, useProjectStore } from '../../src/core/state/projectStore';
import type {CableRun} from '../../src/core/persistence/schemas';
import type { DeviceInstance } from '../../src/core/types';

const history = useHistoryStore.getState;
const project = () => useProjectStore.getState().project;
const device = (instanceId: string, startU: number, rackId = 'left'): DeviceInstance => ({
  instanceId, startU, rackId, face: 'front', uHeight: 1,
  catalogId: instanceId === 'sw' ? 'cisco-catalyst-9300' : 'patch-panel-24'
});
const cable = (id: string, portId: string, target: string): CableRun => ({
  id, lengthMeters:1.5, category: 'copper', color: '#2563eb', routingStyle: 'structured',
  from: { rackId: 'left', deviceInstanceId: 'sw', portId, face: 'front' },
  to: { rackId: 'left', deviceInstanceId: target, portId: 'pt_1', face: 'front' }
});

describe('device block history', () => {
  beforeEach(() => {
    const rack = DEFAULT_INITIAL_PROJECT.racks[0]!;
    useProjectStore.getState().setProject({
      ...DEFAULT_INITIAL_PROJECT,
      activeRackId: 'left',
      racks: [
        { ...rack, id: 'left', devices: [device('sw', 1), device('panel', 2), device('outside', 5)] },
        { ...rack, id: 'right', positionX: 750, devices: [] }
      ],
      cables: [cable('internal', 'port_1', 'panel'), cable('external', 'port_2', 'outside')]
    });
    history().clearHistory();
  });

  it('pastes only internal links with fresh IDs and reuses those IDs on redo', () => {
    const original = project();
    const copy = deviceBlock(original, ['panel', 'sw'], 'sw', true)!;
    const { cmd, ids } = blockCommand(copy, original, 'right', 10)!;
    expect(history().executeCommand(cmd).success).toBe(true);
    const pasted = project();
    expect(new Set(['sw', 'panel', 'outside', ...ids]).size).toBe(5);
    expect(pasted.racks[1]!.devices).toHaveLength(2);
    expect(pasted.racks[1]!.devices).toEqual(expect.arrayContaining([
      expect.objectContaining({ instanceId: ids[0], startU: 10, catalogId: 'cisco-catalyst-9300' }),
      expect.objectContaining({ instanceId: ids[1], startU: 11, catalogId: 'patch-panel-24' })
    ]));
    expect(pasted.cables).toHaveLength(3);
    expect(pasted.cables.slice(0, 2)).toEqual(original.cables);
    expect(new Set(pasted.cables.map(c => c.id)).size).toBe(3);
    expect(pasted.cables[2]).toMatchObject({
      from: { rackId: 'right', deviceInstanceId: ids[0], portId: 'port_1' },
      to: { rackId: 'right', deviceInstanceId: ids[1], portId: 'pt_1' }
    });
    expect(history().undo().success).toBe(true);
    expect(project().racks).toEqual(original.racks);
    expect(project().cables).toEqual(original.cables);
    expect(history().redo().success).toBe(true);
    expect(project().racks).toEqual(pasted.racks);
    expect(project().cables).toEqual(pasted.cables);
  });

  it('moves both devices across racks and updates only the affected cable endpoints', () => {
    const original = project();
    const move = deviceBlock(original, ['sw', 'panel'], 'panel', false)!;
    const { cmd } = blockCommand(move, original, 'right', 8)!;
    expect(history().executeCommand(cmd).success).toBe(true);
    const moved = project();
    expect(moved.racks[0]!.devices).toEqual([device('outside', 5)]);
    expect(moved.racks[1]!.devices).toEqual(expect.arrayContaining([
      device('sw', 7, 'right'), device('panel', 8, 'right')
    ]));
    expect(moved.cables).toMatchObject([
      { id: 'internal', from: { rackId: 'right' }, to: { rackId: 'right' } },
      { id: 'external', from: { rackId: 'right' }, to: { rackId: 'left' } }
    ]);
    expect(history().undo().success).toBe(true);
    expect(project().cables).toEqual(original.cables);
    expect(project().racks[1]!.devices).toEqual([]);
    expect(project().racks[0]!.devices).toEqual(expect.arrayContaining(original.racks[0]!.devices));
    expect(history().redo().success).toBe(true);
    expect(project().cables).toEqual(moved.cables);
    expect(project().racks).toEqual(moved.racks);
  });

  it.each([true, false])('publishes no partial changes if the second placement overlaps (copy=%s)', copy => {
    const before = useProjectStore.getState();
    const block = deviceBlock(project(), ['sw', 'panel'], 'sw', copy)!;
    // The leading panel fits at U6, then the switch hits the outside panel at U5.
    const { cmd } = blockCommand(block, project(), 'left', 5)!;
    const result = history().executeCommand(cmd);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/collision/i);
    expect(useProjectStore.getState()).toBe(before);
    expect(history().canUndo).toBe(false);
  });

  it('raises adjacent devices in one revision and undoes them together', () => {
    const before = useProjectStore.getState();
    expect(history().executeCommand(new GroupCommand('up', ['sw', 'panel'])).success).toBe(true);
    expect(useProjectStore.getState().revision).toBe(before.revision + 1);
    expect(project().racks[0]!.devices.map(d => d.startU)).toEqual([2, 3, 5]);
    expect(history().undo().success).toBe(true);
    expect(project().racks).toEqual(before.project.racks);
    expect(history().canUndo).toBe(false);
  });
});
