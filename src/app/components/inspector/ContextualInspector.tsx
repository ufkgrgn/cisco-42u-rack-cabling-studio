import {extraWatts,chassis} from '../../../core/domain/hardware';
import {cableLabel} from '../../../core/domain/cableLabels';
import {getEndpointPortKey} from '../../../core/domain/networkRules';
import {HardwareEditor} from './HardwareEditor';
import {DesignReview} from './DesignReview';
import {EngineeringPanel} from './EngineeringPanel';
import { GroupRouteControls, RouteControls } from './RouteControls';
import { EditCableCommand } from '../../../core/history/commands/CablingCommands';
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
import { endpointTitle } from '../PortReadout';
import { PhysicalDetails } from './PhysicalDetails';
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
  analysis?: boolean;
  canConnect?: boolean;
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

  React.useSyncExternalStore(engineBridge.subscribeRoutes,engineBridge.getRouteRevision);
  const meters=(id:string)=>{
    const c=indexes.cableById.get(id);
    return c?.measuredLengthMeters||engineBridge.routedLength(id)||c?.lengthMeters;
  };
  const lengths=trace.hops.flatMap(h=>h.type==='cable'?[meters(h.cableId)]:[]);
  const total=lengths.every(Boolean)?lengths.reduce<number>((n,v)=>n+(v??0),0):undefined;
  const formatMeters=(m?:number)=>m?Number(m.toFixed(3))+'m':'Unknown';
  const formatEndpoint = (ep: CableEndpoint): string => {
    const {model,port} = endpointTitle(ep,indexes);
    const unit=indexes.deviceById.get(ep.deviceInstanceId)?.startU;
    return [unit && 'U'+unit,model,port,ep.face === 'rear' ? 'Rear' : ''].filter(Boolean).join(' · ');
  };

  return (
    <div
      data-testid="circuit-trace-result"
      className="rounded-lg border border-[var(--border-color)] bg-[var(--bg-inset)] p-2.5 space-y-2 text-xs"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <Route className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
          <span className="font-semibold text-[var(--text-primary)] truncate">{title}</span>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <span
            className={`px-1.5 py-0.5 rounded border text-xs font-mono uppercase ${TRACE_STATUS_BADGE[trace.status]}`}
          >
            {trace.status}
          </span>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)] px-1 cursor-pointer"
              aria-label="Close trace"
            >
              ×
            </button>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--text-muted)] font-mono">
        <span>Hops: {trace.hops.length}</span>
        <span>Length: {formatMeters(total)}</span>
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
                  className="rounded bg-[var(--bg-inset)] border border-[var(--border-color)] px-2 py-1.5 space-y-0.5"
                >
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-[var(--accent)] break-all">
                      #{idx + 1} · {cableLabel(hop.cableId)}
                    </span>
                    <span className="text-[var(--text-muted)] shrink-0">{formatMeters(meters(hop.cableId))}</span>
                  </div>
                  <div className="trace-leg" style={{borderColor:indexes.cableById.get(hop.cableId)?.color}}>
                    <span>{formatEndpoint(hop.from)}</span>
                    <span>{formatEndpoint(hop.to)}</span>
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
                <div className="flex items-center justify-between text-xs">
                  <span className="font-mono text-amber-300">
                    #{idx + 1} Pass-Through ({devLabel})
                  </span>
                </div>
                <div className="flex items-center gap-1 text-[var(--text-muted)] font-mono text-xs">
                  <span>
                    {hop.fromFace}:{hop.fromPortId}
                  </span>
                  <ArrowRight className="w-3 h-3 text-[var(--text-muted)] shrink-0" />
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
        <details className="text-xs text-[var(--text-muted)] space-y-1">
          <summary className="font-medium cursor-pointer">Terminals ({trace.terminals.length})</summary>
          {trace.terminals.map((term, idx) => (
            <div key={`${term.deviceInstanceId}-${term.endpoint.portId}-${idx}`} className="break-words">
              {formatEndpoint(term.endpoint)} · {term.isActiveDevice ? 'Active' : 'Passive'}
            </div>
          ))}
        </details>
      )}

      {trace.stops.length > 0 && (
        <div className="space-y-1 pt-1 border-t border-[#1e293b]">
          {trace.stops.map((stop, idx) => (
            <div
              key={`${stop.code}-${idx}`}
              title={stop.message} className="text-xs text-[var(--status-warn)] leading-relaxed break-words"
            >
              {stop.code === 'NO_PASSTHROUGH_MAPPING' && stop.endpoint
                ? formatEndpoint(stop.endpoint) + ' has no pass-through mapping.'
                : stop.message}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

function RackCapacity({rack}: {rack: import('../../../core/types').RackModel}) {
  const face = useSelectionStore(s => s.activeFace);
  const occupied = new Set<number>();
  for (const device of rack.devices) {
    if (device.face !== face) continue;
    for (let u = 0; u < device.uHeight; u++) occupied.add(device.startU + u);
  }
  return <>
    <div className="capacity-track" aria-label={face === 'rear' ? 'Rear rack occupancy' : 'Front rack occupancy'}>
      {Array.from({length: rack.totalU}, (_, i) => <i key={i} data-filled={occupied.has(i + 1)} />)}
    </div>
    <div className="flex justify-between text-xs">
      <span>{face === 'rear' ? 'Rear' : 'Front'} · {occupied.size} / {rack.totalU}U</span>
      <span style={{ color: 'var(--status-ok)' }}>{rack.totalU - occupied.size}U free</span>
    </div>
  </>;
}

export function ContextualInspector(props: ContextualInspectorProps) {
  const group=useSelectionStore(s=>s.group);
  if (!group) return <SingleInspector {...props}/>;
  return <GroupInspector ids={group}/>;
}

function GroupInspector({ids}:{ids:readonly string[]}) {
  const type=useSelectionStore(s=>s.selectedType)==='device'?'device':'cable';
  const index=useProjectStore(s=>s.getIndexes());
  const cables=type==='cable' ? ids.flatMap(id=>{
    const c=index.cableById.get(id);
    return c ? [c] : [];
  }) : [];
  return <div className="group-inspector">
    <strong>{ids.length} {type}s selected</strong>
    <p>Shift + click to add or remove. Select a row to inspect it.</p>
    {type==='cable' && <GroupRouteControls cables={cables}/>}
    {ids.map(id=>{
      const d=index.deviceById.get(id);
      const cable=index.cableById.get(id);
      return <button key={id} onClick={()=>useSelectionStore.getState().select(type,id)}>
        {type==='device' && d ? 'U'+d.startU+' · '+(d.customLabel || d.catalogId) : cableLabel(cable?.id ?? id)}
      </button>;
    })}
  </div>;
}

const SingleInspector: React.FC<ContextualInspectorProps> = ({ className = '', analysis = false, canConnect = !analysis }) => {
  const project = useProjectStore((s) => s.project);
  const mutateProject = useProjectStore((s) => s.mutate);
  const setActiveRackInProject = useProjectStore((s) => s.setActiveRack);

  const activeFace = useSelectionStore(s => s.activeFace);
  const selectedPort = useSelectionStore(s => s.selectedPort);
  const selectedType = useSelectionStore((s) => s.selectedType);
  const selectedId = useSelectionStore((s) => s.selectedId);
  const inspector = React.useRef<HTMLDivElement>(null);
  React.useLayoutEffect(() => {
    if (inspector.current) inspector.current.scrollTop = 0;
  }, [selectedType, selectedId]);
  const selectionActiveRackId = useSelectionStore((s) => s.activeRackId);
  const selectEntity = useSelectionStore((s) => s.select);
  const setActiveRackInSelection = useSelectionStore((s) => s.setActiveRack);

  const executeCommand = useHistoryStore((s) => s.executeCommand);

  const [tracedEndpoint, setTracedEndpoint] = useState<{
    deviceId: string;
    endpoint: CableEndpoint;
  } | null>(null);
  const [isEngineeringOpen, setIsEngineeringOpen] = useState<boolean>(analysis || !selectedType);
  React.useEffect(()=>setIsEngineeringOpen(analysis || !selectedType),[analysis,selectedType]);
  const [limit,setLimit]=useState(40);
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
        const face = selectedDevice.face === 'rear' ? (defaultFace === 'front' ? 'rear' : 'front') : port.facing ?? defaultFace;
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
      if (selectedDevice.face === activeFace) appendPorts(selectedDeviceCatalog.ports ?? [], 'front');
      else appendPorts(selectedDeviceCatalog.rearPorts ?? [], 'rear');
    }

    // Ensure ports referenced by attached cables appear even if catalog item is unknown
    for (const [key, list] of cablesByPortKey.entries()) {
      if (!key.startsWith(activeFace + ':') || seenKeys.has(key)) continue;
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
  }, [indexes.cablesByDeviceId, selectedDevice, selectedDeviceCatalog, activeFace]);

  const activePortTrace = useMemo(() => {
    if (!selectedDevice || !tracedEndpoint || tracedEndpoint.deviceId !== selectedDevice.instanceId) {
      return null;
    }
    return {
      endpoint: tracedEndpoint.endpoint,
      result: traceCircuitFromPort(project, tracedEndpoint.endpoint, resolveCatalog),
    };
  }, [project, resolveCatalog, selectedDevice, tracedEndpoint]);

  const portTrace = useMemo(() => selectedPort
    ? traceCircuitFromPort(project,selectedPort,resolveCatalog) : null, [selectedPort,project,resolveCatalog]);
  const pending = useSelectionStore(s=>s.pendingConnection);
  const attached = selectedPort && indexes.cablesByDeviceId.get(selectedPort.deviceInstanceId)?.find(c=>
    getEndpointPortKey(c.from)===selectedId || getEndpointPortKey(c.to)===selectedId);
  const portTitle = selectedPort && endpointTitle(selectedPort,indexes);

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

  const issueCounts = {
    all: engineeringChecks.summary.total, error: engineeringChecks.summary.errors,
    warning: engineeringChecks.summary.warnings, info: engineeringChecks.summary.infos,
  };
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
      updates: Partial<Pick<DeviceInstance, 'customLabel' | 'assetTag' | 'serialNumber' | 'notes'>> & {hostname?:string;ipAddress?:string;macAddress?:string}
    ) => {
      mutateProject((draft) => {
        for (const rack of draft.racks) {
          const target = rack.devices.find((d) => d.instanceId === instanceId);
          if (target) {
            if('hostname' in updates)target.hostname=updates.hostname;
            if('ipAddress' in updates){target.ipAddress=updates.ipAddress;delete target.ip;}
            if('macAddress' in updates){target.macAddress=updates.macAddress;delete target.mac;}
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

  const updateCableProperties = (id:string, changes:{color?:string;routingStyle?:CableRoutingStyle}) =>
    executeCommand(new EditCableCommand(id,changes));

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
        const face=indexes.deviceById.get(deviceId)?.face;
        if(face && face!==useSelectionStore.getState().activeFace)engineBridge.emit('view:toggle-face',{face});
        selectEntity('device', deviceId);
        const rackId = entityRef.rackId ?? indexes.deviceRackIdById.get(deviceId);
        if (rackId) {
          setActiveRackInSelection(rackId);
          panToDevice(rackId, deviceId);
        }
        return;
      }

      if (entityRef.kind === 'cable') {
        const face=indexes.cableById.get(entityRef.id)?.from.face;
        if(face && face!==useSelectionStore.getState().activeFace)engineBridge.emit('view:toggle-face',{face});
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
      <div className="rounded bg-[var(--bg-inset)] border border-[var(--border-color)] p-2 space-y-0.5 text-xs">
        <div className="text-xs uppercase tracking-wider text-[var(--text-muted)] font-semibold">
          {label}
        </div>
        <div className="font-medium text-[var(--text-primary)] truncate">{devName}</div>
        <div className="text-xs text-[var(--text-muted)] font-mono">
          {rack?.name ?? ep.rackId} · {ep.face}:{ep.portId}
        </div>
      </div>
    );
  };

  return (
    <div
      ref={inspector}
      data-testid="contextual-inspector"
      className={`flex flex-col h-full overflow-y-auto bg-[var(--bg-surface,#111827)] text-[var(--text-primary,#f3f4f6)] text-xs select-none ${className}`}
    >
      {/* Selected Entity Section */}
      <div className="p-3 space-y-3 border-b border-[var(--border-color,#374151)]">
        {selectedPort && portTitle && portTrace ? (
          <section key={selectedId} data-testid="port-inspector" className="space-y-3">
            <div className="flex items-center justify-between text-[var(--accent)]">
              <strong className="uppercase tracking-wider">Port · {selectedPort.face}</strong>
              <button type="button" onClick={() => selectEntity('device',selectedPort.deviceInstanceId)}
                className="rounded border border-[var(--border-color)] px-2 py-1">Device ↗</button>
            </div>
            <div className="space-y-1 break-words">
              <div className="text-sm font-medium">{portTitle.model}</div>
              <div className="text-xl font-semibold text-[var(--accent)]">{portTitle.port}</div>
            </div>
            <div className="text-[var(--text-muted)]">{indexes.rackById.get(selectedPort.rackId)?.name}</div>
            {canConnect && (attached ?
              <button className="wire-action detach" onClick={()=>executeCommand(new RemoveCableCommand(attached.id))}>
                <Scissors size={14}/>Disconnect {cableLabel(attached.id)}
              </button> : pending ?
              <p className="text-[var(--accent)]">Choose a free target port · Esc to cancel</p> :
              <button className="wire-action" onClick={()=>engineBridge.emit('cabling:start',{endpoint:selectedPort})}>
                <Cable size={14}/>Connect
              </button>)}
            <HardwareEditor id={selectedPort.deviceInstanceId} portId={selectedPort.portId}/>
            {portTrace.cableIds.length ? portTrace.cableIds.map(id =>
              <button key={id} type="button" onClick={() => selectEntity('cable',id)}
                className="flex items-center gap-2 w-full px-3 py-2 rounded-md bg-[var(--bg-elevated)] hover:text-[var(--accent)] cursor-pointer">
                <span className="w-5 h-1.5 rounded-full shrink-0" style={{background:indexes.cableById.get(id)?.color}}/>
                <span className="truncate">{cableLabel(id)}</span><ChevronRight className="ml-auto" size={14}/>
              </button>
            ) : <span className="inline-block text-emerald-400">Free</span>}
            {portTrace.cableIds.length > 0 && <CircuitTracePanel title="Port trace" trace={portTrace} indexes={indexes}
              resolveCatalog={resolveCatalog} onClose={() => useSelectionStore.getState().clearSelection()} />}
          </section>
        ) : selectedDevice ? (
          <div data-testid="device-inspector" className="space-y-3">
            {/* Device Header */}
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 text-xs uppercase tracking-wider text-[var(--accent)] font-semibold">
                  <Cpu className="w-3.5 h-3.5" />
                  <span>Device Inspector</span>
                </div>
                <h3 className="text-sm font-semibold text-[var(--text-primary)] mt-0.5 break-words">
                  {selectedDeviceCatalog?.name ?? selectedDevice.catalogId}
                </h3>
                <div className="text-xs text-[var(--text-muted)] font-mono">
                  {selectedDevice.instanceId}
                  {selectedDeviceRack ? ` · ${selectedDeviceRack.name}` : ''}
                </div>
              </div>
              <button
                type="button"
                onClick={() => executeCommand(new RemoveDeviceCommand(selectedDevice.instanceId))}
                className="px-2 py-1 rounded bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 border border-rose-500/30 flex items-center gap-1 text-xs font-medium transition cursor-pointer shrink-0"
                title="Remove device from rack"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Remove</span>
              </button>
            </div>

            <div className="device-brief"><b>U{selectedDevice.startU}{selectedDevice.uHeight>1?'–'+(selectedDevice.startU+selectedDevice.uHeight-1):''}</b>
              <span>{selectedDevice.face}</span><span>{Number(((selectedDevice.powerWatts ?? selectedDeviceCatalog?.powerWatts ?? 0)+extraWatts(selectedDevice)).toFixed(2))} W</span>
            </div>
            <HardwareEditor key={selectedDevice.instanceId} id={selectedDevice.instanceId}/>
            <details className="inspector-fold space-y-2"><summary>Placement & dimensions</summary>
            {/* Placement & Physical Specs */}
            <div className="grid grid-cols-2 gap-2">
              <div className="rounded bg-[var(--bg-surface)] border border-[var(--border-color)] p-2">
                <div className="text-xs text-[var(--text-muted)]">Position</div>
                <div className="font-mono font-semibold text-[var(--text-primary)]">
                  U{selectedDevice.startU}..U{selectedDevice.startU + selectedDevice.uHeight - 1}
                </div>
              </div>
              <div className="rounded bg-[var(--bg-surface)] border border-[var(--border-color)] p-2">
                <div className="text-xs text-[var(--text-muted)]">Mount face</div>
                <div className="font-mono font-semibold text-[var(--text-primary)] capitalize">
                  {selectedDevice.face}
                </div>
              </div>
              <div className="rounded bg-[var(--bg-surface)] border border-[var(--border-color)] p-2">
                <div className="text-xs text-[var(--text-muted)]">Power</div>
                <div className="font-mono font-semibold text-[var(--text-primary)]">
                  {Number(((selectedDevice.powerWatts ?? selectedDeviceCatalog?.powerWatts ?? 0)+extraWatts(selectedDevice)).toFixed(2))} W
                </div>
              </div>
              <div className="rounded bg-[var(--bg-surface)] border border-[var(--border-color)] p-2">
                <div className="text-xs text-[var(--text-muted)]">Weight / Depth</div>
                <div className="font-mono font-semibold text-[var(--text-primary)]">
                  {selectedDeviceCatalog?.weightKg !== undefined
                    ? `${selectedDeviceCatalog.weightKg} kg`
                    : '—'}{' '}
                  /{' '}
                  {chassis(selectedDevice).depth ? chassis(selectedDevice).depth+' mm' : selectedDeviceCatalog?.depthMm !== undefined
                    ? `${selectedDeviceCatalog.depthMm} mm`
                    : '—'}
                </div>
              </div>
            </div>

            <PhysicalDetails hw={chassis(selectedDevice)} item={selectedDeviceCatalog} override={chassis(selectedDevice).depth} />

            </details>
            <details className="inspector-fold"><summary>Identity & network</summary>
            <div className="space-y-2 rounded bg-[var(--bg-surface)] border border-[var(--border-color)] p-2.5">

              <div className="space-y-1.5">
                <label className="block">
                  <span className="text-xs text-[var(--text-muted)] block mb-0.5">Custom Label</span>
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
                    className="w-full rounded bg-[var(--bg-inset)] border border-[#2e3d57] px-2 py-1 text-xs text-[var(--text-primary)] focus:outline-none focus:border-[#38bdf8]"
                  />
                </label>

                {(['hostname','ipAddress','macAddress'] as const).map((key,i)=>{
                  const d=selectedDevice as import('../../../core/persistence/schemas').DeviceInstance;
                  return <label key={key} className="block">{['Hostname','IP address','MAC address'][i]}
                    <input className="w-full rounded border border-[var(--border-color)] p-1 bg-[var(--bg-inset)]"
                      maxLength={[255,100,64][i]} value={d[key]??(i===1?d.ip:i===2?d.mac:'')??''}
                      onChange={e=>updateDeviceMetadata(d.instanceId,{[key]:e.target.value||undefined})}/>
                  </label>;
                })}
                <div className="grid grid-cols-2 gap-2">
                  <label className="block">
                    <span className="text-xs text-[var(--text-muted)] block mb-0.5">Asset Tag</span>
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
                      className="w-full rounded bg-[var(--bg-inset)] border border-[#2e3d57] px-2 py-1 text-xs text-[var(--text-primary)] focus:outline-none focus:border-[#38bdf8]"
                    />
                  </label>
                  <label className="block">
                    <span className="text-xs text-[var(--text-muted)] block mb-0.5">Serial Number</span>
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
                      className="w-full rounded bg-[var(--bg-inset)] border border-[#2e3d57] px-2 py-1 text-xs text-[var(--text-primary)] focus:outline-none focus:border-[#38bdf8]"
                    />
                  </label>
                </div>

                <label className="block">
                  <span className="text-xs text-[var(--text-muted)] block mb-0.5">Notes</span>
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
                    className="w-full rounded bg-[var(--bg-inset)] border border-[#2e3d57] px-2 py-1 text-xs text-[var(--text-primary)] focus:outline-none focus:border-[#38bdf8] resize-y"
                  />
                </label>
              </div>
            </div>

            </details>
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
                <span className="text-xs uppercase tracking-wider text-[var(--text-muted)] font-semibold">
                  Ports ({selectedDevicePorts.length})
                </span>
                <span className="text-xs text-[var(--text-muted)] font-mono">
                  {selectedDevicePorts.filter((p) => p.attachedCables.length > 0).length} occupied
                </span>
              </div>
              {selectedDevicePorts.length === 0 ? (
                <div className="text-xs text-[var(--text-muted)] italic p-2 rounded bg-[var(--bg-surface)] border border-[var(--border-color)]">
                  No ports defined on this face.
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
                        className="flex items-center justify-between gap-2 rounded bg-[var(--bg-surface)] border border-[var(--border-color)] px-2 py-1.5"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span className="font-mono font-medium text-[var(--text-primary)] truncate">
                              {port.name || port.id}
                            </span>
                            <span className="text-xs uppercase px-1 py-0.2 rounded bg-[var(--bg-inset)] text-[var(--text-muted)] border border-[var(--border-color)]">
                              {port.type}
                            </span>
                            <span className="text-xs text-[var(--text-muted)]">{face}</span>
                          </div>
                          <div className="flex items-center gap-1.5 mt-0.5">
                            <span
                              className={`text-xs px-1.5 py-0.2 rounded border font-medium ${
                                isOccupied
                                  ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
                                  : 'bg-slate-500/10 text-slate-400 border-slate-600/30'
                              }`}
                            >
                              {isOccupied ? 'Occupied' : 'Free'}
                            </span>
                            {firstCable && (
                              <span className="text-xs font-mono text-[var(--text-muted)] truncate">
                                {cableLabel(firstCable.id)}
                              </span>
                            )}
                          </div>
                        </div>
                        {canConnect && !isOccupied && !pending &&
                          <button className="wire-action" onClick={()=>engineBridge.emit('cabling:start',{endpoint:{
                            rackId:selectedDevice.rackId, deviceInstanceId:selectedDevice.instanceId, portId:port.id, face,
                          }})}>Connect</button>}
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
                          className="px-2 py-1 rounded bg-[var(--bg-inset)] hover:bg-[#1e293b] text-[var(--accent)] border border-[#2e3d57] text-xs font-medium transition cursor-pointer shrink-0"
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
                <span className="inline-block w-6 h-1.5 rounded-full" style={{background:selectedCable.color}}/>
                <h3 className="text-sm font-mono font-semibold text-[var(--text-primary)] mt-0.5 break-all">
                  <span title={selectedCable.id}>{cableLabel(selectedCable.id)}</span>
                </h3>
                <div className="text-xs text-[var(--text-muted)] capitalize">
                  {selectedCable.category} · {selectedCable.routingStyle}
                </div>
              </div>
              <div className="flex flex-col gap-1">
              {canConnect && selectedCable.category!=='power' && selectedCable.from.face===activeFace && selectedCable.to.face===activeFace &&
                selectedCable.from.deviceInstanceId!==selectedCable.to.deviceInstanceId &&
                <button className="wire-action" title="Smart Patch · another pair on these devices"
                  onClick={()=>engineBridge.emit('cabling:smart',{cable:selectedCable})}><Cable size={14}/>Connect</button>}
              <button
                type="button"
                onClick={() => executeCommand(new RemoveCableCommand(selectedCable.id))}
                className="px-2 py-1 rounded bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 border border-rose-500/30 flex items-center gap-1 text-xs font-medium transition cursor-pointer shrink-0"
                title="Disconnect cable"
              >
                <Scissors className="w-3.5 h-3.5" />
                <span>Disconnect</span>
              </button>
              </div>
            </div>

            <div className="connection-pair">
              {[selectedCable.from,selectedCable.to].map((ep,index) => {
                const title = endpointTitle(ep,indexes);
                return <button key={index} onClick={() => panToDevice(ep.rackId,ep.deviceInstanceId)}
                  title={title.model+' / '+title.port}>
                  <small className="text-[var(--text-muted)]">U{indexes.deviceById.get(ep.deviceInstanceId)?.startU} · {ep.face}</small>
                  <strong>{title.model}</strong>
                  <span>{title.port}</span>
                </button>;
              })}
            </div>
            <RouteControls cable={selectedCable}/>
            <details className="inspector-fold space-y-2"><summary>Routing style & color</summary>
            <div className="grid grid-cols-2 gap-2">
              <div className="rounded bg-[var(--bg-surface)] border border-[var(--border-color)] p-2">
                <div className="text-xs text-[var(--text-muted)]">Category</div>
                <div className="font-semibold text-[var(--text-primary)] capitalize">{selectedCable.category}</div>
              </div>
              <div className="rounded bg-[var(--bg-surface)] border border-[var(--border-color)] p-2">
                <div className="text-xs text-[var(--text-muted)]">{selectedCable.purchaseLengthMeters!=null?'Purchase length':'Saved length'}</div>
                <div className="font-mono font-semibold text-[var(--text-primary)]">
                  {selectedCable.purchaseLengthMeters != null
                    ? `${selectedCable.purchaseLengthMeters} m`
                    : selectedCable.lengthMeters ? selectedCable.lengthMeters+' m' : '—'}
                </div>
              </div>
              <div className="rounded bg-[var(--bg-surface)] border border-[var(--border-color)] p-2">
                <div className="text-xs text-[var(--text-muted)] mb-1">Routing Style</div>
                <select
                  aria-label="Routing Style"
                  value={selectedCable.routingStyle}
                  onChange={(e) =>
                    updateCableProperties(selectedCable.id, {
                      routingStyle: e.target.value as CableRoutingStyle,
                    })
                  }
                  className="w-full rounded bg-[var(--bg-inset)] border border-[#2e3d57] px-1.5 py-0.5 text-xs text-[var(--text-primary)]"
                >
                  <option value="structured">Structured</option>
                  <option value="direct">Direct</option>
                </select>
              </div>
              <div className="rounded bg-[var(--bg-surface)] border border-[var(--border-color)] p-2">
                <div className="text-xs text-[var(--text-muted)] mb-1">Color</div>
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
                  <span className="font-mono text-xs text-[var(--text-muted)] truncate">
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

            </details>
            <details className="inspector-fold"><summary>Endpoint details & ID</summary>
            {selectedCable.id!==cableLabel(selectedCable.id) && <code className="break-all select-text">{selectedCable.id}</code>}
            <div className="space-y-1.5">
              {renderEndpointSummary('From Endpoint', selectedCable.from)}
              {renderEndpointSummary('To Endpoint', selectedCable.to)}
            </div>

            </details>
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
            className="space-y-3 p-1"
          >
            <div className="flex items-center justify-between">
              <strong className="truncate text-sm">{activeRack?.name}</strong>
              <Activity size={16} style={{ color: 'var(--accent)' }} />
            </div>
            {activeRack && <RackCapacity rack={activeRack} />}
          </div>
        )}
      </div>

      {/* Active Rack Engineering Summary */}
      <div className="p-3 space-y-3" style={{ order: analysis ? -1 : 0 }} data-testid="engineering-summary">
        {analysis && <DesignReview baseline={engineeringChecks.issues} onFocus={handleIssueClick}/>}
        {analysis && activeRack && <EngineeringPanel key={activeRack.id} rackId={activeRack.id}/>}
        <button
          type="button"
          aria-expanded={isEngineeringOpen}
          onClick={() => setIsEngineeringOpen((prev) => !prev)}
          className="w-full flex items-center justify-between text-left cursor-pointer"
        >
          <span className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)]">
            <Zap className="w-3.5 h-3.5 text-amber-400" />
            <span>Rack Engineering Summary</span>
          </span>
          {isEngineeringOpen ? (
            <ChevronDown className="w-4 h-4 text-[var(--text-muted)]" />
          ) : (
            <ChevronRight className="w-4 h-4 text-[var(--text-muted)]" />
          )}
        </button>

        {isEngineeringOpen && (
          <div className="space-y-3">
            {/* Power Budget */}
            {rackPowerBudget && (
              <div
                data-testid="rack-power-budget"
                className="rounded-md bg-[var(--bg-surface)] border border-[var(--border-color)] p-2.5 space-y-2"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-[var(--text-primary)] truncate">
                    {rackPowerBudget.rackName}
                  </span>
                  <span
                    data-testid="power-status-badge"
                    className={`px-1.5 py-0.5 rounded border text-xs font-mono font-semibold ${
                      POWER_STATUS_BADGE[rackPowerBudget.status].className
                    }`}
                  >
                    {POWER_STATUS_BADGE[rackPowerBudget.status].label}
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-1.5 text-xs">
                  <div className="rounded bg-[var(--bg-inset)] px-2 py-1">
                    <span className="text-[var(--text-muted)] block text-xs">Total Power</span>
                    <span className="font-mono font-semibold text-[var(--text-primary)]">
                      {rackPowerBudget.totalWatts} W
                    </span>
                  </div>
                  <div className="rounded bg-[var(--bg-inset)] px-2 py-1">
                    <span className="text-[var(--text-muted)] block text-xs">Current ({rackPowerBudget.voltageV}V)</span>
                    <span className="font-mono font-semibold text-[var(--text-primary)]">
                      {rackPowerBudget.totalAmps} A
                    </span>
                  </div>
                  <div className="rounded bg-[var(--bg-inset)] px-2 py-1">
                    <span className="text-[var(--text-muted)] block text-xs">Thermal Load</span>
                    <span className="font-mono font-semibold text-[var(--text-primary)]">
                      {rackPowerBudget.totalBtuPerHour} BTU/h
                    </span>
                  </div>
                  <div className="rounded bg-[var(--bg-inset)] px-2 py-1">
                    <span className="text-[var(--text-muted)] block text-xs">PDU Load</span>
                    <span className="font-mono font-semibold text-[var(--text-primary)]">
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
                <span className="text-xs uppercase tracking-wider text-[var(--text-muted)] font-semibold">
                  Engineering Checks
                </span>
                <div className="flex items-center gap-1 text-xs font-mono">
                  <span className="text-[var(--text-muted)]">{issueCounts.all} total</span>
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
                    aria-label={sev}
                    className={`px-1.5 py-0.5 rounded text-xs font-medium capitalize border transition cursor-pointer ${
                      severityFilter === sev
                        ? 'bg-[var(--accent)]/20 text-[var(--accent)] border-[#38bdf8]/50'
                        : 'bg-[var(--bg-inset)] text-[var(--text-muted)] border-[var(--border-color)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {sev} {issueCounts[sev]}
                  </button>
                ))}
              </div>

              {filteredIssues.length === 0 ? (
                <div className="flex items-center gap-1.5 rounded bg-emerald-500/10 border border-emerald-500/25 px-2.5 py-2 text-xs text-emerald-300">
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                  <span>No engineering issues detected.</span>
                </div>
              ) : (
                <div className="space-y-1 max-h-64 overflow-y-auto pr-0.5">
                  {filteredIssues.slice(0,limit).map((issue) => {
                    const SeverityIcon =
                      issue.severity === 'error'
                        ? AlertCircle
                        : issue.severity === 'warning'
                          ? AlertTriangle
                          : Info;
                    const colorClass =
                      issue.severity === 'error'
                        ? 'border-[var(--border-color)] bg-[var(--bg-inset)] text-[var(--status-danger)]'
                        : issue.severity === 'warning'
                          ? 'border-[var(--border-color)] bg-[var(--bg-inset)] text-[var(--status-warn)]'
                          : 'border-[var(--border-color)] bg-[var(--bg-inset)] text-[var(--accent)]';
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
                          <div className="flex items-center justify-between gap-1 text-xs">
                            <span className="font-semibold break-words capitalize">{issue.code.toLowerCase().replaceAll('_',' ')}</span>
                            <span className="sr-only">{issue.severity}</span>
                          </div>
                          <div className="text-xs leading-relaxed text-[var(--text-muted)] break-words">{issue.message}</div>
                        </div>
                      </button>
                    );
                  })}
                  {filteredIssues.length>limit&&<button className="text-[var(--accent)]" onClick={()=>setLimit(n=>n+40)}>Show more findings</button>}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
