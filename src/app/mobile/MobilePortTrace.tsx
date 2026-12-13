import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowDown,
  Cable,
  CheckCircle2,
  Layers,
  Search,
  XCircle,
} from 'lucide-react';
import { useProjectStore } from '../../core/state/projectStore';
import { getCatalogItem } from '../../core/catalog/catalogRegistry';
import { traceCircuitFromPort } from '../../core/domain';
import type {
  CircuitCableHop,
  CircuitHop,
  CircuitPassThroughHop,
  CircuitTraceStatus,
} from '../../core/domain';
import type { CableEndpoint, DeviceInstance, RackModel } from '../../core/persistence/schemas';
import {
  getDeviceDisplayName,
  getDevicePortEntries,
  resolveDeviceCatalogItem,
} from './MobileRackList';
import { useI18n } from '../i18n';

export interface MobilePortTraceProps {
  selectedDeviceId?: string | null;
  selectedPortId?: string | null;
  selectedFace?: 'front' | 'rear';
  onSelectEndpoint?: (
    deviceInstanceId: string,
    portId: string,
    face: 'front' | 'rear'
  ) => void;
}

interface DeviceOption {
  rack: RackModel;
  device: DeviceInstance;
  displayName: string;
}

const TRACE_STATUS_META: Record<
  CircuitTraceStatus,
  { tr: string; en: string; badgeClass: string; icon: React.ReactNode }
> = {
  complete: {
    tr: 'Tam Devre',
    en: 'Complete',
    badgeClass: 'bg-emerald-950/90 text-emerald-300 border-emerald-700',
    icon: <CheckCircle2 className="h-4 w-4 text-emerald-400" />,
  },
  open: {
    tr: 'Açık Uç',
    en: 'Open End',
    badgeClass: 'bg-amber-950/90 text-amber-300 border-amber-700',
    icon: <AlertTriangle className="h-4 w-4 text-amber-400" />,
  },
  cycle: {
    tr: 'Döngü Algılandı',
    en: 'Cycle Detected',
    badgeClass: 'bg-rose-950/90 text-rose-300 border-rose-700',
    icon: <XCircle className="h-4 w-4 text-rose-400" />,
  },
  broken: {
    tr: 'Kopuk / Hatalı',
    en: 'Broken / Invalid',
    badgeClass: 'bg-rose-950/90 text-rose-300 border-rose-700',
    icon: <XCircle className="h-4 w-4 text-rose-400" />,
  },
  'not-found': {
    tr: 'Bağlantı Yok',
    en: 'Not Connected',
    badgeClass: 'bg-gray-900 text-[var(--text-muted)] border-[var(--border-color)]',
    icon: <Activity className="h-4 w-4 text-[var(--text-muted)]" />,
  },
};

function encodePortChoice(face: 'front' | 'rear', portId: string): string {
  return `${face}:${portId}`;
}

function decodePortChoice(value: string): { face: 'front' | 'rear'; portId: string } {
  const idx = value.indexOf(':');
  if (idx === -1) return { face: 'front', portId: value };
  const rawFace = value.slice(0, idx);
  return {
    face: rawFace === 'rear' ? 'rear' : 'front',
    portId: value.slice(idx + 1),
  };
}

export const MobilePortTrace: React.FC<MobilePortTraceProps> = ({
  selectedDeviceId,
  selectedPortId,
  selectedFace,
  onSelectEndpoint,
}) => {
  const { t } = useI18n();
  const project = useProjectStore((s) => s.project);
  const [searchQuery, setSearchQuery] = useState('');

  const allDevices = useMemo<DeviceOption[]>(() => {
    const list: DeviceOption[] = [];
    for (const rack of project.racks) {
      for (const device of rack.devices) {
        const cat = resolveDeviceCatalogItem(project, device.catalogId);
        list.push({
          rack,
          device,
          displayName: getDeviceDisplayName(device, cat),
        });
      }
    }
    return list;
  }, [project]);

  const filteredDevices = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return allDevices;
    return allDevices.filter(({ rack, device, displayName }) =>
      [
        displayName,
        device.instanceId,
        device.catalogId,
        device.assetTag ?? '',
        device.hostname ?? '',
        rack.name,
      ].some((field) => field.toLowerCase().includes(q))
    );
  }, [allDevices, searchQuery]);

  const [deviceId, setDeviceId] = useState<string>(
    selectedDeviceId ?? allDevices[0]?.device.instanceId ?? ''
  );
  const [portChoice, setPortChoice] = useState<string>(
    selectedPortId ? encodePortChoice(selectedFace ?? 'front', selectedPortId) : ''
  );

  useEffect(() => {
    if (selectedDeviceId) {
      setDeviceId(selectedDeviceId);
    } else if (!allDevices.some((d) => d.device.instanceId === deviceId)) {
      setDeviceId(allDevices[0]?.device.instanceId ?? '');
    }
  }, [selectedDeviceId, allDevices, deviceId]);

  const activeDeviceOption = useMemo(
    () =>
      allDevices.find((d) => d.device.instanceId === deviceId) ??
      filteredDevices[0] ??
      allDevices[0],
    [allDevices, filteredDevices, deviceId]
  );

  const devicePorts = useMemo(() => {
    if (!activeDeviceOption) return [];
    const cat = resolveDeviceCatalogItem(project, activeDeviceOption.device.catalogId);
    return getDevicePortEntries(activeDeviceOption.device, cat, project.cables);
  }, [activeDeviceOption, project]);

  useEffect(() => {
    if (selectedPortId) {
      const matched = devicePorts.find(
        (p) => p.port.id === selectedPortId && (!selectedFace || p.face === selectedFace)
      );
      if (matched) {
        setPortChoice(encodePortChoice(matched.face, matched.port.id));
        return;
      }
      setPortChoice(encodePortChoice(selectedFace ?? 'front', selectedPortId));
      return;
    }

    const currentDecoded = decodePortChoice(portChoice);
    const stillExists = devicePorts.some(
      (p) => p.port.id === currentDecoded.portId && p.face === currentDecoded.face
    );
    if (!stillExists) {
      const preferred = devicePorts.find((p) => p.cable !== undefined) ?? devicePorts[0];
      setPortChoice(preferred ? encodePortChoice(preferred.face, preferred.port.id) : '');
    }
  }, [selectedPortId, selectedFace, devicePorts, portChoice]);

  const activeEndpoint = useMemo<CableEndpoint | null>(() => {
    if (!activeDeviceOption || !portChoice) return null;
    const { face, portId } = decodePortChoice(portChoice);
    if (!portId) return null;
    return {
      rackId: activeDeviceOption.rack.id,
      deviceInstanceId: activeDeviceOption.device.instanceId,
      portId,
      face,
    };
  }, [activeDeviceOption, portChoice]);

  const traceResult = useMemo(() => {
    if (!activeEndpoint) return null;
    return traceCircuitFromPort(
      project,
      activeEndpoint,
      (id) => resolveDeviceCatalogItem(project, id) ?? getCatalogItem(id)
    );
  }, [project, activeEndpoint]);

  const resolveEndpointLabel = (ep: CableEndpoint): { deviceName: string; portName: string; rackName: string } => {
    const rack = project.racks.find((r) => r.id === ep.rackId);
    const dev = rack?.devices.find((d) => d.instanceId === ep.deviceInstanceId);
    const cat = dev ? resolveDeviceCatalogItem(project, dev.catalogId) : undefined;
    const port = [...(cat?.ports ?? []), ...(cat?.rearPorts ?? [])].find((p) => p.id === ep.portId);
    return {
      deviceName: dev ? getDeviceDisplayName(dev, cat) : ep.deviceInstanceId,
      portName: port?.name ?? ep.portId,
      rackName: rack?.name ?? ep.rackId,
    };
  };

  const resolvePassThroughLabel = (hop: CircuitPassThroughHop) => {
    const rack = project.racks.find((r) => r.id === hop.rackId);
    const dev = rack?.devices.find((d) => d.instanceId === hop.deviceInstanceId);
    const cat = dev
      ? resolveDeviceCatalogItem(project, dev.catalogId)
      : getCatalogItem(hop.catalogId);
    const allPorts = [...(cat?.ports ?? []), ...(cat?.rearPorts ?? [])];
    const fromPort = allPorts.find((p) => p.id === hop.fromPortId)?.name ?? hop.fromPortId;
    const toPort = allPorts.find((p) => p.id === hop.toPortId)?.name ?? hop.toPortId;
    return {
      deviceName: dev ? getDeviceDisplayName(dev, cat) : hop.deviceInstanceId,
      rackName: rack?.name ?? hop.rackId,
      fromPort,
      toPort,
    };
  };

  const connectedQuickPorts = devicePorts.filter((p) => p.cable !== undefined);

  const handleDeviceChange = (nextDeviceId: string) => {
    setDeviceId(nextDeviceId);
    const option = allDevices.find((d) => d.device.instanceId === nextDeviceId);
    if (!option) return;
    const cat = resolveDeviceCatalogItem(project, option.device.catalogId);
    const ports = getDevicePortEntries(option.device, cat, project.cables);
    const firstPort = ports.find((p) => p.cable !== undefined) ?? ports[0];
    if (firstPort) {
      setPortChoice(encodePortChoice(firstPort.face, firstPort.port.id));
      onSelectEndpoint?.(nextDeviceId, firstPort.port.id, firstPort.face);
    } else {
      setPortChoice('');
    }
  };

  const handlePortChange = (nextChoice: string) => {
    setPortChoice(nextChoice);
    if (activeDeviceOption && nextChoice) {
      const { face, portId } = decodePortChoice(nextChoice);
      onSelectEndpoint?.(activeDeviceOption.device.instanceId, portId, face);
    }
  };

  const statusMeta = traceResult ? TRACE_STATUS_META[traceResult.status] : null;

  return (
    <section aria-label={t('Port devre izleme', 'Port circuit trace')} className="space-y-3">
      {/* Searchable Device & Port Picker */}
      <div className="rounded-xl border border-[var(--border-color)] bg-[var(--bg-surface)] p-3 space-y-2.5">
        <div className="relative">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]"
            aria-hidden="true"
          />
          <input
            type="search"
            aria-label={t('Cihaz veya etiket ara', 'Search device or tag')}
            placeholder={t('Cihaz adı, hostname veya varlık etiketi ara...', 'Search device name, hostname, or asset tag...')}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full min-h-[44px] rounded-lg border border-[var(--border-color)] bg-[var(--bg-inset)] pl-9 pr-3 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[#049fd9] focus:outline-none"
          />
        </div>

        <div className="space-y-1">
          <label htmlFor="trace-device-select" className="block text-xs font-medium text-[var(--text-muted)]">
            {t('Cihaz', 'Device')}
          </label>
          <select
            id="trace-device-select"
            aria-label={t('İzlenecek cihaz', 'Device to trace')}
            value={activeDeviceOption?.device.instanceId ?? ''}
            onChange={(e) => handleDeviceChange(e.target.value)}
            className="w-full min-h-[44px] rounded-lg border border-[var(--border-color)] bg-[var(--bg-inset)] px-3 text-sm text-[var(--text-primary)] focus:border-[#049fd9] focus:outline-none"
          >
            {filteredDevices.length === 0 ? (
              <option value="">{t('Eşleşen cihaz yok', 'No matching devices')}</option>
            ) : (
              filteredDevices.map(({ rack, device, displayName }) => (
                <option key={device.instanceId} value={device.instanceId}>
                  [{rack.name}] {displayName} (U{device.startU})
                </option>
              ))
            )}
          </select>
        </div>

        <div className="space-y-1">
          <label htmlFor="trace-port-select" className="block text-xs font-medium text-[var(--text-muted)]">
            Port
          </label>
          <select
            id="trace-port-select"
            aria-label={t('İzlenecek port', 'Port to trace')}
            value={portChoice}
            onChange={(e) => handlePortChange(e.target.value)}
            disabled={devicePorts.length === 0}
            className="w-full min-h-[44px] rounded-lg border border-[var(--border-color)] bg-[var(--bg-inset)] px-3 text-sm text-[var(--text-primary)] focus:border-[#049fd9] focus:outline-none disabled:opacity-50"
          >
            {devicePorts.length === 0 ? (
              <option value="">{t('Tanımlı port yok', 'No ports defined')}</option>
            ) : (
              devicePorts.map(({ port, face, cable }) => {
                const value = encodePortChoice(face, port.id);
                return (
                  <option key={value} value={value}>
                    {port.name} ({port.type.toUpperCase()}
                    {face === 'rear' ? ` · ${t('Arka', 'Rear')}` : ''}) {cable ? `● ${t('Bağlı', 'Connected')}` : `○ ${t('Boş', 'Free')}`}
                  </option>
                );
              })
            )}
          </select>
        </div>

        {connectedQuickPorts.length > 0 && (
          <div className="space-y-1">
            <span className="block text-xs font-medium text-[var(--text-muted)]">{t('Bağlı Portlar', 'Connected Ports')}</span>
            <div className="flex flex-wrap gap-1.5">
              {connectedQuickPorts.slice(0, 8).map(({ port, face }) => {
                const val = encodePortChoice(face, port.id);
                const selected = val === portChoice;
                return (
                  <button
                    key={val}
                    type="button"
                    onClick={() => handlePortChange(val)}
                    className={`min-h-[44px] rounded-lg border px-2.5 font-mono text-xs font-medium transition ${
                      selected
                        ? 'border-[#049fd9] bg-[var(--accent)]/20 text-[var(--accent)]'
                        : 'border-[var(--border-color)] bg-[var(--bg-inset)] text-[var(--text-muted)]'
                    }`}
                  >
                    {port.name}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Trace Result Card */}
      {!traceResult || !statusMeta ? (
        <div className="rounded-xl border border-dashed border-[var(--border-color)] bg-[var(--bg-surface)]/70 p-6 text-center text-sm text-[var(--text-muted)]">
          {t('Devre izlemek için bir cihaz ve port seçin.', 'Select a device and port to trace the circuit.')}
        </div>
      ) : (
        <div className="rounded-xl border border-[var(--border-color)] bg-[var(--bg-surface)] p-3 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-color)] pb-2.5">
            <span
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-semibold ${statusMeta.badgeClass}`}
            >
              {statusMeta.icon}
              <span>{t(statusMeta.tr, statusMeta.en)}</span>
            </span>

            <div className="flex flex-wrap items-center gap-2 font-mono text-xs text-[var(--text-muted)]">
              <span>{traceResult.hops.length} {t('adım', 'hops')}</span>
              <span className="text-gray-600">·</span>
              <span className="font-bold text-[var(--text-primary)]">{traceResult.totalLengthMeters} m</span>
              {traceResult.isInterRack && (
                <span className="rounded bg-sky-950 px-2 py-0.5 text-xs font-semibold text-sky-300 border border-sky-700/60">
                  {t('Kabinler Arası', 'Inter-Rack')}
                </span>
              )}
            </div>
          </div>

          {traceResult.hops.length === 0 ? (
            <div className="rounded-lg border border-[var(--border-color)] bg-[var(--bg-inset)] p-3 text-sm text-[var(--text-muted)]">
              {traceResult.stops[0]?.message ?? t('Bu portta bağlı kablo bulunamadı.', 'No cable connected to this port.')}
            </div>
          ) : (
            <ol aria-label={t('Devre izleme adımları', 'Circuit trace steps')} className="space-y-2.5">
              {traceResult.hops.map((hop: CircuitHop, index: number) => {
                if (hop.type === 'cable') {
                  const cHop: CircuitCableHop = hop;
                  const fromInfo = resolveEndpointLabel(cHop.from);
                  const toInfo = resolveEndpointLabel(cHop.to);

                  return (
                    <li
                      key={`hop-cable-${cHop.cableId}-${index}`}
                      className="rounded-xl border border-[var(--border-color)] bg-[var(--bg-inset)] p-3 space-y-2"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 font-mono text-xs font-bold text-[var(--accent)]">
                          <Cable className="h-3.5 w-3.5" />
                          <span>Hop {index + 1}</span>
                        </span>
                        <div className="flex items-center gap-2 text-xs text-[var(--text-muted)]">
                          <span
                            className="inline-block h-3 w-3 rounded-full border border-white/30"
                            style={{ backgroundColor: cHop.cable.color }}
                            aria-hidden="true"
                          />
                          <span className="font-mono">{cHop.cable.color}</span>
                          <span className="rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 font-mono text-xs uppercase text-[var(--text-muted)]">
                            {cHop.cable.category}
                          </span>
                          <span className="font-mono font-bold text-[var(--text-primary)]">
                            {cHop.lengthMeters} m
                          </span>
                        </div>
                      </div>

                      <div className="space-y-1.5 text-sm">
                        <div className="rounded-lg bg-[var(--bg-surface)] px-2.5 py-2">
                          <div className="font-semibold text-[var(--text-primary)]">
                            {fromInfo.deviceName} · <span className="font-mono text-sky-300">{fromInfo.portName}</span>
                          </div>
                          <div className="text-xs text-[var(--text-muted)]">{fromInfo.rackName}</div>
                        </div>

                        <div className="flex items-center justify-center text-[var(--text-muted)]">
                          <ArrowDown className="h-4 w-4" aria-hidden="true" />
                        </div>

                        <div className="rounded-lg bg-[var(--bg-surface)] px-2.5 py-2">
                          <div className="font-semibold text-[var(--text-primary)]">
                            {toInfo.deviceName} · <span className="font-mono text-emerald-300">{toInfo.portName}</span>
                          </div>
                          <div className="text-xs text-[var(--text-muted)]">{toInfo.rackName}</div>
                        </div>
                      </div>
                    </li>
                  );
                }

                const pHop: CircuitPassThroughHop = hop;
                const pt = resolvePassThroughLabel(pHop);

                return (
                  <li
                    key={`hop-pt-${pHop.deviceInstanceId}-${index}`}
                    className="rounded-xl border border-amber-700/60 bg-amber-950/20 p-3 space-y-1.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 font-mono text-xs font-bold text-amber-300">
                        <Layers className="h-3.5 w-3.5" />
                        <span>Hop {index + 1} [pass-through]</span>
                      </span>
                      <span className="text-xs text-amber-200/80">{pt.rackName}</span>
                    </div>
                    <div className="text-sm font-semibold text-[var(--text-primary)]">{pt.deviceName}</div>
                    <div className="font-mono text-xs text-amber-200">
                      {pt.fromPort} ({pHop.fromFace}) → {pt.toPort} ({pHop.toFace})
                    </div>
                  </li>
                );
              })}
            </ol>
          )}

          {traceResult.stops.length > 0 && traceResult.status !== 'complete' && traceResult.hops.length > 0 && (
            <div className="space-y-1.5 pt-1">
              {traceResult.stops.map((stop, idx) => (
                <div
                  key={`${stop.code}-${idx}`}
                  className="rounded-lg border border-amber-800/60 bg-amber-950/30 px-3 py-2 text-xs text-amber-200"
                >
                  <span className="font-mono font-semibold">{stop.code}:</span> {stop.message}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
};
