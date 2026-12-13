import React, { useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronUp, Cpu, Route, Cable, Zap } from 'lucide-react';
import { useProjectStore } from '../../core/state/projectStore';
import { useSelectionStore } from '../../core/state/selectionStore';
import { calculateRackPowerBudget } from '../../core/domain';
import { getCatalogItem } from '../../core/catalog/catalogRegistry';
import type { DeviceCatalogItem } from '../../core/types';
import { useI18n } from '../i18n';
import type {
  CableRun,
  DeviceInstance,
  PortDefinition,
  ProjectV3,
  RackModel,
} from '../../core/persistence/schemas';

export interface MobileRackListProps {
  onTracePort: (deviceInstanceId: string, portId: string) => void;
  onPatchFromPort?: (
    rackId: string,
    deviceInstanceId: string,
    portId: string,
    face: 'front' | 'rear'
  ) => void;
  focusedDeviceId?: string | null;
}

export interface DevicePortEntry {
  port: PortDefinition;
  face: 'front' | 'rear';
  cable: CableRun | undefined;
}

type PortFilter = 'all' | 'occupied' | 'free';

export function resolveDeviceCatalogItem(
  project: ProjectV3,
  catalogId: string
): DeviceCatalogItem | undefined {
  return project.customCatalog?.[catalogId] ?? getCatalogItem(catalogId);
}

export function getDeviceDisplayName(
  device: DeviceInstance,
  catalogItem?: DeviceCatalogItem
): string {
  return (
    device.customLabel ||
    device.hostname ||
    device.name ||
    catalogItem?.name ||
    device.catalogId
  );
}

export function getDevicePortEntries(
  device: DeviceInstance,
  catalogItem: DeviceCatalogItem | undefined,
  cables: readonly CableRun[]
): DevicePortEntry[] {
  const entries: DevicePortEntry[] = [];
  const frontPorts = catalogItem?.ports ?? [];
  const rearPorts = catalogItem?.rearPorts ?? [];

  const findCable = (portId: string, face: 'front' | 'rear'): CableRun | undefined =>
    cables.find(
      (c) =>
        (c.from.deviceInstanceId === device.instanceId &&
          c.from.portId === portId &&
          c.from.face === face) ||
        (c.to.deviceInstanceId === device.instanceId &&
          c.to.portId === portId &&
          c.to.face === face)
    );

  for (const port of frontPorts) {
    const face = port.facing ?? 'front';
    entries.push({ port, face, cable: findCable(port.id, face) });
  }
  for (const port of rearPorts) {
    const face = port.facing ?? 'rear';
    entries.push({ port, face, cable: findCable(port.id, face) });
  }

  return entries;
}

function getPeerEndpointSummary(
  project: ProjectV3,
  cable: CableRun,
  deviceInstanceId: string,
  portId: string,
  face: 'front' | 'rear'
): string {
  const isFrom =
    cable.from.deviceInstanceId === deviceInstanceId &&
    cable.from.portId === portId &&
    cable.from.face === face;
  const peer = isFrom ? cable.to : cable.from;
  const peerRack = project.racks.find((r) => r.id === peer.rackId);
  const peerDevice = peerRack?.devices.find((d) => d.instanceId === peer.deviceInstanceId);
  const peerCatalog = peerDevice
    ? resolveDeviceCatalogItem(project, peerDevice.catalogId)
    : undefined;
  const peerDevLabel = peerDevice
    ? getDeviceDisplayName(peerDevice, peerCatalog)
    : peer.deviceInstanceId;
  const peerPort = [...(peerCatalog?.ports ?? []), ...(peerCatalog?.rearPorts ?? [])].find(
    (p) => p.id === peer.portId
  );
  return `${peerDevLabel} · ${peerPort?.name ?? peer.portId}`;
}

function countUsedRackU(rack: RackModel): number {
  const occupiedSlots = new Set<number>();
  for (const dev of rack.devices) {
    const topU = Math.min(rack.totalU, dev.startU + dev.uHeight - 1);
    for (let u = Math.max(1, dev.startU); u <= topU; u++) {
      occupiedSlots.add(u);
    }
  }
  return occupiedSlots.size;
}

export const MobileRackList: React.FC<MobileRackListProps> = ({
  onTracePort,
  onPatchFromPort,
  focusedDeviceId,
}) => {
  const { t } = useI18n();
  const project = useProjectStore((s) => s.project);
  const setActiveRack = useProjectStore((s) => s.setActiveRack);
  const selectEntity = useSelectionStore((s) => s.select);
  const setSelectionRack = useSelectionStore((s) => s.setActiveRack);

  const [expandedDeviceId, setExpandedDeviceId] = useState<string | null>(
    focusedDeviceId ?? null
  );
  const [portFilter, setPortFilter] = useState<PortFilter>('all');

  useEffect(() => {
    if (focusedDeviceId) {
      setExpandedDeviceId(focusedDeviceId);
    }
  }, [focusedDeviceId]);

  const activeRack = useMemo<RackModel | undefined>(
    () => project.racks.find((r) => r.id === project.activeRackId) ?? project.racks[0],
    [project.racks, project.activeRackId]
  );

  const powerBudget = useMemo(() => {
    if (!activeRack) return null;
    return calculateRackPowerBudget(
      activeRack,
      (id) => resolveDeviceCatalogItem(project, id),
      { cables: project.cables }
    );
  }, [activeRack, project]);

  const sortedDevices = useMemo(() => {
    if (!activeRack) return [];
    return [...activeRack.devices].sort((a, b) => {
      const aTop = a.startU + a.uHeight - 1;
      const bTop = b.startU + b.uHeight - 1;
      if (bTop !== aTop) return bTop - aTop;
      if (a.face !== b.face) return a.face === 'front' ? -1 : 1;
      return a.instanceId.localeCompare(b.instanceId);
    });
  }, [activeRack]);

  if (!activeRack || !powerBudget) {
    return (
      <div className="rounded-xl border border-[var(--border-color)] bg-[var(--bg-surface)] p-4 text-sm text-[var(--text-muted)]">
        {t('Projede görüntülenecek kabin bulunamadı.', 'No rack found in this project.')}
      </div>
    );
  }

  const usedU = countUsedRackU(activeRack);
  const statusStyles: Record<'ok' | 'warn' | 'critical', string> = {
    ok: 'bg-emerald-950/80 text-emerald-300 border-emerald-700/70',
    warn: 'bg-amber-950/80 text-amber-300 border-amber-700/70',
    critical: 'bg-rose-950/80 text-rose-300 border-rose-700/70',
  };

  const handleRackChange = (nextRackId: string) => {
    setActiveRack(nextRackId);
    setSelectionRack(nextRackId);
    setExpandedDeviceId(null);
  };

  const handleToggleDevice = (instanceId: string) => {
    setExpandedDeviceId((prev) => {
      const next = prev === instanceId ? null : instanceId;
      if (next) {
        selectEntity('device', next);
      }
      return next;
    });
    setPortFilter('all');
  };

  return (
    <section aria-label={t('Kabin ve cihaz listesi', 'Rack and device list')} className="space-y-3">
      {/* Rack Selector & Power / U Summary */}
      <div className="rounded-xl border border-[var(--border-color)] bg-[var(--bg-surface)] p-3 space-y-3">
        <div className="space-y-1.5">
          <label
            htmlFor="mobile-rack-select"
            className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]"
          >
            {t('Aktif Kabin', 'Active Rack')}
          </label>
          <select
            id="mobile-rack-select"
            aria-label={t('Kabin seçimi', 'Select rack')}
            value={activeRack.id}
            onChange={(e) => handleRackChange(e.target.value)}
            className="w-full min-h-[44px] rounded-lg border border-[var(--border-color)] bg-[var(--bg-inset)] px-3 py-2 text-sm font-medium text-[var(--text-primary)] focus:border-[#049fd9] focus:outline-none"
          >
            {project.racks.map((rack) => (
              <option key={rack.id} value={rack.id}>
                {rack.name} ({rack.totalU}U · {rack.devices.length} {t('cihaz', 'devices')})
              </option>
            ))}
          </select>
        </div>

        <div className="grid grid-cols-3 gap-2 text-xs">
          <div className="rounded-lg border border-[var(--border-color)] bg-[var(--bg-inset)] p-2.5">
            <div className="text-xs text-[var(--text-muted)]">{t('U Doluluk', 'U Occupancy')}</div>
            <div className="mt-0.5 font-mono text-sm font-bold text-[var(--text-primary)]">
              {usedU} / {activeRack.totalU}U
            </div>
          </div>
          <div className="rounded-lg border border-[var(--border-color)] bg-[var(--bg-inset)] p-2.5">
            <div className="flex items-center gap-1 text-xs text-[var(--text-muted)]">
              <Zap className="h-3 w-3 text-amber-400" />
              <span>{t('Toplam Güç', 'Total Power')}</span>
            </div>
            <div className="mt-0.5 font-mono text-sm font-bold text-[var(--text-primary)]">
              {powerBudget.totalWatts} W
            </div>
          </div>
          <div className="rounded-lg border border-[var(--border-color)] bg-[var(--bg-inset)] p-2.5">
            <div className="text-xs text-[var(--text-muted)]">{t('Akım / Isı', 'Current / Heat')}</div>
            <div className="mt-0.5 font-mono text-xs font-semibold text-sky-300">
              {powerBudget.totalAmps}A · {Math.round(powerBudget.totalBtuPerHour)} BTU
            </div>
          </div>
        </div>

        {powerBudget.pduCount > 0 && (
          <div
            className={`flex items-center justify-between rounded-lg border px-3 py-2 text-xs font-medium ${statusStyles[powerBudget.status]}`}
          >
            <span>{t('PDU Yükü', 'PDU Load')} ({powerBudget.pduCount} PDU)</span>
            <span className="font-mono font-bold">
              {t(`%${powerBudget.pduUtilizationPct ?? 0}`, `${powerBudget.pduUtilizationPct ?? 0}%`)} ({powerBudget.pduCapacityWatts} W)
            </span>
          </div>
        )}
      </div>

      {/* Top-to-Bottom Device List */}
      {sortedDevices.length === 0 ? (
        <div className="rounded-xl border border-dashed border-[var(--border-color)] bg-[var(--bg-surface)]/70 p-6 text-center text-sm text-[var(--text-muted)]">
          {t('Bu kabinde henüz cihaz bulunmuyor.', 'No devices mounted in this rack yet.')}
        </div>
      ) : (
        <ul className="space-y-2.5" aria-label={t('Kabin cihazları', 'Rack devices')}>
          {sortedDevices.map((device) => {
            const catalogItem = resolveDeviceCatalogItem(project, device.catalogId);
            const displayName = getDeviceDisplayName(device, catalogItem);
            const topU = device.startU + device.uHeight - 1;
            const uLabel =
              device.uHeight > 1 ? `U${topU}–U${device.startU}` : `U${device.startU}`;
            const portEntries = getDevicePortEntries(device, catalogItem, project.cables);
            const occupiedPorts = portEntries.filter((entry) => entry.cable !== undefined).length;
            const devicePower =
              powerBudget.devices.find((d) => d.instanceId === device.instanceId)?.watts ??
              device.powerWatts ??
              catalogItem?.powerWatts ??
              0;
            const isExpanded = expandedDeviceId === device.instanceId;

            const filteredPorts = portEntries.filter((entry) => {
              if (portFilter === 'occupied') return entry.cable !== undefined;
              if (portFilter === 'free') return entry.cable === undefined;
              return true;
            });

            return (
              <li
                key={device.instanceId}
                className={`rounded-xl border transition ${
                  isExpanded
                    ? 'border-[#049fd9] bg-[var(--bg-surface)]'
                    : 'border-[var(--border-color)] bg-[var(--bg-surface)]'
                }`}
              >
                <button
                  type="button"
                  aria-expanded={isExpanded}
                  onClick={() => handleToggleDevice(device.instanceId)}
                  className="flex w-full min-h-[56px] items-center justify-between gap-3 px-3 py-3 text-left focus:outline-none focus:ring-2 focus:ring-[#049fd9] rounded-xl"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span className="shrink-0 rounded-md border border-[var(--border-color)] bg-[var(--bg-inset)] px-2 py-1 font-mono text-xs font-bold text-[var(--accent)]">
                      {uLabel}
                    </span>
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-sm font-semibold text-[var(--text-primary)]">
                          {displayName}
                        </span>
                        {device.face === 'rear' && (
                          <span className="shrink-0 rounded bg-slate-800 px-1.5 py-0.5 text-xs font-medium text-slate-300">
                            {t('Arka', 'Rear')}
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[var(--text-muted)]">
                        <span className="inline-flex items-center gap-1 font-mono">
                          <Cpu className="h-3 w-3 text-[var(--text-muted)]" />
                          {occupiedPorts}/{portEntries.length} port
                        </span>
                        <span className="font-mono text-amber-300">{devicePower} W</span>
                        {device.assetTag && (
                          <span className="font-mono text-[var(--text-muted)]">#{device.assetTag}</span>
                        )}
                      </div>
                    </div>
                  </div>
                  <span className="shrink-0 text-[var(--text-muted)]">
                    {isExpanded ? (
                      <ChevronUp className="h-5 w-5" />
                    ) : (
                      <ChevronDown className="h-5 w-5" />
                    )}
                  </span>
                </button>

                {isExpanded && (
                  <div className="border-t border-[var(--border-color)] px-3 pb-3 pt-2.5 space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-[var(--text-muted)]">
                        {t('Portlar', 'Ports')} ({filteredPorts.length}/{portEntries.length})
                      </span>
                      {portEntries.length > 0 && (
                        <div className="flex items-center gap-1" role="group" aria-label={t('Port filtresi', 'Port filter')}>
                          {(['all', 'occupied', 'free'] as const).map((filterKey) => {
                            const labelMap: Record<PortFilter, string> = {
                              all: t('Tümü', 'All'),
                              occupied: t('Dolu', 'Occupied'),
                              free: t('Boş', 'Free'),
                            };
                            const active = portFilter === filterKey;
                            return (
                              <button
                                key={filterKey}
                                type="button"
                                aria-pressed={active}
                                onClick={() => setPortFilter(filterKey)}
                                className={`min-h-[44px] rounded-lg px-2.5 text-xs font-medium transition ${
                                  active
                                    ? 'bg-[var(--accent)] text-[var(--text-primary)]'
                                    : 'bg-[var(--bg-inset)] text-[var(--text-muted)] border border-[var(--border-color)]'
                                }`}
                              >
                                {labelMap[filterKey]}
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>

                    {filteredPorts.length === 0 ? (
                      <div className="rounded-lg bg-[var(--bg-inset)] p-3 text-xs text-[var(--text-muted)]">
                        {portEntries.length === 0
                          ? t('Bu cihazda tanımlı port bulunmuyor.', 'No ports defined on this device.')
                          : t('Seçili filtreye uygun port yok.', 'No ports match the selected filter.')}
                      </div>
                    ) : (
                      <ul className="space-y-2" aria-label={t(`${displayName} portları`, `${displayName} ports`)}>
                        {filteredPorts.map(({ port, face, cable }) => {
                          const isOccupied = cable !== undefined;
                          const peerText = cable
                            ? getPeerEndpointSummary(
                                project,
                                cable,
                                device.instanceId,
                                port.id,
                                face
                              )
                            : null;

                          return (
                            <li
                              key={`${face}-${port.id}`}
                              className="flex flex-col gap-2 rounded-lg border border-[var(--border-color)] bg-[var(--bg-inset)] p-2.5 sm:flex-row sm:items-center sm:justify-between"
                            >
                              <div className="min-w-0 space-y-0.5">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="font-mono text-xs font-bold text-[var(--text-primary)]">
                                    {port.name}
                                  </span>
                                  <span className="rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 font-mono text-xs text-[var(--text-muted)]">
                                    {port.type.toUpperCase()}
                                  </span>
                                  {port.speed && (
                                    <span className="font-mono text-xs text-sky-300">
                                      {port.speed}
                                    </span>
                                  )}
                                  {face === 'rear' && (
                                    <span className="rounded bg-slate-800 px-1.5 py-0.5 text-xs text-slate-300">
                                      {t('Arka', 'Rear')}
                                    </span>
                                  )}
                                  <span
                                    className={`rounded px-1.5 py-0.5 text-xs font-semibold ${
                                      isOccupied
                                        ? 'bg-emerald-950 text-emerald-300 border border-emerald-700/60'
                                        : 'bg-gray-800 text-[var(--text-muted)] border border-[var(--border-color)]'
                                    }`}
                                  >
                                    {isOccupied ? t('Dolu', 'Occupied') : t('Boş', 'Free')}
                                  </span>
                                </div>
                                {cable && peerText && (
                                  <div className="flex items-center gap-1.5 text-xs text-[var(--text-muted)]">
                                    <span
                                      className="inline-block h-2.5 w-2.5 shrink-0 rounded-full border border-white/30"
                                      style={{ backgroundColor: cable.color }}
                                      aria-hidden="true"
                                    />
                                    <span className="truncate">{peerText}</span>
                                  </div>
                                )}
                              </div>

                              <div className="flex shrink-0 items-center gap-2">
                                <button
                                  type="button"
                                  aria-label={t(`Portu izle: ${displayName} ${port.name}`, `Trace port: ${displayName} ${port.name}`)}
                                  onClick={() => onTracePort(device.instanceId, port.id)}
                                  className="inline-flex min-h-[44px] min-w-[44px] flex-1 items-center justify-center gap-1.5 rounded-lg border border-[#049fd9]/60 bg-[var(--accent)]/15 px-3 text-xs font-semibold text-[var(--accent)] active:bg-[var(--accent)]/30 sm:flex-initial"
                                >
                                  <Route className="h-4 w-4" />
                                  <span>{t('İzle', 'Trace')}</span>
                                </button>
                                {!isOccupied && onPatchFromPort && (
                                  <button
                                    type="button"
                                    aria-label={t(`Yama başlat: ${displayName} ${port.name}`, `Start patch: ${displayName} ${port.name}`)}
                                    onClick={() =>
                                      onPatchFromPort(activeRack.id, device.instanceId, port.id, face)
                                    }
                                    className="inline-flex min-h-[44px] min-w-[44px] flex-1 items-center justify-center gap-1.5 rounded-lg border border-emerald-600/60 bg-emerald-950/60 px-3 text-xs font-semibold text-emerald-300 active:bg-emerald-900/60 sm:flex-initial"
                                  >
                                    <Cable className="h-4 w-4" />
                                    <span>{t('Yama', 'Patch')}</span>
                                  </button>
                                )}
                              </div>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
};
