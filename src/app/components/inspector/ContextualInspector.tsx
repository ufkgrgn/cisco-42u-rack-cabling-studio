import React, { useCallback, useMemo, useState } from 'react';
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  Cable,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Cpu,
  Info,
  Route,
  Scissors,
  Trash2,
  Zap,
} from 'lucide-react';
import {
  calculateRackPowerBudget,
  runEngineeringChecks,
  traceCircuitFromCable,
  traceCircuitFromPort,
  type CircuitTraceResult,
  type EngineeringIssue,
  type EngineeringIssueSeverity,
  type PowerLoadStatus,
} from '../../../core/domain';
import { catalogRegistry, getCatalogItem } from '../../../core/catalog/catalogRegistry';
import { RemoveCableCommand } from '../../../core/history/commands/RemoveCableCommand';
import { RemoveDeviceCommand } from '../../../core/history/commands/RemoveDeviceCommand';
import { useHistoryStore } from '../../../core/state/historyStore';
import { getProjectIndexes, useProjectStore, type ProjectLookupIndexes } from '../../../core/state/projectStore';
import { useSelectionStore } from '../../../core/state/selectionStore';
import type {
  CableEndpoint,
  CableRoutingStyle,
  CableRun,
  DeviceCatalogItem,
  DeviceInstance,
  PortDefinition,
} from '../../../core/types';
import { engineBridge } from '../../../engine/bridge/EngineBridge';
import { computeDeviceWorldRect, computeRackWorldRect } from '../../../engine/spatial/worldGeometry';

export interface ContextualInspectorProps {
  className?: string;
}

interface PortEntry {
  port: PortDefinition;
  face: 'front' | 'rear';
  attachedCables: readonly CableRun[];
}

const CABLE_COLOR_PRESETS: readonly { label: string; hex: string }[] = [
  { label: 'Blue', hex: '#2563eb' },
  { label: 'Cyan', hex: '#00d2ff' },
  { label: 'Green', hex: '#10b981' },
  { label: 'Yellow', hex: '#facc15' },
  { label: 'Orange', hex: '#f97316' },
  { label: 'Red', hex: '#ef4444' },
  { label: 'Purple', hex: '#7c3aed' },
  { label: 'Slate', hex: '#1f2937' },
];

const POWER_STATUS_BADGE: Record<PowerLoadStatus, { label: string; className: string }> = {
  ok: {
    label: 'OK',
    className: 'bg-emerald-500/15 text-emerald-400 border-emerald-500/40',
  },
  warn: {
    label: 'WARN',
    className: 'bg-amber-500/15 text-amber-400 border-amber-500/40',
  },
  critical: {
    label: 'CRITICAL',
    className: 'bg-rose-500/15 text-rose-400 border-rose-500/40',
  },
};

const TRACE_STATUS_BADGE: Record<CircuitTraceResult['status'], string> = {
  complete: 'bg-emerald-500/15 text-emerald-400 border-emerald-500/40',
  open: 'bg-amber-500/15 text-amber-400 border-amber-500/40',
  cycle: 'bg-rose-500/15 text-rose-400 border-rose-500/40',
  broken: 'bg-rose-500/15 text-rose-400 border-rose-500/40',
  'not-found': 'bg-slate-500/15 text-slate-400 border-slate-500/40',
};

const SEVERITY_ORDER: Record<EngineeringIssueSeverity, number> = {
  error: 0,
  warning: 1,
  info: 2,
};

function resolveDeviceDisplayName(
  deviceId: string,
  device?: DeviceInstance,
  catalogItem?: DeviceCatalogItem
): string {
  return device?.customLabel || catalogItem?.name || deviceId;
}

interface CircuitTracePanelProps {
  title: string;
  trace: CircuitTraceResult;
  indexes: ProjectLookupIndexes;
  resolveCatalog: (catalogId: string) => DeviceCatalogItem | undefined;
  onClose?: () => void;
}

const CircuitTracePanel: React.FC<CircuitTracePanelProps> = ({
  title,
  trace,
  indexes,
  resolveCatalog,
  onClose,
}) => {

  const formatEndpoint = (ep: CableEndpoint): string => {
    const dev = indexes.deviceById.get(ep.deviceInstanceId);
    const cat = dev ? resolveCatalog(dev.catalogId) : undefined;
    const label = resolveDeviceDisplayName(ep.deviceInstanceId, dev, cat);
    return `${label} (${ep.face}:${ep.portId})`;
  };

  return (
    <div
      data-testid="circuit-trace-result"
      className="rounded-md border border-[#2a3952] bg-[#0b111d] p-2.5 space-y-2 text-[11px]"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <Route className="w-3.5 h-3.5 text-[#38bdf8] shrink-0" />
          <span className="font-semibold text-gray-100 truncate">{title}</span>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <span
            className={`px-1.5 py-0.5 rounded border text-[10px] font-mono uppercase ${TRACE_STATUS_BADGE[trace.status]}`}
          >
            {trace.status}
          </span>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="text-[10px] text-gray-400 hover:text-white px-1 cursor-pointer"
              aria-label="Close trace"
            >
              ×
            </button>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 text-[10px] text-gray-400 font-mono">
        <span>Hops: {trace.hops.length}</span>
        <span>Length: {trace.totalLengthMeters}m</span>
        {trace.isInterRack && (
          <span className="px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-300 border border-sky-500/30">
            Inter-Rack
          </span>
        )}
      </div>

      {trace.hops.length > 0 && (
        <ol className="space-y-1">
          {trace.hops.map((hop, idx) => {
            if (hop.type === 'cable') {
              return (
                <li
                  key={`hop-cable-${hop.cableId}-${idx}`}
                  data-testid="circuit-trace-hop"
                  className="rounded bg-[#141d2e] border border-[#233046] px-2 py-1.5 space-y-0.5"
                >
                  <div className="flex items-center justify-between text-[10px]">
                    <span className="font-mono font-semibold text-sky-300">
                      #{idx + 1} Cable {hop.cableId}
                    </span>
                    <span className="text-gray-400 font-mono">{hop.lengthMeters}m</span>
                  </div>
                  <div className="flex items-center gap-1 text-gray-200 flex-wrap">
                    <span className="truncate">{formatEndpoint(hop.from)}</span>
                    <ArrowRight className="w-3 h-3 text-gray-500 shrink-0" />
                    <span className="truncate">{formatEndpoint(hop.to)}</span>
                  </div>
                </li>
              );
            }

            const dev = indexes.deviceById.get(hop.deviceInstanceId);
            const cat = resolveCatalog(hop.catalogId);
            const devLabel = resolveDeviceDisplayName(hop.deviceInstanceId, dev, cat);

            return (
              <li
                key={`hop-pt-${hop.deviceInstanceId}-${hop.fromPortId}-${idx}`}
                data-testid="circuit-trace-hop"
                className="rounded bg-[#111927] border border-dashed border-[#2b3b55] px-2 py-1.5 space-y-0.5"
              >
                <div className="flex items-center justify-between text-[10px]">
                  <span className="font-mono text-amber-300">
                    #{idx + 1} Pass-Through ({devLabel})
                  </span>
                </div>
                <div className="flex items-center gap-1 text-gray-300 font-mono text-[10px]">
                  <span>
                    {hop.fromFace}:{hop.fromPortId}
                  </span>
                  <ArrowRight className="w-3 h-3 text-gray-500 shrink-0" />
                  <span>
                    {hop.toFace}:{hop.toPortId}
                  </span>
                </div>
              </li>
            );
          })}
        </ol>
      )}

      {trace.terminals.length > 0 && (
        <div className="text-[10px] text-gray-400 space-y-0.5 pt-1 border-t border-[#1e293b]">
          <div className="font-semibold text-gray-300">Terminals</div>
          {trace.terminals.map((term, idx) => (
            <div key={`${term.deviceInstanceId}-${term.endpoint.portId}-${idx}`} className="truncate">
              {term.deviceLabel || term.deviceInstanceId} · {term.endpoint.face}:{term.endpoint.portId}{' '}
              <span className="text-gray-500">({term.isActiveDevice ? 'Active' : 'Passive'})</span>
            </div>
          ))}
        </div>
      )}

      {trace.stops.length > 0 && (
        <div className="space-y-1 pt-1 border-t border-[#1e293b]">
          {trace.stops.map((stop, idx) => (
            <div
              key={`${stop.code}-${idx}`}
              className="text-[10px] text-amber-300/90 bg-amber-500/10 border border-amber-500/25 rounded px-2 py-1"
            >
              <span className="font-mono font-semibold">{stop.code}:</span> {stop.message}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

export const ContextualInspector: React.FC<ContextualInspectorProps> = ({ className = '' }) => {
  const project = useProjectStore((s) => s.project);
  const mutateProject = useProjectStore((s) => s.mutate);
  const setActiveRackInProject = useProjectStore((s) => s.setActiveRack);

  const selectedType = useSelectionStore((s) => s.selectedType);
  const selectedId = useSelectionStore((s) => s.selectedId);
  const selectionActiveRackId = useSelectionStore((s) => s.activeRackId);
  const selectEntity = useSelectionStore((s) => s.select);
  const setActiveRackInSelection = useSelectionStore((s) => s.setActiveRack);

  const executeCommand = useHistoryStore((s) => s.executeCommand);

  const [tracedEndpoint, setTracedEndpoint] = useState<{
    deviceId: string;
    endpoint: CableEndpoint;
  } | null>(null);
  const [isEngineeringOpen, setIsEngineeringOpen] = useState<boolean>(true);
  const [severityFilter, setSeverityFilter] = useState<'all' | EngineeringIssueSeverity>('all');

  const indexes = useMemo(() => getProjectIndexes(project), [project]);

  const resolveCatalog = useCallback(
    (catalogId: string): DeviceCatalogItem | undefined => {
      return (
        getCatalogItem(catalogId) ??
        catalogRegistry.get(catalogId) ??
        project.customCatalog[catalogId]
      );
    },
    [project.customCatalog]
  );

  const activeRack = useMemo(() => {
    return (
      indexes.rackById.get(project.activeRackId) ??
      indexes.rackById.get(selectionActiveRackId) ??
      project.racks[0]
    );
  }, [indexes.rackById, project.activeRackId, project.racks, selectionActiveRackId]);

  const selectedDevice = useMemo(() => {
    if (selectedType !== 'device' || !selectedId) return undefined;
    return indexes.deviceById.get(selectedId);
  }, [indexes.deviceById, selectedId, selectedType]);

  const selectedDeviceRack = useMemo(() => {
    if (!selectedDevice) return undefined;
    const rackId = indexes.deviceRackIdById.get(selectedDevice.instanceId) ?? selectedDevice.rackId;
    return indexes.rackById.get(rackId);
  }, [indexes.deviceRackIdById, indexes.rackById, selectedDevice]);

  const selectedDeviceCatalog = useMemo(() => {
    if (!selectedDevice) return undefined;
    return resolveCatalog(selectedDevice.catalogId);
  }, [resolveCatalog, selectedDevice]);

  const selectedDevicePorts = useMemo<PortEntry[]>(() => {
    if (!selectedDevice) return [];
    const attachedCables = indexes.cablesByDeviceId.get(selectedDevice.instanceId) ?? [];
    const cablesByPortKey = new Map<string, CableRun[]>();

    for (const cable of attachedCables) {
      if (cable.from.deviceInstanceId === selectedDevice.instanceId) {
        const key = `${cable.from.face}:${cable.from.portId}`;
        const list = cablesByPortKey.get(key) ?? [];
        list.push(cable);
        cablesByPortKey.set(key, list);
      }
      if (cable.to.deviceInstanceId === selectedDevice.instanceId) {
        const key = `${cable.to.face}:${cable.to.portId}`;
        const list = cablesByPortKey.get(key) ?? [];
        list.push(cable);
        cablesByPortKey.set(key, list);
      }
    }

    const entries: PortEntry[] = [];
    const seenKeys = new Set<string>();

    const appendPorts = (ports: readonly PortDefinition[], defaultFace: 'front' | 'rear') => {
      for (const port of ports) {
        const face = port.facing ?? defaultFace;
        const key = `${face}:${port.id}`;
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);
        entries.push({
          port,
          face,
          attachedCables: cablesByPortKey.get(key) ?? [],
        });
      }
    };

    if (selectedDeviceCatalog) {
      appendPorts(selectedDeviceCatalog.ports ?? [], 'front');
      appendPorts(selectedDeviceCatalog.rearPorts ?? [], 'rear');
    }

    // Ensure ports referenced by attached cables appear even if catalog item is unknown
    for (const [key, list] of cablesByPortKey.entries()) {
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      const colonIdx = key.indexOf(':');
      const face = (key.slice(0, colonIdx) === 'rear' ? 'rear' : 'front') as 'front' | 'rear';
      const portId = key.slice(colonIdx + 1);
      entries.push({
        port: {
          id: portId,
          name: portId,
          type: 'rj45',
          facing: face,
        },
        face,
        attachedCables: list,
      });
    }

    return entries;
  }, [indexes.cablesByDeviceId, selectedDevice, selectedDeviceCatalog]);

  const activePortTrace = useMemo(() => {
    if (!selectedDevice || !tracedEndpoint || tracedEndpoint.deviceId !== selectedDevice.instanceId) {
      return null;
    }
    return {
      endpoint: tracedEndpoint.endpoint,
      result: traceCircuitFromPort(project, tracedEndpoint.endpoint, resolveCatalog),
    };
  }, [project, resolveCatalog, selectedDevice, tracedEndpoint]);

  const selectedCable = useMemo(() => {
    if (selectedType !== 'cable' || !selectedId) return undefined;
    return indexes.cableById.get(selectedId);
  }, [indexes.cableById, selectedId, selectedType]);

  const selectedCableTrace = useMemo(() => {
    if (!selectedCable) return null;
    return traceCircuitFromCable(project, selectedCable.id, resolveCatalog);
  }, [project, resolveCatalog, selectedCable]);

  const rackPowerBudget = useMemo(() => {
    if (!activeRack) return null;
    return calculateRackPowerBudget(activeRack, resolveCatalog, { cables: project.cables });
  }, [activeRack, project.cables, resolveCatalog]);

  const engineeringChecks = useMemo(() => {
    return runEngineeringChecks(project, resolveCatalog);
  }, [project, resolveCatalog]);

  const filteredIssues = useMemo(() => {
    const base =
      severityFilter === 'all'
        ? [...engineeringChecks.issues]
        : engineeringChecks.issues.filter((issue) => issue.severity === severityFilter);
    return base.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);
  }, [engineeringChecks.issues, severityFilter]);

  const updateDeviceMetadata = useCallback(
    (
      instanceId: string,
      updates: Partial<Pick<DeviceInstance, 'customLabel' | 'assetTag' | 'serialNumber' | 'notes'>>
    ) => {
      mutateProject((draft) => {
        for (const rack of draft.racks) {
          const target = rack.devices.find((d) => d.instanceId === instanceId);
          if (target) {
            if ('customLabel' in updates) {
              target.customLabel = updates.customLabel;
            }
            if ('assetTag' in updates) {
              target.assetTag = updates.assetTag;
            }
            if ('serialNumber' in updates) {
              target.serialNumber = updates.serialNumber;
            }
            if ('notes' in updates) {
              target.notes = updates.notes;
            }
            break;
          }
        }
      });
    },
    [mutateProject]
  );

  const updateCableProperties = useCallback(
    (cableId: string, updates: { color?: string; routingStyle?: CableRoutingStyle }) => {
      mutateProject((draft) => {
        const target = draft.cables.find((c) => c.id === cableId);
        if (!target) return;
        if (updates.color !== undefined) {
          target.color = updates.color;
        }
        if (updates.routingStyle !== undefined) {
          target.routingStyle = updates.routingStyle;
        }
      });
    },
    [mutateProject]
  );

  const panToDevice = useCallback(
    (rackId: string, deviceId: string) => {
      const rack = indexes.rackById.get(rackId);
      const rackIndex = indexes.rackIndexById.get(rackId);
      const device = indexes.deviceById.get(deviceId);
      if (!rack || rackIndex === undefined || !device) return;
      const rackRect = computeRackWorldRect(rack, rackIndex);
      const devRect = computeDeviceWorldRect(rackRect, device);
      engineBridge.emit('camera:pan-to', {
        worldX: devRect.x + devRect.width / 2,
        worldY: devRect.y + devRect.height / 2,
        durationMs: 250,
      });
    },
    [indexes.deviceById, indexes.rackById, indexes.rackIndexById]
  );

  const panToRack = useCallback(
    (rackId: string) => {
      const rack = indexes.rackById.get(rackId);
      const rackIndex = indexes.rackIndexById.get(rackId);
      if (!rack || rackIndex === undefined) return;
      const rackRect = computeRackWorldRect(rack, rackIndex);
      engineBridge.emit('camera:pan-to', {
        worldX: rackRect.x + rackRect.width / 2,
        worldY: rackRect.y + rackRect.height / 2,
        durationMs: 250,
      });
    },
    [indexes.rackById, indexes.rackIndexById]
  );

  const handleIssueClick = useCallback(
    (issue: EngineeringIssue) => {
      const { entityRef } = issue;
      if (entityRef.kind === 'device') {
        const deviceId = entityRef.deviceInstanceId ?? entityRef.id;
        selectEntity('device', deviceId);
        const rackId = entityRef.rackId ?? indexes.deviceRackIdById.get(deviceId);
        if (rackId) {
          setActiveRackInSelection(rackId);
          panToDevice(rackId, deviceId);
        }
        return;
      }

      if (entityRef.kind === 'cable') {
        selectEntity('cable', entityRef.id);
        engineBridge.emit('cable:select', { cableId: entityRef.id });
        const cable = indexes.cableById.get(entityRef.id);
        if (cable) {
          panToDevice(cable.from.rackId, cable.from.deviceInstanceId);
        }
        return;
      }

      if (entityRef.kind === 'rack') {
        selectEntity('rack', entityRef.id);
        setActiveRackInProject(entityRef.id);
        setActiveRackInSelection(entityRef.id);
        panToRack(entityRef.id);
        return;
      }

      if (entityRef.kind === 'port') {
        selectEntity('port', entityRef.id);
        if (entityRef.rackId && entityRef.deviceInstanceId) {
          panToDevice(entityRef.rackId, entityRef.deviceInstanceId);
        }
      }
    },
    [
      indexes.cableById,
      indexes.deviceRackIdById,
      panToDevice,
      panToRack,
      selectEntity,
      setActiveRackInProject,
      setActiveRackInSelection,
    ]
  );

  const renderEndpointSummary = (label: string, ep: CableEndpoint) => {
    const rack = indexes.rackById.get(ep.rackId);
    const dev = indexes.deviceById.get(ep.deviceInstanceId);
    const cat = dev ? resolveCatalog(dev.catalogId) : undefined;
    const devName = resolveDeviceDisplayName(ep.deviceInstanceId, dev, cat);

    return (
      <div className="rounded bg-[#141d2e] border border-[#233046] p-2 space-y-0.5 text-[11px]">
        <div className="text-[10px] uppercase tracking-wider text-gray-400 font-semibold">
          {label}
        </div>
        <div className="font-medium text-gray-100 truncate">{devName}</div>
        <div className="text-[10px] text-gray-400 font-mono">
          {rack?.name ?? ep.rackId} · {ep.face}:{ep.portId}
        </div>
      </div>
    );
  };

  return (
    <div
      data-testid="contextual-inspector"
      className={`flex flex-col h-full overflow-y-auto bg-[var(--bg-surface,#111827)] text-[var(--text-primary,#f3f4f6)] text-xs select-none ${className}`}
    >
      {/* Selected Entity Section */}
      <div className="p-3 space-y-3 border-b border-[var(--border-color,#374151)]">
        {selectedDevice ? (
          <div data-testid="device-inspector" className="space-y-3">
            {/* Device Header */}
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-[#38bdf8] font-semibold">
                  <Cpu className="w-3.5 h-3.5" />
                  <span>Device Inspector</span>
                </div>
                <h3 className="text-sm font-semibold text-white mt-0.5 break-words">
                  {selectedDeviceCatalog?.name ?? selectedDevice.catalogId}
                </h3>
                <div className="text-[11px] text-gray-400 font-mono">
                  {selectedDevice.instanceId}
                  {selectedDeviceRack ? ` · ${selectedDeviceRack.name}` : ''}
                </div>
              </div>
              <button
                type="button"
                onClick={() => executeCommand(new RemoveDeviceCommand(selectedDevice.instanceId))}
                className="px-2 py-1 rounded bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 border border-rose-500/30 flex items-center gap-1 text-[11px] font-medium transition cursor-pointer shrink-0"
                title="Remove device from rack"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Remove</span>
              </button>
            </div>

            {/* Placement & Physical Specs */}
            <div className="grid grid-cols-2 gap-2">
              <div className="rounded bg-[#161f30] border border-[#232f45] p-2">
                <div className="text-[10px] text-gray-400">Position</div>
                <div className="font-mono font-semibold text-white">
                  U{selectedDevice.startU}..U{selectedDevice.startU + selectedDevice.uHeight - 1}
                </div>
              </div>
              <div className="rounded bg-[#161f30] border border-[#232f45] p-2">
                <div className="text-[10px] text-gray-400">Face</div>
                <div className="font-mono font-semibold text-white capitalize">
                  {selectedDevice.face}
                </div>
              </div>
              <div className="rounded bg-[#161f30] border border-[#232f45] p-2">
                <div className="text-[10px] text-gray-400">Power</div>
                <div className="font-mono font-semibold text-white">
                  {selectedDevice.powerWatts ?? selectedDeviceCatalog?.powerWatts ?? 0} W
                </div>
              </div>
              <div className="rounded bg-[#161f30] border border-[#232f45] p-2">
                <div className="text-[10px] text-gray-400">Weight / Depth</div>
                <div className="font-mono font-semibold text-white">
                  {selectedDeviceCatalog?.weightKg !== undefined
                    ? `${selectedDeviceCatalog.weightKg} kg`
                    : '—'}{' '}
                  /{' '}
                  {selectedDeviceCatalog?.depthMm !== undefined
                    ? `${selectedDeviceCatalog.depthMm} mm`
                    : '—'}
                </div>
              </div>
            </div>

            {/* Editable Metadata */}
            <div className="space-y-2 rounded bg-[#161f30] border border-[#232f45] p-2.5">
              <div className="text-[10px] uppercase tracking-wider text-gray-400 font-semibold">
                Metadata
              </div>
              <div className="space-y-1.5">
                <label className="block">
                  <span className="text-[11px] text-gray-300 block mb-0.5">Custom Label</span>
                  <input
                    type="text"
                    aria-label="Custom Label"
                    value={selectedDevice.customLabel ?? ''}
                    placeholder={selectedDeviceCatalog?.name ?? 'Hostname / Label'}
                    onChange={(e) =>
                      updateDeviceMetadata(selectedDevice.instanceId, {
                        customLabel: e.target.value.length > 0 ? e.target.value : undefined,
                      })
                    }
                    className="w-full rounded bg-[#0b111d] border border-[#2e3d57] px-2 py-1 text-xs text-white focus:outline-none focus:border-[#38bdf8]"
                  />
                </label>

                <div className="grid grid-cols-2 gap-2">
                  <label className="block">
                    <span className="text-[11px] text-gray-300 block mb-0.5">Asset Tag</span>
                    <input
                      type="text"
                      aria-label="Asset Tag"
                      value={selectedDevice.assetTag ?? ''}
                      placeholder="AST-001"
                      onChange={(e) =>
                        updateDeviceMetadata(selectedDevice.instanceId, {
                          assetTag: e.target.value.length > 0 ? e.target.value : undefined,
                        })
                      }
                      className="w-full rounded bg-[#0b111d] border border-[#2e3d57] px-2 py-1 text-xs text-white focus:outline-none focus:border-[#38bdf8]"
                    />
                  </label>
                  <label className="block">
                    <span className="text-[11px] text-gray-300 block mb-0.5">Serial Number</span>
                    <input
                      type="text"
                      aria-label="Serial Number"
                      value={selectedDevice.serialNumber ?? ''}
                      placeholder="SN-XXXX"
                      onChange={(e) =>
                        updateDeviceMetadata(selectedDevice.instanceId, {
                          serialNumber: e.target.value.length > 0 ? e.target.value : undefined,
                        })
                      }
                      className="w-full rounded bg-[#0b111d] border border-[#2e3d57] px-2 py-1 text-xs text-white focus:outline-none focus:border-[#38bdf8]"
                    />
                  </label>
                </div>

                <label className="block">
                  <span className="text-[11px] text-gray-300 block mb-0.5">Notes</span>
                  <textarea
                    aria-label="Notes"
                    rows={2}
                    value={selectedDevice.notes ?? ''}
                    placeholder="Operational notes..."
                    onChange={(e) =>
                      updateDeviceMetadata(selectedDevice.instanceId, {
                        notes: e.target.value.length > 0 ? e.target.value : undefined,
                      })
                    }
                    className="w-full rounded bg-[#0b111d] border border-[#2e3d57] px-2 py-1 text-xs text-white focus:outline-none focus:border-[#38bdf8] resize-y"
                  />
                </label>
              </div>
            </div>

            {/* Active Port Circuit Trace Result */}
            {activePortTrace && (
              <CircuitTracePanel
                title={`Port Trace: ${activePortTrace.endpoint.face}:${activePortTrace.endpoint.portId}`}
                trace={activePortTrace.result}
                indexes={indexes}
                resolveCatalog={resolveCatalog}
                onClose={() => setTracedEndpoint(null)}
              />
            )}

            {/* Ports & Occupancy */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[10px] uppercase tracking-wider text-gray-400 font-semibold">
                  Ports ({selectedDevicePorts.length})
                </span>
                <span className="text-[10px] text-gray-400 font-mono">
                  {selectedDevicePorts.filter((p) => p.attachedCables.length > 0).length} occupied
                </span>
              </div>
              {selectedDevicePorts.length === 0 ? (
                <div className="text-[11px] text-gray-500 italic p-2 rounded bg-[#161f30] border border-[#232f45]">
                  No ports defined for this device.
                </div>
              ) : (
                <div className="max-h-60 overflow-y-auto space-y-1 pr-0.5">
                  {selectedDevicePorts.map(({ port, face, attachedCables }) => {
                    const isOccupied = attachedCables.length > 0;
                    const firstCable = attachedCables[0];
                    return (
                      <div
                        key={`${face}:${port.id}`}
                        data-testid={`inspector-port-${face}-${port.id}`}
                        className="flex items-center justify-between gap-2 rounded bg-[#161f30] border border-[#232f45] px-2 py-1.5"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span className="font-mono font-medium text-gray-100 truncate">
                              {port.name || port.id}
                            </span>
                            <span className="text-[10px] uppercase px-1 py-0.2 rounded bg-[#0b111d] text-gray-400 border border-[#232f45]">
                              {port.type}
                            </span>
                            <span className="text-[10px] text-gray-500">{face}</span>
                          </div>
                          <div className="flex items-center gap-1.5 mt-0.5">
                            <span
                              className={`text-[10px] px-1.5 py-0.2 rounded border font-medium ${
                                isOccupied
                                  ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
                                  : 'bg-slate-500/10 text-slate-400 border-slate-600/30'
                              }`}
                            >
                              {isOccupied ? 'Occupied' : 'Free'}
                            </span>
                            {firstCable && (
                              <span className="text-[10px] font-mono text-gray-400 truncate">
                                {firstCable.id}
                              </span>
                            )}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            setTracedEndpoint({
                              deviceId: selectedDevice.instanceId,
                              endpoint: {
                                rackId: selectedDevice.rackId,
                                deviceInstanceId: selectedDevice.instanceId,
                                portId: port.id,
                                face,
                              },
                            })
                          }
                          aria-label={`Trace port ${port.name || port.id}`}
                          className="px-2 py-1 rounded bg-[#0b111d] hover:bg-[#1e293b] text-[#38bdf8] border border-[#2e3d57] text-[10px] font-medium transition cursor-pointer shrink-0"
                        >
                          Trace
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        ) : selectedCable ? (
          <div data-testid="cable-inspector" className="space-y-3">
            {/* Cable Header */}
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-[#38bdf8] font-semibold">
                  <Cable className="w-3.5 h-3.5" />
                  <span>Cable Inspector</span>
                </div>
                <h3 className="text-sm font-mono font-semibold text-white mt-0.5 break-all">
                  {selectedCable.id}
                </h3>
                <div className="text-[11px] text-gray-400 capitalize">
                  {selectedCable.category} · {selectedCable.routingStyle}
                </div>
              </div>
              <button
                type="button"
                onClick={() => executeCommand(new RemoveCableCommand(selectedCable.id))}
                className="px-2 py-1 rounded bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 border border-rose-500/30 flex items-center gap-1 text-[11px] font-medium transition cursor-pointer shrink-0"
                title="Disconnect cable"
              >
                <Scissors className="w-3.5 h-3.5" />
                <span>Disconnect</span>
              </button>
            </div>

            {/* Cable Properties */}
            <div className="grid grid-cols-2 gap-2">
              <div className="rounded bg-[#161f30] border border-[#232f45] p-2">
                <div className="text-[10px] text-gray-400">Category</div>
                <div className="font-semibold text-white capitalize">{selectedCable.category}</div>
              </div>
              <div className="rounded bg-[#161f30] border border-[#232f45] p-2">
                <div className="text-[10px] text-gray-400">Length</div>
                <div className="font-mono font-semibold text-white">
                  {selectedCable.lengthMeters !== undefined ? `${selectedCable.lengthMeters} m` : 'Auto'}
                </div>
              </div>
              <div className="rounded bg-[#161f30] border border-[#232f45] p-2">
                <div className="text-[10px] text-gray-400 mb-1">Routing Style</div>
                <select
                  aria-label="Routing Style"
                  value={selectedCable.routingStyle}
                  onChange={(e) =>
                    updateCableProperties(selectedCable.id, {
                      routingStyle: e.target.value as CableRoutingStyle,
                    })
                  }
                  className="w-full rounded bg-[#0b111d] border border-[#2e3d57] px-1.5 py-0.5 text-[11px] text-white"
                >
                  <option value="structured">Structured</option>
                  <option value="direct">Direct</option>
                </select>
              </div>
              <div className="rounded bg-[#161f30] border border-[#232f45] p-2">
                <div className="text-[10px] text-gray-400 mb-1">Color</div>
                <div className="flex items-center gap-1.5">
                  <span
                    className="w-4 h-4 rounded border border-white/20 shrink-0"
                    style={{ backgroundColor: selectedCable.color }}
                  />
                  <input
                    type="color"
                    aria-label="Cable Color"
                    value={selectedCable.color.startsWith('#') ? selectedCable.color : '#2563eb'}
                    onChange={(e) =>
                      updateCableProperties(selectedCable.id, { color: e.target.value })
                    }
                    className="w-6 h-5 p-0 border-0 bg-transparent cursor-pointer"
                  />
                  <span className="font-mono text-[10px] text-gray-300 truncate">
                    {selectedCable.color}
                  </span>
                </div>
              </div>
            </div>

            {/* Quick Color Swatches */}
            <div className="flex flex-wrap gap-1.5">
              {CABLE_COLOR_PRESETS.map((preset) => (
                <button
                  key={preset.hex}
                  type="button"
                  title={preset.label}
                  aria-label={`Set cable color ${preset.label}`}
                  onClick={() => updateCableProperties(selectedCable.id, { color: preset.hex })}
                  className={`w-5 h-5 rounded-full border transition cursor-pointer ${
                    selectedCable.color.toLowerCase() === preset.hex.toLowerCase()
                      ? 'border-white scale-110'
                      : 'border-white/20 opacity-80 hover:opacity-100'
                  }`}
                  style={{ backgroundColor: preset.hex }}
                />
              ))}
            </div>

            {/* Endpoints */}
            <div className="space-y-1.5">
              {renderEndpointSummary('From Endpoint', selectedCable.from)}
              {renderEndpointSummary('To Endpoint', selectedCable.to)}
            </div>

            {/* Live Circuit Trace */}
            {selectedCableTrace && (
              <CircuitTracePanel
                title="Circuit Path"
                trace={selectedCableTrace}
                indexes={indexes}
                resolveCatalog={resolveCatalog}
              />
            )}
          </div>
        ) : (
          <div
            data-testid="inspector-empty-state"
            className="rounded-md border border-dashed border-[#2c3b52] bg-[#0e1523] p-4 text-center text-gray-400 space-y-1"
          >
            <Activity className="w-5 h-5 mx-auto text-[#38bdf8]/80" />
            <div className="font-medium text-gray-200">No Device or Cable Selected</div>
            <div className="text-[11px] text-gray-500">
              Select a device or cable in the rack or schedule to inspect details and trace circuits.
            </div>
          </div>
        )}
      </div>

      {/* Active Rack Engineering Summary */}
      <div className="p-3 space-y-3" data-testid="engineering-summary">
        <button
          type="button"
          aria-expanded={isEngineeringOpen}
          onClick={() => setIsEngineeringOpen((prev) => !prev)}
          className="w-full flex items-center justify-between text-left cursor-pointer"
        >
          <span className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-gray-200">
            <Zap className="w-3.5 h-3.5 text-amber-400" />
            <span>Rack Engineering Summary</span>
          </span>
          {isEngineeringOpen ? (
            <ChevronDown className="w-4 h-4 text-gray-400" />
          ) : (
            <ChevronRight className="w-4 h-4 text-gray-400" />
          )}
        </button>

        {isEngineeringOpen && (
          <div className="space-y-3">
            {/* Power Budget */}
            {rackPowerBudget && (
              <div
                data-testid="rack-power-budget"
                className="rounded-md bg-[#161f30] border border-[#232f45] p-2.5 space-y-2"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-gray-200 truncate">
                    {rackPowerBudget.rackName}
                  </span>
                  <span
                    data-testid="power-status-badge"
                    className={`px-1.5 py-0.5 rounded border text-[10px] font-mono font-semibold ${
                      POWER_STATUS_BADGE[rackPowerBudget.status].className
                    }`}
                  >
                    {POWER_STATUS_BADGE[rackPowerBudget.status].label}
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-1.5 text-[11px]">
                  <div className="rounded bg-[#0b111d] px-2 py-1">
                    <span className="text-gray-400 block text-[10px]">Total Power</span>
                    <span className="font-mono font-semibold text-white">
                      {rackPowerBudget.totalWatts} W
                    </span>
                  </div>
                  <div className="rounded bg-[#0b111d] px-2 py-1">
                    <span className="text-gray-400 block text-[10px]">Current ({rackPowerBudget.voltageV}V)</span>
                    <span className="font-mono font-semibold text-white">
                      {rackPowerBudget.totalAmps} A
                    </span>
                  </div>
                  <div className="rounded bg-[#0b111d] px-2 py-1">
                    <span className="text-gray-400 block text-[10px]">Thermal Load</span>
                    <span className="font-mono font-semibold text-white">
                      {rackPowerBudget.totalBtuPerHour} BTU/h
                    </span>
                  </div>
                  <div className="rounded bg-[#0b111d] px-2 py-1">
                    <span className="text-gray-400 block text-[10px]">PDU Load</span>
                    <span className="font-mono font-semibold text-white">
                      {rackPowerBudget.pduUtilizationPct !== null
                        ? `${rackPowerBudget.pduUtilizationPct}%`
                        : 'No PDU'}
                    </span>
                  </div>
                </div>
              </div>
            )}

            {/* Engineering Checks */}
            <div data-testid="engineering-checks-panel" className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] uppercase tracking-wider text-gray-400 font-semibold">
                  Engineering Checks ({engineeringChecks.summary.total})
                </span>
                <div className="flex items-center gap-1 text-[10px] font-mono">
                  <span className="text-rose-400">{engineeringChecks.summary.errors}E</span>
                  <span className="text-amber-400">{engineeringChecks.summary.warnings}W</span>
                  <span className="text-sky-400">{engineeringChecks.summary.infos}I</span>
                </div>
              </div>

              {/* Severity Filter Pills */}
              <div className="flex flex-wrap gap-1">
                {(['all', 'error', 'warning', 'info'] as const).map((sev) => (
                  <button
                    key={sev}
                    type="button"
                    aria-pressed={severityFilter === sev}
                    onClick={() => setSeverityFilter(sev)}
                    className={`px-2 py-0.5 rounded text-[10px] font-medium capitalize border transition cursor-pointer ${
                      severityFilter === sev
                        ? 'bg-[#049fd9]/20 text-[#38bdf8] border-[#38bdf8]/50'
                        : 'bg-[#0b111d] text-gray-400 border-[#232f45] hover:text-gray-200'
                    }`}
                  >
                    {sev}
                  </button>
                ))}
              </div>

              {filteredIssues.length === 0 ? (
                <div className="flex items-center gap-1.5 rounded bg-emerald-500/10 border border-emerald-500/25 px-2.5 py-2 text-[11px] text-emerald-300">
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                  <span>No engineering issues detected.</span>
                </div>
              ) : (
                <div className="space-y-1 max-h-64 overflow-y-auto pr-0.5">
                  {filteredIssues.map((issue) => {
                    const SeverityIcon =
                      issue.severity === 'error'
                        ? AlertCircle
                        : issue.severity === 'warning'
                          ? AlertTriangle
                          : Info;
                    const colorClass =
                      issue.severity === 'error'
                        ? 'border-rose-500/35 bg-rose-500/10 text-rose-200'
                        : issue.severity === 'warning'
                          ? 'border-amber-500/35 bg-amber-500/10 text-amber-200'
                          : 'border-sky-500/35 bg-sky-500/10 text-sky-200';
                    const iconColor =
                      issue.severity === 'error'
                        ? 'text-rose-400'
                        : issue.severity === 'warning'
                          ? 'text-amber-400'
                          : 'text-sky-400';

                    return (
                      <button
                        key={issue.id}
                        type="button"
                        data-testid={`engineering-issue-${issue.code}`}
                        onClick={() => handleIssueClick(issue)}
                        className={`w-full text-left rounded border px-2 py-1.5 flex items-start gap-2 hover:brightness-110 transition cursor-pointer ${colorClass}`}
                      >
                        <SeverityIcon className={`w-3.5 h-3.5 mt-0.5 shrink-0 ${iconColor}`} />
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex items-center justify-between gap-1 text-[10px] font-mono">
                            <span className="font-semibold">{issue.code}</span>
                            <span className="uppercase opacity-75">{issue.severity}</span>
                          </div>
                          <div className="text-[11px] leading-snug break-words">{issue.message}</div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
