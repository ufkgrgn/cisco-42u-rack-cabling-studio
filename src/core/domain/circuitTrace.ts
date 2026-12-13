// ============================================================================
// Pure Headless Graph-Based Multi-Hop Circuit Tracing Engine
// Traces end-to-end physical paths across active devices, passive patch panels
// (explicit & front/rear pass-through), and inter-rack ties with cycle safety.
// Zero DOM / browser / global references.
// ============================================================================

import type {
  CableEndpoint,
  CableRun,
  DeviceCatalogItem,
  DeviceInstance,
  ProjectModel,
  RackModel,
} from '../types';
import {
  CatalogResolverInput,
  getEndpointPortKey,
  isPassivePatchPanel,
  normalizeCatalogResolver,
} from './networkRules';

export interface PassThroughPair {
  fromPortId: string;
  fromFace?: 'front' | 'rear';
  toPortId: string;
  toFace?: 'front' | 'rear';
}

export interface CircuitTraceOptions {
  /** Explicit per-device internal pass-through port pairs (keyed by deviceInstanceId) */
  passThroughMappings?: Readonly<Record<string, readonly PassThroughPair[]>>;
  /** Automatically infer 1-to-1 front<->rear punchdown pass-through on passive panels (default: true) */
  inferFrontRearPassThrough?: boolean;
  /** Maximum hop safety ceiling (default: 100) */
  maxHops?: number;
}

export interface CircuitCableHop {
  type: 'cable';
  cableId: string;
  cable: CableRun;
  from: CableEndpoint;
  to: CableEndpoint;
  isInterRack: boolean;
  lengthMeters: number;
}

export interface CircuitPassThroughHop {
  type: 'pass-through';
  rackId: string;
  deviceInstanceId: string;
  catalogId: string;
  fromPortId: string;
  fromFace: 'front' | 'rear';
  toPortId: string;
  toFace: 'front' | 'rear';
}

export type CircuitHop = CircuitCableHop | CircuitPassThroughHop;

export interface CircuitTerminal {
  endpoint: CableEndpoint;
  rackId: string;
  deviceInstanceId: string;
  catalogId?: string;
  deviceLabel?: string;
  isActiveDevice: boolean;
}

export type CircuitStopCode =
  | 'ACTIVE_TERMINAL'
  | 'NO_CABLE_ON_PORT'
  | 'CABLE_NOT_FOUND'
  | 'MISSING_DEVICE'
  | 'NO_PASSTHROUGH_MAPPING'
  | 'OPEN_PORT'
  | 'AMBIGUOUS_PORT'
  | 'CYCLE_DETECTED'
  | 'MAX_HOPS_EXCEEDED';

export interface CircuitStopReason {
  code: CircuitStopCode;
  message: string;
  endpoint?: CableEndpoint;
  cableId?: string;
}

export type CircuitTraceStatus = 'complete' | 'open' | 'cycle' | 'broken' | 'not-found';

export interface CircuitTraceResult {
  status: CircuitTraceStatus;
  hops: CircuitHop[];
  terminals: CircuitTerminal[];
  cableIds: string[];
  deviceIds: string[];
  rackIds: string[];
  isInterRack: boolean;
  totalLengthMeters: number;
  hasCycle: boolean;
  stops: CircuitStopReason[];
}

interface DeviceLookupEntry {
  rack: RackModel;
  device: DeviceInstance;
  catalog?: DeviceCatalogItem;
}

interface TraceGraph {
  devicesById: Map<string, DeviceLookupEntry>;
  cablesByEndpoint: Map<string, CableRun[]>;
  cablesById: Map<string, CableRun>;
}

function buildTraceGraph(
  project: ProjectModel,
  catalogResolver?: CatalogResolverInput
): TraceGraph {
  const resolve = normalizeCatalogResolver(catalogResolver, project.customCatalog);
  const devicesById = new Map<string, DeviceLookupEntry>();

  for (const rack of project.racks) {
    for (const device of rack.devices) {
      devicesById.set(device.instanceId, {
        rack,
        device,
        catalog: resolve(device.catalogId),
      });
    }
  }

  const cablesByEndpoint = new Map<string, CableRun[]>();
  const cablesById = new Map<string, CableRun>();

  for (const cable of project.cables) {
    cablesById.set(cable.id, cable);
    for (const ep of [cable.from, cable.to]) {
      const key = getEndpointPortKey(ep);
      let list = cablesByEndpoint.get(key);
      if (!list) {
        list = [];
        cablesByEndpoint.set(key, list);
      }
      list.push(cable);
    }
  }

  return { devicesById, cablesByEndpoint, cablesById };
}

function extractLegacyPairs(
  project: ProjectModel,
  device: DeviceInstance
): PassThroughPair[] {
  const result: PassThroughPair[] = [];

  const extPairsMap = project.legacyExtensions?.['passThroughPairs'] as
    | Record<string, unknown>
    | undefined;
  const rawList =
    (extPairsMap && Array.isArray(extPairsMap[device.instanceId])
      ? (extPairsMap[device.instanceId] as unknown[])
      : undefined) ??
    (Array.isArray((device as unknown as Record<string, unknown>)['passThroughPairs'])
      ? ((device as unknown as Record<string, unknown>)['passThroughPairs'] as unknown[])
      : undefined);

  if (!rawList) return result;

  for (const raw of rawList) {
    if (!raw || typeof raw !== 'object') continue;
    const rec = raw as Record<string, unknown>;
    const fromPortId =
      typeof rec['fromPortId'] === 'string'
        ? rec['fromPortId']
        : typeof rec['a'] === 'string'
          ? rec['a']
          : typeof rec['from'] === 'string'
            ? rec['from']
            : undefined;
    const toPortId =
      typeof rec['toPortId'] === 'string'
        ? rec['toPortId']
        : typeof rec['b'] === 'string'
          ? rec['b']
          : typeof rec['to'] === 'string'
            ? rec['to']
            : undefined;

    if (fromPortId && toPortId) {
      result.push({
        fromPortId,
        fromFace: rec['fromFace'] === 'rear' ? 'rear' : rec['fromFace'] === 'front' ? 'front' : undefined,
        toPortId,
        toFace: rec['toFace'] === 'rear' ? 'rear' : rec['toFace'] === 'front' ? 'front' : undefined,
      });
    }
  }

  return result;
}

function resolvePassThroughPeer(
  project: ProjectModel,
  entry: DeviceLookupEntry,
  incoming: CableEndpoint,
  options: CircuitTraceOptions
): { portId: string; face: 'front' | 'rear' } | null {
  const { device, catalog } = entry;

  // 1. Check explicit mappings from options or legacy extensions
  const explicitPairs = [
    ...(options.passThroughMappings?.[device.instanceId] ?? []),
    ...extractLegacyPairs(project, device),
  ];

  for (const pair of explicitPairs) {
    const matchesFrom =
      pair.fromPortId === incoming.portId &&
      (pair.fromFace === undefined || pair.fromFace === incoming.face);
    if (matchesFrom) {
      return {
        portId: pair.toPortId,
        face: pair.toFace ?? incoming.face,
      };
    }

    const matchesTo =
      pair.toPortId === incoming.portId &&
      (pair.toFace === undefined || pair.toFace === incoming.face);
    if (matchesTo) {
      return {
        portId: pair.fromPortId,
        face: pair.fromFace ?? incoming.face,
      };
    }
  }

  // 2. Infer canonical front <-> rear punchdown mapping on passive panels
  const inferFrontRear = options.inferFrontRearPassThrough ?? true;
  if (!inferFrontRear || !catalog) return null;

  const frontPorts = catalog.ports ?? [];
  const rearPorts = catalog.rearPorts ?? [];
  if (frontPorts.length === 0 || rearPorts.length === 0) return null;

  if (incoming.face === 'front') {
    // Pattern A: pt_5 -> rear_pt_5
    const prefixed = `rear_${incoming.portId}`;
    const byPrefixed = rearPorts.find((p) => p.id === prefixed);
    if (byPrefixed) return { portId: byPrefixed.id, face: 'rear' };

    // Pattern B: identical ID on opposite face
    const bySameId = rearPorts.find((p) => p.id === incoming.portId);
    if (bySameId) return { portId: bySameId.id, face: 'rear' };

    // Pattern C: 1-to-1 positional index when front & rear port counts match
    if (frontPorts.length === rearPorts.length) {
      const idx = frontPorts.findIndex((p) => p.id === incoming.portId);
      const rearPort = idx >= 0 ? rearPorts[idx] : undefined;
      if (rearPort && rearPort.type !== 'terminal') {
        return { portId: rearPort.id, face: 'rear' };
      }
    }
  } else {
    // Entering on rear face
    // Pattern A: rear_pt_5 -> pt_5
    if (incoming.portId.startsWith('rear_')) {
      const stripped = incoming.portId.slice('rear_'.length);
      const byStripped = frontPorts.find((p) => p.id === stripped);
      if (byStripped) return { portId: byStripped.id, face: 'front' };
    }

    // Pattern B: identical ID on opposite face
    const bySameId = frontPorts.find((p) => p.id === incoming.portId);
    if (bySameId) return { portId: bySameId.id, face: 'front' };

    // Pattern C: 1-to-1 positional index
    if (frontPorts.length === rearPorts.length) {
      const idx = rearPorts.findIndex((p) => p.id === incoming.portId);
      const frontPort = idx >= 0 ? frontPorts[idx] : undefined;
      if (frontPort && frontPort.type !== 'terminal') {
        return { portId: frontPort.id, face: 'front' };
      }
    }
  }

  return null;
}

function reverseHop(hop: CircuitHop): CircuitHop {
  if (hop.type === 'cable') {
    return {
      ...hop,
      from: hop.to,
      to: hop.from,
    };
  }
  return {
    ...hop,
    fromPortId: hop.toPortId,
    fromFace: hop.toFace,
    toPortId: hop.fromPortId,
    toFace: hop.fromFace,
  };
}

interface BranchTraceResult {
  hops: CircuitHop[];
  terminal: CircuitTerminal | null;
  stops: CircuitStopReason[];
  hasCycle: boolean;
  isBroken: boolean;
  isOpen: boolean;
}

function extendFromEndpoint(
  project: ProjectModel,
  graph: TraceGraph,
  startEndpoint: CableEndpoint,
  visitedCables: Set<string>,
  visitedPorts: Set<string>,
  options: CircuitTraceOptions
): BranchTraceResult {
  const maxHops = options.maxHops ?? 100;
  const hops: CircuitHop[] = [];
  const stops: CircuitStopReason[] = [];
  let terminal: CircuitTerminal | null = null;
  let hasCycle = false;
  let isBroken = false;
  let isOpen = false;

  let current: CableEndpoint | null = startEndpoint;

  while (current) {
    if (hops.length >= maxHops) {
      stops.push({
        code: 'MAX_HOPS_EXCEEDED',
        message: `Circuit trace exceeded maximum hop limit (${maxHops}).`,
        endpoint: current,
      });
      hasCycle = true;
      break;
    }

    const entry = graph.devicesById.get(current.deviceInstanceId);
    if (!entry || entry.rack.id !== current.rackId) {
      isBroken = true;
      stops.push({
        code: 'MISSING_DEVICE',
        message: `Endpoint device '${current.deviceInstanceId}' not found in rack '${current.rackId}'.`,
        endpoint: current,
      });
      break;
    }

    const passive = isPassivePatchPanel(entry.catalog, entry.device.catalogId);
    if (!passive) {
      terminal = {
        endpoint: current,
        rackId: entry.rack.id,
        deviceInstanceId: entry.device.instanceId,
        catalogId: entry.device.catalogId,
        deviceLabel: entry.device.customLabel || entry.catalog?.name || entry.device.catalogId,
        isActiveDevice: true,
      };
      break;
    }

    const peer = resolvePassThroughPeer(project, entry, current, options);
    if (!peer) {
      isOpen = true;
      terminal = {
        endpoint: current,
        rackId: entry.rack.id,
        deviceInstanceId: entry.device.instanceId,
        catalogId: entry.device.catalogId,
        deviceLabel: entry.device.customLabel || entry.catalog?.name || entry.device.catalogId,
        isActiveDevice: false,
      };
      stops.push({
        code: 'NO_PASSTHROUGH_MAPPING',
        message: `Passive panel '${entry.device.instanceId}' port '${current.face}:${current.portId}' has no pass-through mapping.`,
        endpoint: current,
      });
      break;
    }

    const peerEndpoint: CableEndpoint = {
      rackId: current.rackId,
      deviceInstanceId: current.deviceInstanceId,
      portId: peer.portId,
      face: peer.face,
    };
    const peerKey = getEndpointPortKey(peerEndpoint);

    if (visitedPorts.has(peerKey)) {
      hasCycle = true;
      stops.push({
        code: 'CYCLE_DETECTED',
        message: `Cycle detected at passive panel port '${peerKey}'.`,
        endpoint: peerEndpoint,
      });
      break;
    }
    visitedPorts.add(peerKey);

    hops.push({
      type: 'pass-through',
      rackId: current.rackId,
      deviceInstanceId: current.deviceInstanceId,
      catalogId: entry.device.catalogId,
      fromPortId: current.portId,
      fromFace: current.face,
      toPortId: peer.portId,
      toFace: peer.face,
    });

    const attachedCables = graph.cablesByEndpoint.get(peerKey) ?? [];
    if (attachedCables.length === 0) {
      isOpen = true;
      terminal = {
        endpoint: peerEndpoint,
        rackId: entry.rack.id,
        deviceInstanceId: entry.device.instanceId,
        catalogId: entry.device.catalogId,
        deviceLabel: entry.device.customLabel || entry.catalog?.name || entry.device.catalogId,
        isActiveDevice: false,
      };
      stops.push({
        code: 'OPEN_PORT',
        message: `No outgoing cable connected to passive panel port '${peerKey}'.`,
        endpoint: peerEndpoint,
      });
      break;
    }

    if (attachedCables.length > 1) {
      isBroken = true;
      stops.push({
        code: 'AMBIGUOUS_PORT',
        message: `Multiple cables (${attachedCables.length}) attached to port '${peerKey}'.`,
        endpoint: peerEndpoint,
      });
      break;
    }

    const nextCable = attachedCables[0]!;
    if (visitedCables.has(nextCable.id)) {
      hasCycle = true;
      stops.push({
        code: 'CYCLE_DETECTED',
        message: `Cycle detected revisiting cable '${nextCable.id}'.`,
        endpoint: peerEndpoint,
        cableId: nextCable.id,
      });
      break;
    }
    visitedCables.add(nextCable.id);

    const farEndpoint =
      getEndpointPortKey(nextCable.from) === peerKey ? nextCable.to : nextCable.from;
    const farKey = getEndpointPortKey(farEndpoint);

    hops.push({
      type: 'cable',
      cableId: nextCable.id,
      cable: nextCable,
      from: peerEndpoint,
      to: farEndpoint,
      isInterRack: peerEndpoint.rackId !== farEndpoint.rackId,
      lengthMeters: typeof nextCable.lengthMeters === 'number' ? nextCable.lengthMeters : 0,
    });

    if (visitedPorts.has(farKey)) {
      hasCycle = true;
      stops.push({
        code: 'CYCLE_DETECTED',
        message: `Cycle detected closing back onto port '${farKey}' via cable '${nextCable.id}'.`,
        endpoint: farEndpoint,
        cableId: nextCable.id,
      });
      break;
    }
    visitedPorts.add(farKey);

    current = farEndpoint;
  }

  return { hops, terminal, stops, hasCycle, isBroken, isOpen };
}

function finalizeTraceResult(
  hops: CircuitHop[],
  terminals: CircuitTerminal[],
  stops: CircuitStopReason[],
  hasCycle: boolean,
  isBroken: boolean,
  isOpen: boolean
): CircuitTraceResult {
  const cableIds: string[] = [];
  const deviceIdsSet = new Set<string>();
  const rackIdsSet = new Set<string>();
  let totalLengthMeters = 0;

  for (const hop of hops) {
    if (hop.type === 'cable') {
      cableIds.push(hop.cableId);
      deviceIdsSet.add(hop.from.deviceInstanceId);
      deviceIdsSet.add(hop.to.deviceInstanceId);
      rackIdsSet.add(hop.from.rackId);
      rackIdsSet.add(hop.to.rackId);
      totalLengthMeters += hop.lengthMeters;
    } else {
      deviceIdsSet.add(hop.deviceInstanceId);
      rackIdsSet.add(hop.rackId);
    }
  }

  for (const term of terminals) {
    deviceIdsSet.add(term.deviceInstanceId);
    rackIdsSet.add(term.rackId);
  }

  const rackIds = Array.from(rackIdsSet);
  let status: CircuitTraceStatus;
  if (hasCycle) {
    status = 'cycle';
  } else if (isBroken) {
    status = 'broken';
  } else if (isOpen) {
    status = 'open';
  } else {
    status = 'complete';
  }

  return {
    status,
    hops,
    terminals,
    cableIds,
    deviceIds: Array.from(deviceIdsSet),
    rackIds,
    isInterRack: rackIds.length > 1,
    totalLengthMeters: Math.round(totalLengthMeters * 100) / 100,
    hasCycle,
    stops,
  };
}

/**
 * Traces an end-to-end physical circuit starting from a cable ID, extending
 * symmetrically in both directions across passive panels and inter-rack ties.
 */
export function traceCircuitFromCable(
  project: ProjectModel,
  cableId: string,
  catalogResolver?: CatalogResolverInput,
  options: CircuitTraceOptions = {}
): CircuitTraceResult {
  return traceInGraph(project,buildTraceGraph(project,catalogResolver),cableId,options);
}

// A single index for the entire diagram, including passive pass-throughs.
export function circuitIndex(project:ProjectModel,resolver:CatalogResolverInput){
  const graph=buildTraceGraph(project,resolver);
  return (id:string)=>traceInGraph(project,graph,id,{});
}

function traceInGraph(project:ProjectModel,graph:TraceGraph,cableId:string,options:CircuitTraceOptions):CircuitTraceResult {
  const startCable = graph.cablesById.get(cableId);

  if (!startCable) {
    return {
      status: 'not-found',
      hops: [],
      terminals: [],
      cableIds: [],
      deviceIds: [],
      rackIds: [],
      isInterRack: false,
      totalLengthMeters: 0,
      hasCycle: false,
      stops: [
        {
          code: 'CABLE_NOT_FOUND',
          message: `Cable '${cableId}' was not found in project.`,
          cableId,
        },
      ],
    };
  }

  const visitedCables = new Set<string>([startCable.id]);
  const visitedPorts = new Set<string>([
    getEndpointPortKey(startCable.from),
    getEndpointPortKey(startCable.to),
  ]);

  const leftBranch = extendFromEndpoint(
    project,
    graph,
    startCable.from,
    visitedCables,
    visitedPorts,
    options
  );
  const rightBranch = extendFromEndpoint(
    project,
    graph,
    startCable.to,
    visitedCables,
    visitedPorts,
    options
  );

  const reversedLeftHops = [...leftBranch.hops].reverse().map(reverseHop);
  const centerHop: CircuitCableHop = {
    type: 'cable',
    cableId: startCable.id,
    cable: startCable,
    from: startCable.from,
    to: startCable.to,
    isInterRack: startCable.from.rackId !== startCable.to.rackId,
    lengthMeters: typeof startCable.lengthMeters === 'number' ? startCable.lengthMeters : 0,
  };

  const hops: CircuitHop[] = [...reversedLeftHops, centerHop, ...rightBranch.hops];
  const terminals: CircuitTerminal[] = [];
  if (leftBranch.terminal) terminals.push(leftBranch.terminal);
  if (rightBranch.terminal) terminals.push(rightBranch.terminal);

  return finalizeTraceResult(
    hops,
    terminals,
    [...leftBranch.stops, ...rightBranch.stops],
    leftBranch.hasCycle || rightBranch.hasCycle,
    leftBranch.isBroken || rightBranch.isBroken,
    leftBranch.isOpen || rightBranch.isOpen
  );
}

/**
 * Traces an end-to-end physical circuit starting from a specific port endpoint.
 * Anchors the ordered hop list starting at `startEndpoint` when it is an active terminal.
 */
export function traceCircuitFromPort(
  project: ProjectModel,
  startEndpoint: CableEndpoint,
  catalogResolver?: CatalogResolverInput,
  options: CircuitTraceOptions = {}
): CircuitTraceResult {
  const graph = buildTraceGraph(project, catalogResolver);
  const startKey = getEndpointPortKey(startEndpoint);
  const attachedCables = graph.cablesByEndpoint.get(startKey) ?? [];

  if (attachedCables.length === 0) {
    // Check if startEndpoint is an open passive panel port whose pass-through side has a cable
    const entry = graph.devicesById.get(startEndpoint.deviceInstanceId);
    if (entry && entry.rack.id === startEndpoint.rackId && isPassivePatchPanel(entry.catalog, entry.device.catalogId)) {
      const visitedCables = new Set<string>();
      const visitedPorts = new Set<string>([startKey]);
      const branch = extendFromEndpoint(
        project,
        graph,
        startEndpoint,
        visitedCables,
        visitedPorts,
        options
      );
      if (branch.hops.some((h) => h.type === 'cable')) {
        const startTerm: CircuitTerminal = {
          endpoint: startEndpoint,
          rackId: entry.rack.id,
          deviceInstanceId: entry.device.instanceId,
          catalogId: entry.device.catalogId,
          deviceLabel: entry.device.customLabel || entry.catalog?.name || entry.device.catalogId,
          isActiveDevice: false,
        };
        const terminals = branch.terminal ? [startTerm, branch.terminal] : [startTerm];
        return finalizeTraceResult(
          branch.hops,
          terminals,
          [
            {
              code: 'OPEN_PORT',
              message: `Starting passive port '${startKey}' has no attached cable.`,
              endpoint: startEndpoint,
            },
            ...branch.stops,
          ],
          branch.hasCycle,
          branch.isBroken,
          true
        );
      }
    }

    return {
      status: 'not-found',
      hops: [],
      terminals: [],
      cableIds: [],
      deviceIds: [],
      rackIds: [],
      isInterRack: false,
      totalLengthMeters: 0,
      hasCycle: false,
      stops: [
        {
          code: 'NO_CABLE_ON_PORT',
          message: `No cable connected to port '${startKey}'.`,
          endpoint: startEndpoint,
        },
      ],
    };
  }

  if (attachedCables.length > 1) {
    return {
      status: 'broken',
      hops: [],
      terminals: [],
      cableIds: attachedCables.map((c) => c.id),
      deviceIds: [startEndpoint.deviceInstanceId],
      rackIds: [startEndpoint.rackId],
      isInterRack: false,
      totalLengthMeters: 0,
      hasCycle: false,
      stops: [
        {
          code: 'AMBIGUOUS_PORT',
          message: `Multiple cables (${attachedCables.length}) are connected to port '${startKey}'.`,
          endpoint: startEndpoint,
        },
      ],
    };
  }

  const startCable = attachedCables[0]!;
  const farEndpoint =
    getEndpointPortKey(startCable.from) === startKey ? startCable.to : startCable.from;
  const farKey = getEndpointPortKey(farEndpoint);

  const visitedCables = new Set<string>([startCable.id]);
  const visitedPorts = new Set<string>([startKey, farKey]);

  const backwardBranch = extendFromEndpoint(
    project,
    graph,
    startEndpoint,
    visitedCables,
    visitedPorts,
    options
  );
  const forwardBranch = extendFromEndpoint(
    project,
    graph,
    farEndpoint,
    visitedCables,
    visitedPorts,
    options
  );

  const reversedBackHops = [...backwardBranch.hops].reverse().map(reverseHop);
  const firstCableHop: CircuitCableHop = {
    type: 'cable',
    cableId: startCable.id,
    cable: startCable,
    from: startEndpoint,
    to: farEndpoint,
    isInterRack: startEndpoint.rackId !== farEndpoint.rackId,
    lengthMeters: typeof startCable.lengthMeters === 'number' ? startCable.lengthMeters : 0,
  };

  const hops: CircuitHop[] = [...reversedBackHops, firstCableHop, ...forwardBranch.hops];
  const terminals: CircuitTerminal[] = [];
  if (backwardBranch.terminal) terminals.push(backwardBranch.terminal);
  if (forwardBranch.terminal) terminals.push(forwardBranch.terminal);

  return finalizeTraceResult(
    hops,
    terminals,
    [...backwardBranch.stops, ...forwardBranch.stops],
    backwardBranch.hasCycle || forwardBranch.hasCycle,
    backwardBranch.isBroken || forwardBranch.isBroken,
    backwardBranch.isOpen || forwardBranch.isOpen
  );
}
