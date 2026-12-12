import { readFileSync, writeFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';

const context = createContext({ window: {}, localStorage: { getItem: () => null } });
for (const name of ['catalog', 'cisco-catalyst-catalog', 'cisco-nexus-routers-catalog',
  'cisco-master-catalog', 'physical-port-layouts']) {
  const source = new URL(`../js/2d/${name}.js`, import.meta.url);
  runInContext(readFileSync(source, 'utf8'), context, { filename: source.pathname });
}

const entries = Object.entries(context.window.RackStudio.HARDWARE_CATALOG);
const devices = entries.map(([id, item]) => {
  const anchors = new Map(item.portGeometry?.ports.map((port) => [port.id, port]));
  const cisco = id.startsWith('cisco-') || item.name.startsWith('Cisco');
  const ports = (definitions, face) => (definitions ?? []).map((port) => {
    const anchor = face === 'front' ? anchors.get(port.id) : undefined;
    const number = (value) => value === undefined ? undefined : Number(value.toFixed(4));
    return {
      id: port.id, name: port.name, type: port.type === 'power' ? 'c13' : port.type,
      group: port.group, row: port.row, speed: port.speed,
      poe: port.poe ?? (/\bPoE/i.test(port.speed ?? '') || undefined),
      xPct: number(anchor?.x ?? port.xPct), yPct: number(anchor?.y ?? port.yPct),
      facing: face, isCombo: port.isCombo, comboPeerPortId: port.comboPeerPortId,
    };
  });
  return {
    id, name: item.name, category: item.category, u: item.u, manufacturer: cisco ? 'Cisco' : 'Generic',
    modelTag: item.modelTag, desc: item.desc, powerWatts: item.powerWatts, heatBtu: item.heatBtu,
    ports: ports(item.ports, 'front'), rearPorts: ports(item.rearPorts, 'rear'),
  };
});

const target = new URL('../src/core/catalog/data/legacyCatalog.json', import.meta.url);
writeFileSync(target, '[\n' + devices.map((device) => '  ' + JSON.stringify(device)).join(',\n') + '\n]\n');
