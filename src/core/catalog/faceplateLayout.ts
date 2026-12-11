/**
 * Deterministic Parametric Faceplate Port Coordinate Generator
 *
 * Computes normalized (xPct, yPct in [0, 1]) and physical EIA-310-D millimeter
 * coordinates for front and rear hardware ports without any DOM measurement.
 * Shared by 2D GPU canvas (PixiJS), 3D (Three.js), and NetBox catalog importers.
 */

import type { DeviceCategory, PortDefinition, PortType } from '../types';

/** EIA-310-D 19-inch rackmount standard dimensions (millimeters). */
export const EIA_FACEPLATE_WIDTH_MM = 482.6;
export const EIA_RACK_UNIT_HEIGHT_MM = 44.45;
export const EIA_EAR_MARGIN_MM = 20.3;

const USABLE_X_MIN = 0.05;
const USABLE_X_MAX = 0.95;
const USABLE_X_SPAN = USABLE_X_MAX - USABLE_X_MIN; // 0.90
const DEFAULT_ZONE_GAP = 0.028;

export interface ParametricLayoutOptions {
  /** Preserve valid existing xPct/yPct coordinates instead of recalculating. Default: false. */
  preserveExisting?: boolean;
  /** Optional device category hint to refine zone arrangement. */
  category?: DeviceCategory;
  /** Default face when a port omits `facing`. Default: 'front'. */
  defaultFacing?: 'front' | 'rear';
}

export interface ParametricPort extends PortDefinition {
  facing: 'front' | 'rear';
  xPct: number;
  yPct: number;
  widthPct: number;
  heightPct: number;
  xMm: number;
  yMm: number;
  widthMm: number;
  heightMm: number;
  row: number;
}

interface IndexedPort {
  originalIndex: number;
  port: PortDefinition;
  facing: 'front' | 'rear';
}

type ZoneAlignment = 'left' | 'center' | 'right';

interface PortZone {
  id: string;
  alignment: ZoneAlignment;
  ports: IndexedPort[];
  rows: number;
  cols: number;
  /** Column-major (top-to-bottom within each column, like switches) vs row-major (left-to-right per row, like patch panels). */
  columnMajor: boolean;
  /** Number of columns per visual block group (0 = no extra inter-group gap). */
  groupCols: number;
  /** Nominal center-to-center pitch in mm for this connector family. */
  nominalPitchMm: number;
  /** Nominal physical connector body width in mm. */
  connectorWidthMm: number;
  /** Nominal physical connector body height in mm. */
  connectorHeightMm: number;
  /** Group size in ports for metadata `port.group` assignment. */
  portsPerGroup: number;
}

const POWER_OUTLET_TYPES = new Set<PortType>(['c13', 'c19']);
const POWER_INLET_TYPES = new Set<PortType>(['c14', 'c20']);
const FIBER_PATCH_TYPES = new Set<PortType>(['lc', 'sc', 'mpo']);
const LOW_OPTICAL_TYPES = new Set<PortType>(['sfp', 'sfp+', 'sfp28']);
const HIGH_OPTICAL_TYPES = new Set<PortType>(['qsfp+', 'qsfp28']);
const UPLINK_OPTICAL_TYPES = new Set<PortType>(['sfp', 'sfp+', 'sfp28', 'qsfp+', 'qsfp28', 'dac']);

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0.5;
  if (value < 0) return 0;
  if (value > 1) return 1;
  return value;
}

function round4(value: number): number {
  return Number(clamp01(value).toFixed(4));
}

function round2(value: number): number {
  return Number(value.toFixed(2));
}

function getConnectorDimensionsMm(type: PortType): { pitchMm: number; widthMm: number; heightMm: number } {
  switch (type) {
    case 'rj45':
      return { pitchMm: 15.0, widthMm: 12.2, heightMm: 11.5 };
    case 'sfp':
    case 'sfp+':
    case 'sfp28':
    case 'dac':
      return { pitchMm: 16.5, widthMm: 13.8, heightMm: 11.5 };
    case 'qsfp+':
    case 'qsfp28':
      return { pitchMm: 22.0, widthMm: 18.4, heightMm: 12.5 };
    case 'lc':
      return { pitchMm: 15.5, widthMm: 12.8, heightMm: 10.5 };
    case 'sc':
      return { pitchMm: 18.0, widthMm: 15.0, heightMm: 12.0 };
    case 'mpo':
      return { pitchMm: 16.5, widthMm: 13.5, heightMm: 10.5 };
    case 'c13':
    case 'c14':
      return { pitchMm: 30.0, widthMm: 24.0, heightMm: 17.0 };
    case 'c19':
    case 'c20':
      return { pitchMm: 36.0, widthMm: 29.0, heightMm: 21.0 };
    case 'terminal':
      return { pitchMm: 17.0, widthMm: 13.0, heightMm: 11.5 };
  }
}

function computeZoneRows(count: number, maxColsPerRow: number, uHeight: number, preferDualRow: boolean): number {
  if (count <= 1) return 1;
  if (preferDualRow && count >= 7 && count <= maxColsPerRow * 2) {
    return 2;
  }
  if (count <= maxColsPerRow) {
    return 1;
  }
  const minRowsNeeded = Math.ceil(count / maxColsPerRow);
  const maxComfortableRows = Math.max(2, uHeight * 2, minRowsNeeded);
  return Math.min(maxComfortableRows, minRowsNeeded);
}

function computeRowYs(rows: number): number[] {
  if (rows <= 1) return [0.5];
  if (rows === 2) return [0.28, 0.72];
  const yMin = 0.14;
  const yMax = 0.86;
  const step = (yMax - yMin) / (rows - 1);
  return Array.from({ length: rows }, (_, r) => round4(yMin + r * step));
}

function buildZone(
  id: string,
  alignment: ZoneAlignment,
  ports: IndexedPort[],
  options: {
    uHeight: number;
    maxColsPerRow: number;
    preferDualRow: boolean;
    columnMajor: boolean;
    groupCols?: number;
    portsPerGroup?: number;
    forceRows?: number;
  }
): PortZone {
  const sampleType = ports[0]?.port.type ?? 'rj45';
  const dims = getConnectorDimensionsMm(sampleType);
  const rows =
    options.forceRows !== undefined
      ? Math.max(1, options.forceRows)
      : computeZoneRows(ports.length, options.maxColsPerRow, options.uHeight, options.preferDualRow);
  const cols = Math.max(1, Math.ceil(ports.length / rows));
  const groupCols = options.groupCols ?? 0;

  return {
    id,
    alignment,
    ports,
    rows,
    cols,
    columnMajor: options.columnMajor,
    groupCols: groupCols > 0 && cols > groupCols ? groupCols : 0,
    nominalPitchMm: dims.pitchMm,
    connectorWidthMm: dims.widthMm,
    connectorHeightMm: dims.heightMm,
    portsPerGroup: options.portsPerGroup ?? 0
  };
}

/**
 * Classifies ports on a single faceplate ('front' or 'rear') into non-overlapping horizontal zones.
 */
function partitionFaceZones(
  facePorts: IndexedPort[],
  uHeight: number,
  face: 'front' | 'rear',
  category?: DeviceCategory
): PortZone[] {
  if (facePorts.length === 0) return [];

  const isPatchPanel = category === 'patch-panel' || category === 'patch' || category === 'fiber';
  const isPdu = category === 'pdu';

  // Separate port families while preserving original order within each family
  const terminals: IndexedPort[] = [];
  const powerOutletsC13: IndexedPort[] = [];
  const powerOutletsC19: IndexedPort[] = [];
  const powerInlets: IndexedPort[] = [];
  const rj45Ports: IndexedPort[] = [];
  const fiberPatchPorts: IndexedPort[] = [];
  const lowOpticalPorts: IndexedPort[] = [];
  const highOpticalPorts: IndexedPort[] = [];
  const dacPorts: IndexedPort[] = [];

  for (const entry of facePorts) {
    const t = entry.port.type;
    if (t === 'terminal') terminals.push(entry);
    else if (t === 'c13') powerOutletsC13.push(entry);
    else if (t === 'c19') powerOutletsC19.push(entry);
    else if (POWER_INLET_TYPES.has(t)) powerInlets.push(entry);
    else if (t === 'rj45') rj45Ports.push(entry);
    else if (FIBER_PATCH_TYPES.has(t)) fiberPatchPorts.push(entry);
    else if (LOW_OPTICAL_TYPES.has(t)) lowOpticalPorts.push(entry);
    else if (HIGH_OPTICAL_TYPES.has(t)) highOpticalPorts.push(entry);
    else dacPorts.push(entry);
  }

  const zones: PortZone[] = [];

  // 1. Dedicated PDU / Power Outlet layout
  const hasPowerOutlets = powerOutletsC13.length > 0 || powerOutletsC19.length > 0;
  if (isPdu || (hasPowerOutlets && rj45Ports.length <= 2 && lowOpticalPorts.length === 0 && highOpticalPorts.length === 0)) {
    const leftAdmin = [...terminals, ...rj45Ports];
    if (leftAdmin.length > 0) {
      zones.push(
        buildZone('pdu-admin', 'left', leftAdmin, {
          uHeight,
          maxColsPerRow: 4,
          preferDualRow: false,
          columnMajor: false
        })
      );
    }
    if (powerOutletsC13.length > 0) {
      zones.push(
        buildZone('pdu-c13', 'center', powerOutletsC13, {
          uHeight,
          maxColsPerRow: 12,
          preferDualRow: powerOutletsC13.length > 12,
          columnMajor: true,
          groupCols: 4,
          portsPerGroup: 6
        })
      );
    }
    if (powerOutletsC19.length > 0) {
      zones.push(
        buildZone('pdu-c19', powerInlets.length > 0 ? 'center' : 'right', powerOutletsC19, {
          uHeight,
          maxColsPerRow: 8,
          preferDualRow: powerOutletsC19.length > 6,
          columnMajor: true
        })
      );
    }
    const remaining = [...fiberPatchPorts, ...lowOpticalPorts, ...highOpticalPorts, ...dacPorts];
    if (remaining.length > 0) {
      zones.push(
        buildZone('pdu-misc', 'center', remaining, {
          uHeight,
          maxColsPerRow: 12,
          preferDualRow: false,
          columnMajor: false
        })
      );
    }
    if (powerInlets.length > 0) {
      zones.push(
        buildZone('pdu-inlet', 'right', powerInlets, {
          uHeight,
          maxColsPerRow: 4,
          preferDualRow: false,
          columnMajor: false
        })
      );
    }
    return zones;
  }

  // 2. Fiber / Copper Patch Panel layout
  const totalNetwork =
    rj45Ports.length + fiberPatchPorts.length + lowOpticalPorts.length + highOpticalPorts.length + dacPorts.length;
  const predominantlyFiberPatch = fiberPatchPorts.length > 0 && fiberPatchPorts.length >= totalNetwork * 0.5;
  if (isPatchPanel || (predominantlyFiberPatch && lowOpticalPorts.length === 0 && highOpticalPorts.length === 0)) {
    if (terminals.length > 0) {
      zones.push(
        buildZone('patch-term', 'left', terminals, {
          uHeight,
          maxColsPerRow: 4,
          preferDualRow: false,
          columnMajor: false
        })
      );
    }
    const patchEntries = [...rj45Ports, ...fiberPatchPorts, ...lowOpticalPorts, ...highOpticalPorts, ...dacPorts];
    if (patchEntries.length > 0) {
      // Standard 24-port patch panel: 1 row of 24; 48-port: 2 rows of 24; >48: multi-row
      const rows = computeZoneRows(patchEntries.length, 24, uHeight, false);
      zones.push(
        buildZone('patch-main', 'center', patchEntries, {
          uHeight,
          maxColsPerRow: 24,
          preferDualRow: false,
          columnMajor: false,
          forceRows: rows,
          groupCols: 6,
          portsPerGroup: 6
        })
      );
    }
    if (powerInlets.length > 0) {
      zones.push(
        buildZone('patch-power', 'right', powerInlets, {
          uHeight,
          maxColsPerRow: 4,
          preferDualRow: false,
          columnMajor: false
        })
      );
    }
    return zones;
  }

  // 3. Switch / Router / Server / Mixed Chassis layout
  // Left zone: console / terminal ports (when accompanied by data or power ports)
  const nonTerminalCount = facePorts.length - terminals.length;
  if (terminals.length > 0 && nonTerminalCount > 0) {
    zones.push(
      buildZone('console', 'left', terminals, {
        uHeight,
        maxColsPerRow: 4,
        preferDualRow: terminals.length >= 4,
        columnMajor: true
      })
    );
  } else if (terminals.length > 0 && nonTerminalCount === 0) {
    zones.push(
      buildZone('console-only', 'center', terminals, {
        uHeight,
        maxColsPerRow: 12,
        preferDualRow: terminals.length > 12,
        columnMajor: false
      })
    );
    return zones;
  }

  // Determine primary access block vs right-aligned uplink bay
  let primaryPorts: IndexedPort[] = [];
  let uplinkPorts: IndexedPort[] = [];

  if (rj45Ports.length > 0) {
    primaryPorts = [...rj45Ports, ...fiberPatchPorts];
    uplinkPorts = [...lowOpticalPorts, ...highOpticalPorts, ...dacPorts];
  } else if (lowOpticalPorts.length > 0) {
    // All-fiber switch (e.g., Nexus 93180YC: 48x SFP28 + 6x QSFP28)
    primaryPorts = [...lowOpticalPorts, ...fiberPatchPorts];
    uplinkPorts = [...highOpticalPorts, ...dacPorts];
  } else if (highOpticalPorts.length > 0) {
    // Pure spine switch (e.g., 32x QSFP28)
    primaryPorts = [...highOpticalPorts, ...fiberPatchPorts];
    uplinkPorts = [...dacPorts];
  } else {
    primaryPorts = [...fiberPatchPorts, ...dacPorts];
  }

  // Server rear / general rear face with few ports: keep NICs & uplinks left-of-PSUs
  const isRearWithPower = face === 'rear' && (powerInlets.length > 0 || hasPowerOutlets);

  if (primaryPorts.length > 0) {
    const preferDual = primaryPorts.length >= 7;
    const maxCols = primaryPorts.length > 48 ? 24 : 24;
    const groupCols = primaryPorts.length >= 24 ? 6 : primaryPorts.length >= 12 ? 4 : 0;
    zones.push(
      buildZone('primary', isRearWithPower ? 'left' : 'center', primaryPorts, {
        uHeight,
        maxColsPerRow: maxCols,
        preferDualRow: preferDual,
        columnMajor: preferDual,
        groupCols,
        portsPerGroup: primaryPorts.length >= 24 ? 8 : 4
      })
    );
  }

  if (uplinkPorts.length > 0) {
    const preferDualUplinks = uplinkPorts.length >= 4;
    zones.push(
      buildZone('uplinks', isRearWithPower ? 'center' : 'right', uplinkPorts, {
        uHeight,
        maxColsPerRow: 8,
        preferDualRow: preferDualUplinks,
        columnMajor: preferDualUplinks
      })
    );
  }

  const allPower = [...powerOutletsC13, ...powerOutletsC19, ...powerInlets];
  if (allPower.length > 0) {
    zones.push(
      buildZone('power', 'right', allPower, {
        uHeight,
        maxColsPerRow: 8,
        preferDualRow: allPower.length > 6,
        columnMajor: true
      })
    );
  }

  return zones;
}

/**
 * Computes logical column unit width (including subtle inter-group visual gaps).
 */
function zoneLogicalUnits(zone: PortZone): number {
  if (zone.groupCols <= 0 || zone.cols <= zone.groupCols) {
    return zone.cols;
  }
  const numGroups = Math.ceil(zone.cols / zone.groupCols);
  const gapUnit = 0.35;
  return zone.cols + (numGroups - 1) * gapUnit;
}

/**
 * Lays out all ports belonging to a single face and returns ParametricPort items.
 */
function layoutSingleFace(
  facePorts: IndexedPort[],
  uHeight: number,
  face: 'front' | 'rear',
  category?: DeviceCategory
): Map<number, ParametricPort> {
  const result = new Map<number, ParametricPort>();
  if (facePorts.length === 0) return result;

  const safeU = Math.max(1, Math.round(uHeight || 1));
  const faceHeightMm = safeU * EIA_RACK_UNIT_HEIGHT_MM;
  const zones = partitionFaceZones(facePorts, safeU, face, category);
  if (zones.length === 0) return result;

  const gapCount = Math.max(0, zones.length - 1);
  const zoneGap = gapCount > 0 ? Math.min(DEFAULT_ZONE_GAP, 0.12 / gapCount) : 0;
  const totalGaps = gapCount * zoneGap;

  // Calculate natural width of each zone based on physical connector pitch
  const naturalWidths = zones.map(zone => {
    const units = zoneLogicalUnits(zone);
    return (units * zone.nominalPitchMm) / EIA_FACEPLATE_WIDTH_MM;
  });
  const totalNatural = naturalWidths.reduce((acc, w) => acc + w, 0);

  // Allocate [start, end] xPct spans guaranteed strictly disjoint inside [USABLE_X_MIN, USABLE_X_MAX]
  const zoneSpans: { start: number; end: number }[] = new Array(zones.length);

  if (totalNatural + totalGaps > USABLE_X_SPAN) {
    // High-density faceplate: scale proportionally to fit exactly inside [USABLE_X_MIN, USABLE_X_MAX]
    const availableForZones = Math.max(0.1, USABLE_X_SPAN - totalGaps);
    let cursor = USABLE_X_MIN;
    for (let i = 0; i < zones.length; i++) {
      const w = (naturalWidths[i]! / totalNatural) * availableForZones;
      zoneSpans[i] = { start: cursor, end: cursor + w };
      cursor += w + zoneGap;
    }
  } else {
    // Comfortable density: respect left / center / right zone alignments while preserving physical pitch
    const leftIndices: number[] = [];
    const centerIndices: number[] = [];
    const rightIndices: number[] = [];

    zones.forEach((z, idx) => {
      if (z.alignment === 'left') leftIndices.push(idx);
      else if (z.alignment === 'right') rightIndices.push(idx);
      else centerIndices.push(idx);
    });

    // Place left zones starting from USABLE_X_MIN
    let leftEdge = USABLE_X_MIN;
    for (const idx of leftIndices) {
      const w = naturalWidths[idx]!;
      zoneSpans[idx] = { start: leftEdge, end: leftEdge + w };
      leftEdge += w + zoneGap;
    }

    // Place right zones anchored from USABLE_X_MAX moving left
    let rightEdge = USABLE_X_MAX;
    for (let k = rightIndices.length - 1; k >= 0; k--) {
      const idx = rightIndices[k]!;
      const w = naturalWidths[idx]!;
      zoneSpans[idx] = { start: rightEdge - w, end: rightEdge };
      rightEdge -= w + zoneGap;
    }

    // Place center zones centered inside [leftEdge, rightEdge]
    if (centerIndices.length > 0) {
      const centerGaps = (centerIndices.length - 1) * zoneGap;
      const centerNaturalTotal = centerIndices.reduce((acc, idx) => acc + naturalWidths[idx]!, 0) + centerGaps;
      const freeSpan = Math.max(0, rightEdge - leftEdge);
      let cursor = leftEdge + Math.max(0, (freeSpan - centerNaturalTotal) / 2);
      for (const idx of centerIndices) {
        const w = naturalWidths[idx]!;
        zoneSpans[idx] = { start: cursor, end: cursor + w };
        cursor += w + zoneGap;
      }
    }
  }

  // Assign coordinates to every port inside each zone
  for (let zIdx = 0; zIdx < zones.length; zIdx++) {
    const zone = zones[zIdx]!;
    const span = zoneSpans[zIdx]!;
    const zoneWidthPct = Math.max(0.0001, span.end - span.start);
    const logicalUnits = zoneLogicalUnits(zone);
    const cellWidthPct = zoneWidthPct / logicalUnits;
    const rowYs = computeRowYs(zone.rows);
    const rowStridePct = zone.rows > 1 ? (rowYs[1]! - rowYs[0]!) : 1.0;

    // Bounding-box size clamped safely below cell pitch so boxes NEVER touch or overlap
    const nominalWidthPct = zone.connectorWidthMm / EIA_FACEPLATE_WIDTH_MM;
    const nominalHeightPct = zone.connectorHeightMm / faceHeightMm;
    const widthPct = round4(Math.min(nominalWidthPct, cellWidthPct * 0.82));
    const heightPct = round4(Math.min(nominalHeightPct, rowStridePct * 0.72, 0.42));

    for (let i = 0; i < zone.ports.length; i++) {
      const entry = zone.ports[i]!;
      const col = zone.columnMajor ? Math.floor(i / zone.rows) : i % zone.cols;
      const row = zone.columnMajor ? i % zone.rows : Math.floor(i / zone.cols);

      const completedGroups = zone.groupCols > 0 ? Math.floor(col / zone.groupCols) : 0;
      const groupOffsetUnits = completedGroups * 0.35;
      const xPct = round4(span.start + (col + 0.5 + groupOffsetUnits) * cellWidthPct);
      const yPct = round4(rowYs[row] ?? 0.5);

      const group =
        entry.port.group !== undefined
          ? entry.port.group
          : zone.portsPerGroup > 0
            ? Math.floor(i / zone.portsPerGroup) + 1
            : undefined;

      const parametric: ParametricPort = {
        ...entry.port,
        facing: face,
        row,
        ...(group !== undefined ? { group } : {}),
        xPct,
        yPct,
        widthPct,
        heightPct,
        xMm: round2(xPct * EIA_FACEPLATE_WIDTH_MM),
        yMm: round2(yPct * faceHeightMm),
        widthMm: round2(widthPct * EIA_FACEPLATE_WIDTH_MM),
        heightMm: round2(heightPct * faceHeightMm)
      };

      result.set(entry.originalIndex, parametric);
    }
  }

  return result;
}

function hasValidCoords(port: PortDefinition): boolean {
  return (
    typeof port.xPct === 'number' &&
    Number.isFinite(port.xPct) &&
    port.xPct >= 0 &&
    port.xPct <= 1 &&
    typeof port.yPct === 'number' &&
    Number.isFinite(port.yPct) &&
    port.yPct >= 0 &&
    port.yPct <= 1
  );
}

/**
 * Computes full parametric port geometry (normalized xPct/yPct/widthPct/heightPct
 * and physical xMm/yMm/widthMm/heightMm) for an array of ports.
 * Pure, deterministic, zero DOM usage.
 */
export function computeParametricPortGeometry(
  ports: readonly PortDefinition[],
  uHeight = 1,
  options: ParametricLayoutOptions = {}
): ParametricPort[] {
  if (!Array.isArray(ports) || ports.length === 0) return [];

  const safeU = Math.max(1, Math.round(uHeight || 1));
  const faceHeightMm = safeU * EIA_RACK_UNIT_HEIGHT_MM;
  const defaultFacing = options.defaultFacing ?? 'front';

  // If preserveExisting is enabled and every port already carries valid normalized coordinates,
  // enrich them with physical mm dimensions without shifting calibrated coordinates.
  if (options.preserveExisting && ports.every(hasValidCoords)) {
    return ports.map(port => {
      const facing = port.facing ?? defaultFacing;
      const dims = getConnectorDimensionsMm(port.type);
      const xPct = round4(port.xPct!);
      const yPct = round4(port.yPct!);
      const widthPct = round4(Math.min(dims.widthMm / EIA_FACEPLATE_WIDTH_MM, 0.08));
      const heightPct = round4(Math.min(dims.heightMm / faceHeightMm, 0.42));
      return {
        ...port,
        facing,
        row: port.row ?? (yPct < 0.45 ? 0 : yPct > 0.55 ? 1 : 0),
        xPct,
        yPct,
        widthPct,
        heightPct,
        xMm: round2(xPct * EIA_FACEPLATE_WIDTH_MM),
        yMm: round2(yPct * faceHeightMm),
        widthMm: round2(widthPct * EIA_FACEPLATE_WIDTH_MM),
        heightMm: round2(heightPct * faceHeightMm)
      };
    });
  }

  const frontEntries: IndexedPort[] = [];
  const rearEntries: IndexedPort[] = [];

  for (let i = 0; i < ports.length; i++) {
    const port = ports[i]!;
    const facing = port.facing ?? defaultFacing;
    const entry: IndexedPort = { originalIndex: i, port, facing };
    if (facing === 'rear') {
      rearEntries.push(entry);
    } else {
      frontEntries.push(entry);
    }
  }

  const frontMap = layoutSingleFace(frontEntries, safeU, 'front', options.category);
  const rearMap = layoutSingleFace(rearEntries, safeU, 'rear', options.category);

  return ports.map((_, idx) => (frontMap.get(idx) ?? rearMap.get(idx))!);
}

/**
 * Deterministic parametric port coordinate generator.
 * Returns a new array of PortDefinition objects with normalized `xPct` and `yPct` in [0, 1]
 * computed for front and rear faces without any DOM measurement.
 */
export function assignParametricPortCoords(
  ports: readonly PortDefinition[],
  uHeight = 1,
  options: ParametricLayoutOptions = {}
): PortDefinition[] {
  const computed = computeParametricPortGeometry(ports, uHeight, options);
  return computed.map(
    ({ widthPct: _wPct, heightPct: _hPct, xMm: _xMm, yMm: _yMm, widthMm: _wMm, heightMm: _hMm, ...portDef }) =>
      portDef
  );
}

/**
 * Helper checking whether a port type represents an optical/DAC uplink connector.
 */
export function isOpticalUplinkPortType(type: PortType): boolean {
  return UPLINK_OPTICAL_TYPES.has(type);
}

/**
 * Helper checking whether a port type represents a power connector (inlet or outlet).
 */
export function isPowerPortType(type: PortType): boolean {
  return POWER_OUTLET_TYPES.has(type) || POWER_INLET_TYPES.has(type);
}
