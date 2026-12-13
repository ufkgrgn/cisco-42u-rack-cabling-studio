import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Cable,
  CheckCircle2,
  ClipboardCheck,
  XCircle,
} from 'lucide-react';
import {cableNumbering} from '../../core/domain/cableLabels';
import { useProjectStore } from '../../core/state/projectStore';
import { useHistoryStore } from '../../core/state/historyStore';
import { AddCableCommand } from '../../core/history/commands/AddCableCommand';
import { validatePortConnection } from '../../core/domain';
import type { PortEndpointContext, PortValidationResult } from '../../core/domain';
import {
  ObservationRecordSchema,
  RecordIdSchema,
} from '../../core/persistence/schemas';
import type { CableRoutingStyle } from '../../core/types';
import type {
  CableEndpoint,
  CableRun,
  DeviceInstance,
  RackModel,
} from '../../core/persistence/schemas';
import {
  getDeviceDisplayName,
  getDevicePortEntries,
  resolveDeviceCatalogItem,
} from './MobileRackList';
import { tx, useI18n } from '../i18n';

export type FieldObservationStatus = 'verified' | 'mismatch' | 'damaged';

export interface MobileQuickPatchProps {
  initialSource?: {
    rackId: string;
    deviceInstanceId: string;
    portId: string;
    face: 'front' | 'rear';
  } | null;
}

const CABLE_COLOR_PRESETS: ReadonlyArray<{ tr: string; en: string; value: string }> = [
  { tr: 'Mavi', en: 'Blue', value: '#2563eb' },
  { tr: 'Yeşil', en: 'Green', value: '#10b981' },
  { tr: 'Sarı (Fiber)', en: 'Yellow (Fiber)', value: '#facc15' },
  { tr: 'Turkuaz (Uplink)', en: 'Cyan (Uplink)', value: '#00d2ff' },
  { tr: 'Mor (Trunk)', en: 'Purple (Trunk)', value: '#7c3aed' },
  { tr: 'Kırmızı', en: 'Red', value: '#ef4444' },
  { tr: 'Siyah (Güç)', en: 'Black (Power)', value: '#1f2937' },
];

const OBSERVATION_STATUS_OPTIONS: ReadonlyArray<{
  value: FieldObservationStatus;
  tr: string;
  en: string;
  badgeClass: string;
}> = [
  {
    value: 'verified',
    tr: 'Doğrulandı',
    en: 'Verified',
    badgeClass: 'bg-emerald-950/90 text-emerald-300 border-emerald-700',
  },
  {
    value: 'mismatch',
    tr: 'Uyuşmazlık',
    en: 'Mismatch',
    badgeClass: 'bg-amber-950/90 text-amber-300 border-amber-700',
  },
  {
    value: 'damaged',
    tr: 'Hasarlı',
    en: 'Damaged',
    badgeClass: 'bg-rose-950/90 text-rose-300 border-rose-700',
  },
];

function encodePort(face: 'front' | 'rear', portId: string): string {
  return `${face}:${portId}`;
}

function decodePort(encoded: string): { face: 'front' | 'rear'; portId: string } {
  const idx = encoded.indexOf(':');
  if (idx === -1) return { face: 'front', portId: encoded };
  return {
    face: encoded.slice(0, idx) === 'rear' ? 'rear' : 'front',
    portId: encoded.slice(idx + 1),
  };
}

export const MobileQuickPatch: React.FC<MobileQuickPatchProps> = ({ initialSource }) => {
  const { t } = useI18n();
  const project = useProjectStore((s) => s.project);
  const executeCommand = useHistoryStore((s) => s.executeCommand);

  const defaultRackId = initialSource?.rackId ?? project.activeRackId ?? project.racks[0]?.id ?? '';

  // Step 1: Source state
  const [srcRackId, setSrcRackId] = useState<string>(defaultRackId);
  const [srcDeviceId, setSrcDeviceId] = useState<string>(initialSource?.deviceInstanceId ?? '');
  const [srcPortChoice, setSrcPortChoice] = useState<string>(
    initialSource ? encodePort(initialSource.face, initialSource.portId) : ''
  );

  // Step 2: Target state
  const [tgtRackId, setTgtRackId] = useState<string>(defaultRackId);
  const [tgtDeviceId, setTgtDeviceId] = useState<string>('');
  const [tgtPortChoice, setTgtPortChoice] = useState<string>('');
  const [cableColor, setCableColor] = useState<string>('#2563eb');
  const [routingStyle, setRoutingStyle] = useState<CableRoutingStyle>('structured');
  const [lengthInput, setLengthInput] = useState<string>('1.5');
  const [patchFeedback, setPatchFeedback] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);

  // Observation state
  const allDevices = useMemo<Array<{ rack: RackModel; device: DeviceInstance; label: string }>>(() => {
    const out: Array<{ rack: RackModel; device: DeviceInstance; label: string }> = [];
    for (const rack of project.racks) {
      for (const device of rack.devices) {
        const cat = resolveDeviceCatalogItem(project, device.catalogId);
        out.push({
          rack,
          device,
          label: getDeviceDisplayName(device, cat),
        });
      }
    }
    return out;
  }, [project]);

  const [obsDeviceId, setObsDeviceId] = useState<string>(
    initialSource?.deviceInstanceId ?? allDevices[0]?.device.instanceId ?? ''
  );
  const [obsStatus, setObsStatus] = useState<FieldObservationStatus>('verified');
  const [obsNote, setObsNote] = useState<string>('');
  const [obsFeedback, setObsFeedback] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);

  useEffect(() => {
    if (initialSource) {
      setSrcRackId(initialSource.rackId);
      setSrcDeviceId(initialSource.deviceInstanceId);
      setSrcPortChoice(encodePort(initialSource.face, initialSource.portId));
      setObsDeviceId(initialSource.deviceInstanceId);
    }
  }, [initialSource]);

  const srcRack = useMemo(
    () => project.racks.find((r) => r.id === srcRackId) ?? project.racks[0],
    [project.racks, srcRackId]
  );
  const tgtRack = useMemo(
    () => project.racks.find((r) => r.id === tgtRackId) ?? project.racks[0],
    [project.racks, tgtRackId]
  );

  // Keep source device valid
  useEffect(() => {
    if (!srcRack) return;
    if (!srcRack.devices.some((d) => d.instanceId === srcDeviceId)) {
      setSrcDeviceId(srcRack.devices[0]?.instanceId ?? '');
      setSrcPortChoice('');
    }
  }, [srcRack, srcDeviceId]);

  // Keep target device valid
  useEffect(() => {
    if (!tgtRack) return;
    if (!tgtRack.devices.some((d) => d.instanceId === tgtDeviceId)) {
      const fallback =
        tgtRack.devices.find((d) => d.instanceId !== srcDeviceId) ?? tgtRack.devices[0];
      setTgtDeviceId(fallback?.instanceId ?? '');
      setTgtPortChoice('');
    }
  }, [tgtRack, tgtDeviceId, srcDeviceId]);

  // Keep observation device valid
  useEffect(() => {
    if (!allDevices.some((d) => d.device.instanceId === obsDeviceId)) {
      setObsDeviceId(allDevices[0]?.device.instanceId ?? '');
    }
  }, [allDevices, obsDeviceId]);

  const srcDevice = srcRack?.devices.find((d) => d.instanceId === srcDeviceId);
  const tgtDevice = tgtRack?.devices.find((d) => d.instanceId === tgtDeviceId);

  const srcCatalog = srcDevice ? resolveDeviceCatalogItem(project, srcDevice.catalogId) : undefined;
  const tgtCatalog = tgtDevice ? resolveDeviceCatalogItem(project, tgtDevice.catalogId) : undefined;

  const srcFreePorts = useMemo(() => {
    if (!srcDevice) return [];
    return getDevicePortEntries(srcDevice, srcCatalog, project.cables).filter(
      (entry) => entry.cable === undefined
    );
  }, [srcDevice, srcCatalog, project.cables]);

  const tgtFreePorts = useMemo(() => {
    if (!tgtDevice) return [];
    return getDevicePortEntries(tgtDevice, tgtCatalog, project.cables).filter(
      (entry) => entry.cable === undefined
    );
  }, [tgtDevice, tgtCatalog, project.cables]);

  useEffect(() => {
    if (srcFreePorts.length === 0) {
      if (srcPortChoice !== '') setSrcPortChoice('');
      return;
    }
    const decoded = decodePort(srcPortChoice);
    if (!srcFreePorts.some((p) => p.port.id === decoded.portId && p.face === decoded.face)) {
      const first = srcFreePorts[0]!;
      setSrcPortChoice(encodePort(first.face, first.port.id));
    }
  }, [srcFreePorts, srcPortChoice]);

  useEffect(() => {
    if (tgtFreePorts.length === 0) {
      if (tgtPortChoice !== '') setTgtPortChoice('');
      return;
    }
    const decoded = decodePort(tgtPortChoice);
    if (!tgtFreePorts.some((p) => p.port.id === decoded.portId && p.face === decoded.face)) {
      const first = tgtFreePorts[0]!;
      setTgtPortChoice(encodePort(first.face, first.port.id));
    }
  }, [tgtFreePorts, tgtPortChoice]);

  const validation = useMemo<PortValidationResult | null>(() => {
    if (!srcRack || !srcDevice || !srcPortChoice || !tgtRack || !tgtDevice || !tgtPortChoice) {
      return null;
    }

    const srcDecoded = decodePort(srcPortChoice);
    const tgtDecoded = decodePort(tgtPortChoice);
    const srcEntry = srcFreePorts.find(
      (p) => p.port.id === srcDecoded.portId && p.face === srcDecoded.face
    );
    const tgtEntry = tgtFreePorts.find(
      (p) => p.port.id === tgtDecoded.portId && p.face === tgtDecoded.face
    );
    if (!srcEntry || !tgtEntry) return null;

    const fromEndpoint: CableEndpoint = {
      rackId: srcRack.id,
      deviceInstanceId: srcDevice.instanceId,
      portId: srcEntry.port.id,
      face: srcEntry.face,
    };
    const toEndpoint: CableEndpoint = {
      rackId: tgtRack.id,
      deviceInstanceId: tgtDevice.instanceId,
      portId: tgtEntry.port.id,
      face: tgtEntry.face,
    };

    const fromCtx: PortEndpointContext = {
      endpoint: fromEndpoint,
      port: srcEntry.port,
      device: srcDevice,
      catalogItem: srcCatalog,
    };
    const toCtx: PortEndpointContext = {
      endpoint: toEndpoint,
      port: tgtEntry.port,
      device: tgtDevice,
      catalogItem: tgtCatalog,
    };

    return validatePortConnection({
      from: fromCtx,
      to: toCtx,
      existingCables: project.cables,
    });
  }, [
    srcRack,
    srcDevice,
    srcPortChoice,
    tgtRack,
    tgtDevice,
    tgtPortChoice,
    srcFreePorts,
    tgtFreePorts,
    srcCatalog,
    tgtCatalog,
    project.cables,
  ]);

  const handleConnect = (e: React.FormEvent) => {
    e.preventDefault();
    setPatchFeedback(null);

    if (!srcRack || !srcDevice || !tgtRack || !tgtDevice || !srcPortChoice || !tgtPortChoice) {
      setPatchFeedback({
        type: 'error',
        message: tx('Lütfen kaynak ve hedef portları seçin.', 'Please select source and target ports.'),
      });
      return;
    }

    if (!validation || !validation.valid) {
      const errorText =
        validation?.errors.map((err) => err.message).join(' ') ||
        tx('Seçilen portlar birbirine bağlanamaz.', 'Selected ports cannot be connected.');
      setPatchFeedback({ type: 'error', message: errorText });
      return;
    }

    const srcDecoded = decodePort(srcPortChoice);
    const tgtDecoded = decodePort(tgtPortChoice);
    const parsedLength = Number.parseFloat(lengthInput);
    const lengthMeters = Number.isFinite(parsedLength) && parsedLength >= 0 ? parsedLength : 1.5;

    const cable: CableRun = {
      id: cableNumbering(useProjectStore.getState().getIndexes().cableById)(),
      from: {
        rackId: srcRack.id,
        deviceInstanceId: srcDevice.instanceId,
        portId: srcDecoded.portId,
        face: srcDecoded.face,
      },
      to: {
        rackId: tgtRack.id,
        deviceInstanceId: tgtDevice.instanceId,
        portId: tgtDecoded.portId,
        face: tgtDecoded.face,
      },
      color: cableColor || validation.recommendedColor || '#2563eb',
      category: validation.recommendedCategory,
      routingStyle,
      role: validation.recommendedRole,
      lengthMeters,
    };

    const result = executeCommand(new AddCableCommand(cable));
    if (!result.success) {
      setPatchFeedback({
        type: 'error',
        message: result.error ?? tx('Kablo eklenemedi.', 'Could not add cable.'),
      });
      return;
    }

    setPatchFeedback({
      type: 'success',
      message: tx(`Kablo bağlandı (${cable.category}, ${lengthMeters} m).`, `Cable connected (${cable.category}, ${lengthMeters} m).`),
    });
  };

  const handleSaveObservation = (e: React.FormEvent) => {
    e.preventDefault();
    setObsFeedback(null);

    const trimmedNote = obsNote.trim();
    if (!trimmedNote) {
      setObsFeedback({
        type: 'error',
        message: tx('Lütfen saha gözlem notu girin.', 'Please enter a field observation note.'),
      });
      return;
    }

    const now = new Date().toISOString();
    const state = useProjectStore.getState();
    const projectIdValid = RecordIdSchema.safeParse(state.project.id).success;
    const deviceIdValid =
      obsDeviceId !== '' && RecordIdSchema.safeParse(obsDeviceId).success;

    const record = ObservationRecordSchema.parse({
      id: `obs-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      ...(projectIdValid ? { projectId: state.project.id } : {}),
      recordedAt: now,
      createdAt: now,
      note: trimmedNote,
      ...(deviceIdValid
        ? {
            entityRef: { kind: 'device' as const, id: obsDeviceId },
            subject: { kind: 'device' as const },
          }
        : {}),
      source: 'mobile-field',
      raw: {
        status: obsStatus,
        note: trimmedNote,
        ...(obsDeviceId ? { deviceInstanceId: obsDeviceId } : {}),
      },
      normalized: {
        status: obsStatus,
        note: trimmedNote,
        ...(obsDeviceId ? { deviceInstanceId: obsDeviceId } : {}),
      },
      status: obsStatus,
      ...(obsDeviceId ? { deviceInstanceId: obsDeviceId } : {}),
    });

    state.mutate((draft) => {
      if (!draft.observations) {
        draft.observations = [];
      }
      draft.observations.push(record);
    });

    setObsNote('');
    setObsFeedback({
      type: 'success',
      message: tx('Saha gözlemi proje kaydına eklendi.', 'Field observation added to project record.'),
    });
  };

  const recentObservations = useMemo(() => {
    const list = project.observations ?? [];
    return [...list].reverse().slice(0, 5);
  }, [project.observations]);

  return (
    <section aria-label={t('Hızlı yama ve saha gözlemi', 'Quick patch and field observation')} className="space-y-4">
      {/* Guided 2-Step Quick Patch Form */}
      <form
        onSubmit={handleConnect}
        className="rounded-xl border border-[var(--border-color)] bg-[var(--bg-surface)] p-3 space-y-3"
      >
        <div className="flex items-center gap-2 border-b border-[var(--border-color)] pb-2">
          <Cable className="h-4 w-4 text-[var(--accent)]" />
          <h2 className="text-sm font-semibold text-[var(--text-primary)]">{t('Hızlı Yama (2 Adım)', 'Quick Patch (2 Steps)')}</h2>
        </div>

        {/* Step 1: Source */}
        <fieldset className="rounded-lg border border-[var(--border-color)] bg-[var(--bg-inset)] p-2.5 space-y-2">
          <legend className="px-1.5 text-xs font-semibold text-[var(--accent)]">
            {t('1. Kaynak (Source)', '1. Source')}
          </legend>

          <div className="space-y-1">
            <label htmlFor="patch-src-rack" className="block text-xs text-[var(--text-muted)]">
              {t('Kaynak Kabin', 'Source Rack')}
            </label>
            <select
              id="patch-src-rack"
              aria-label={t('Kaynak kabin', 'Source rack')}
              value={srcRack?.id ?? ''}
              onChange={(e) => setSrcRackId(e.target.value)}
              className="w-full min-h-[44px] rounded-lg border border-[var(--border-color)] bg-[var(--bg-surface)] px-3 text-sm text-[var(--text-primary)] focus:border-[#049fd9] focus:outline-none"
            >
              {project.racks.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1">
            <label htmlFor="patch-src-device" className="block text-xs text-[var(--text-muted)]">
              {t('Kaynak Cihaz', 'Source Device')}
            </label>
            <select
              id="patch-src-device"
              aria-label={t('Kaynak cihaz', 'Source device')}
              value={srcDevice?.instanceId ?? ''}
              onChange={(e) => setSrcDeviceId(e.target.value)}
              className="w-full min-h-[44px] rounded-lg border border-[var(--border-color)] bg-[var(--bg-surface)] px-3 text-sm text-[var(--text-primary)] focus:border-[#049fd9] focus:outline-none"
            >
              {(srcRack?.devices ?? []).length === 0 ? (
                <option value="">{t('Cihaz yok', 'No device')}</option>
              ) : (
                srcRack?.devices.map((d) => {
                  const cat = resolveDeviceCatalogItem(project, d.catalogId);
                  return (
                    <option key={d.instanceId} value={d.instanceId}>
                      {getDeviceDisplayName(d, cat)} (U{d.startU})
                    </option>
                  );
                })
              )}
            </select>
          </div>

          <div className="space-y-1">
            <label htmlFor="patch-src-port" className="block text-xs text-[var(--text-muted)]">
              {t('Kaynak Boş Port', 'Source Free Port')}
            </label>
            <select
              id="patch-src-port"
              aria-label={t('Kaynak port', 'Source port')}
              value={srcPortChoice}
              onChange={(e) => setSrcPortChoice(e.target.value)}
              disabled={srcFreePorts.length === 0}
              className="w-full min-h-[44px] rounded-lg border border-[var(--border-color)] bg-[var(--bg-surface)] px-3 text-sm text-[var(--text-primary)] focus:border-[#049fd9] focus:outline-none disabled:opacity-50"
            >
              {srcFreePorts.length === 0 ? (
                <option value="">{t('Boş port yok', 'No free ports')}</option>
              ) : (
                srcFreePorts.map(({ port, face }) => {
                  const val = encodePort(face, port.id);
                  return (
                    <option key={val} value={val}>
                      {port.name} ({port.type.toUpperCase()}
                      {face === 'rear' ? ` · ${t('Arka', 'Rear')}` : ''})
                    </option>
                  );
                })
              )}
            </select>
          </div>
        </fieldset>

        {/* Step 2: Target + Cable Options */}
        <fieldset className="rounded-lg border border-[var(--border-color)] bg-[var(--bg-inset)] p-2.5 space-y-2">
          <legend className="px-1.5 text-xs font-semibold text-emerald-400">
            {t('2. Hedef & Kablo (Target)', '2. Target & Cable')}
          </legend>

          <div className="space-y-1">
            <label htmlFor="patch-tgt-rack" className="block text-xs text-[var(--text-muted)]">
              {t('Hedef Kabin', 'Target Rack')}
            </label>
            <select
              id="patch-tgt-rack"
              aria-label={t('Hedef kabin', 'Target rack')}
              value={tgtRack?.id ?? ''}
              onChange={(e) => setTgtRackId(e.target.value)}
              className="w-full min-h-[44px] rounded-lg border border-[var(--border-color)] bg-[var(--bg-surface)] px-3 text-sm text-[var(--text-primary)] focus:border-[#049fd9] focus:outline-none"
            >
              {project.racks.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1">
            <label htmlFor="patch-tgt-device" className="block text-xs text-[var(--text-muted)]">
              {t('Hedef Cihaz', 'Target Device')}
            </label>
            <select
              id="patch-tgt-device"
              aria-label={t('Hedef cihaz', 'Target device')}
              value={tgtDevice?.instanceId ?? ''}
              onChange={(e) => setTgtDeviceId(e.target.value)}
              className="w-full min-h-[44px] rounded-lg border border-[var(--border-color)] bg-[var(--bg-surface)] px-3 text-sm text-[var(--text-primary)] focus:border-[#049fd9] focus:outline-none"
            >
              {(tgtRack?.devices ?? []).length === 0 ? (
                <option value="">{t('Cihaz yok', 'No device')}</option>
              ) : (
                tgtRack?.devices.map((d) => {
                  const cat = resolveDeviceCatalogItem(project, d.catalogId);
                  return (
                    <option key={d.instanceId} value={d.instanceId}>
                      {getDeviceDisplayName(d, cat)} (U{d.startU})
                    </option>
                  );
                })
              )}
            </select>
          </div>

          <div className="space-y-1">
            <label htmlFor="patch-tgt-port" className="block text-xs text-[var(--text-muted)]">
              {t('Hedef Boş Port', 'Target Free Port')}
            </label>
            <select
              id="patch-tgt-port"
              aria-label={t('Hedef port', 'Target port')}
              value={tgtPortChoice}
              onChange={(e) => setTgtPortChoice(e.target.value)}
              disabled={tgtFreePorts.length === 0}
              className="w-full min-h-[44px] rounded-lg border border-[var(--border-color)] bg-[var(--bg-surface)] px-3 text-sm text-[var(--text-primary)] focus:border-[#049fd9] focus:outline-none disabled:opacity-50"
            >
              {tgtFreePorts.length === 0 ? (
                <option value="">{t('Boş port yok', 'No free ports')}</option>
              ) : (
                tgtFreePorts.map(({ port, face }) => {
                  const val = encodePort(face, port.id);
                  return (
                    <option key={val} value={val}>
                      {port.name} ({port.type.toUpperCase()}
                      {face === 'rear' ? ` · ${t('Arka', 'Rear')}` : ''})
                    </option>
                  );
                })
              )}
            </select>
          </div>

          <div className="grid grid-cols-2 gap-2 pt-1">
            <div className="space-y-1">
              <label htmlFor="patch-cable-color" className="block text-xs text-[var(--text-muted)]">
                {t('Kablo Rengi', 'Cable Color')}
              </label>
              <select
                id="patch-cable-color"
                aria-label={t('Kablo rengi', 'Cable color')}
                value={cableColor}
                onChange={(e) => setCableColor(e.target.value)}
                className="w-full min-h-[44px] rounded-lg border border-[var(--border-color)] bg-[var(--bg-surface)] px-3 text-sm text-[var(--text-primary)] focus:border-[#049fd9] focus:outline-none"
              >
                {CABLE_COLOR_PRESETS.map((preset) => (
                  <option key={preset.value} value={preset.value}>
                    {t(preset.tr, preset.en)}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <label htmlFor="patch-routing-style" className="block text-xs text-[var(--text-muted)]">
                {t('Güzergah', 'Routing')}
              </label>
              <select
                id="patch-routing-style"
                aria-label={t('Kablo güzergahı', 'Cable routing')}
                value={routingStyle}
                onChange={(e) =>
                  setRoutingStyle(e.target.value === 'direct' ? 'direct' : 'structured')
                }
                className="w-full min-h-[44px] rounded-lg border border-[var(--border-color)] bg-[var(--bg-surface)] px-3 text-sm text-[var(--text-primary)] focus:border-[#049fd9] focus:outline-none"
              >
                <option value="structured">{t('Yapısal Kanal', 'Structured Duct')}</option>
                <option value="direct">{t('Doğrudan', 'Direct')}</option>
              </select>
            </div>
          </div>

          <div className="space-y-1">
            <label htmlFor="patch-length-meters" className="block text-xs text-[var(--text-muted)]">
              {t('Kablo Uzunluğu (m)', 'Cable Length (m)')}
            </label>
            <input
              id="patch-length-meters"
              type="number"
              min="0"
              step="0.5"
              aria-label={t('Kablo uzunluğu', 'Cable length')}
              value={lengthInput}
              onChange={(e) => setLengthInput(e.target.value)}
              className="w-full min-h-[44px] rounded-lg border border-[var(--border-color)] bg-[var(--bg-surface)] px-3 font-mono text-sm text-[var(--text-primary)] focus:border-[#049fd9] focus:outline-none"
            />
          </div>
        </fieldset>

        {/* Live Validation Feedback */}
        {validation && (
          <div
            role={validation.valid ? 'status' : 'alert'}
            className={`rounded-lg border p-2.5 text-xs space-y-1 ${
              validation.valid
                ? 'border-emerald-700/70 bg-emerald-950/50 text-emerald-200'
                : 'border-rose-700/80 bg-rose-950/60 text-rose-200'
            }`}
          >
            {validation.valid ? (
              <div className="flex items-center gap-1.5 font-medium">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
                <span>
                  {t('Uyumlu bağlantı', 'Compatible link')} ({validation.recommendedCategory.toUpperCase()}
                  {validation.effectiveSpeedMbps ? ` · ${validation.effectiveSpeedMbps} Mbps` : ''}
                  )
                </span>
              </div>
            ) : (
              <div className="space-y-1">
                {validation.errors.map((err, i) => (
                  <div key={`${err.code}-${i}`} className="flex items-start gap-1.5 font-medium">
                    <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
                    <span>{err.message}</span>
                  </div>
                ))}
              </div>
            )}

            {validation.warnings.map((warn, i) => (
              <div
                key={`${warn.code}-${i}`}
                className="flex items-start gap-1.5 text-amber-200"
              >
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
                <span>{warn.message}</span>
              </div>
            ))}
          </div>
        )}

        {patchFeedback && (
          <div
            role="status"
            className={`rounded-lg border px-3 py-2 text-xs font-medium ${
              patchFeedback.type === 'success'
                ? 'border-emerald-700 bg-emerald-950/60 text-emerald-200'
                : 'border-rose-700 bg-rose-950/60 text-rose-200'
            }`}
          >
            {patchFeedback.message}
          </div>
        )}

        <button
          type="submit"
          disabled={!validation?.valid}
          className="w-full min-h-[44px] rounded-xl bg-[var(--accent)] px-4 py-2.5 text-sm font-semibold text-[var(--text-primary)] transition hover:bg-[#0380b0] disabled:cursor-not-allowed disabled:bg-gray-700 disabled:text-[var(--text-muted)]"
        >
          {t('Bağla', 'Connect')}
        </button>
      </form>

      {/* Field Observation Capture Card */}
      <form
        onSubmit={handleSaveObservation}
        className="rounded-xl border border-[var(--border-color)] bg-[var(--bg-surface)] p-3 space-y-3"
      >
        <div className="flex items-center gap-2 border-b border-[var(--border-color)] pb-2">
          <ClipboardCheck className="h-4 w-4 text-emerald-400" />
          <h2 className="text-sm font-semibold text-[var(--text-primary)]">{t('Saha Gözlem & Not', 'Field Observation & Note')}</h2>
        </div>

        <div className="space-y-1">
          <label htmlFor="obs-device-select" className="block text-xs text-[var(--text-muted)]">
            {t('İlgili Cihaz', 'Target Device')}
          </label>
          <select
            id="obs-device-select"
            aria-label={t('Gözlem cihazı', 'Observation device')}
            value={obsDeviceId}
            onChange={(e) => setObsDeviceId(e.target.value)}
            className="w-full min-h-[44px] rounded-lg border border-[var(--border-color)] bg-[var(--bg-inset)] px-3 text-sm text-[var(--text-primary)] focus:border-[#049fd9] focus:outline-none"
          >
            {allDevices.length === 0 ? (
              <option value="">{t('Cihaz yok', 'No device')}</option>
            ) : (
              allDevices.map(({ rack, device, label }) => (
                <option key={device.instanceId} value={device.instanceId}>
                  [{rack.name}] {label}
                </option>
              ))
            )}
          </select>
        </div>

        <div className="space-y-1">
          <span className="block text-xs text-[var(--text-muted)]">{t('Durum', 'Status')}</span>
          <div className="grid grid-cols-3 gap-2" role="group" aria-label={t('Gözlem durumu', 'Observation status')}>
            {OBSERVATION_STATUS_OPTIONS.map((opt) => {
              const active = obsStatus === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setObsStatus(opt.value)}
                  className={`min-h-[44px] rounded-lg border px-2 text-xs font-semibold transition ${
                    active
                      ? opt.badgeClass
                      : 'border-[var(--border-color)] bg-[var(--bg-inset)] text-[var(--text-muted)]'
                  }`}
                >
                  {t(opt.tr, opt.en)}
                </button>
              );
            })}
          </div>
        </div>

        <div className="space-y-1">
          <label htmlFor="obs-note-input" className="block text-xs text-[var(--text-muted)]">
            {t('Saha Notu', 'Field Note')}
          </label>
          <textarea
            id="obs-note-input"
            aria-label={t('Saha gözlem notu', 'Field observation note')}
            rows={3}
            placeholder={t('Fiziksel port etiketi, kablo hasarı veya doğrulama notu...', 'Physical port label, cable damage, or verification note...')}
            value={obsNote}
            onChange={(e) => setObsNote(e.target.value)}
            className="w-full rounded-lg border border-[var(--border-color)] bg-[var(--bg-inset)] p-3 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[#049fd9] focus:outline-none"
          />
        </div>

        {obsFeedback && (
          <div
            role="status"
            className={`rounded-lg border px-3 py-2 text-xs font-medium ${
              obsFeedback.type === 'success'
                ? 'border-emerald-700 bg-emerald-950/60 text-emerald-200'
                : 'border-rose-700 bg-rose-950/60 text-rose-200'
            }`}
          >
            {obsFeedback.message}
          </div>
        )}

        <button
          type="submit"
          className="w-full min-h-[44px] rounded-xl border border-emerald-600/70 bg-emerald-700 px-4 py-2.5 text-sm font-semibold text-[var(--text-primary)] transition hover:bg-emerald-600"
        >
          {t('Gözlemi Kaydet', 'Save Observation')}
        </button>

        {recentObservations.length > 0 && (
          <div className="space-y-1.5 border-t border-[var(--border-color)] pt-2.5">
            <span className="block text-xs font-medium text-[var(--text-muted)]">
              {t('Son Gözlemler', 'Recent Observations')} ({project.observations?.length ?? 0})
            </span>
            <ul className="space-y-1.5" aria-label={t('Kaydedilen saha gözlemleri', 'Saved field observations')}>
              {recentObservations.map((obs) => {
                const rawStatus =
                  typeof (obs as Record<string, unknown>)['status'] === 'string'
                    ? ((obs as Record<string, unknown>)['status'] as FieldObservationStatus)
                    : 'verified';
                const statusInfo =
                  OBSERVATION_STATUS_OPTIONS.find((o) => o.value === rawStatus) ??
                  OBSERVATION_STATUS_OPTIONS[0]!;
                return (
                  <li
                    key={obs.id}
                    className="rounded-lg border border-[var(--border-color)] bg-[var(--bg-inset)] p-2.5 text-xs space-y-1"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={`rounded border px-1.5 py-0.5 text-xs font-semibold ${statusInfo.badgeClass}`}
                      >
                        {t(statusInfo.tr, statusInfo.en)}
                      </span>
                      <span className="font-mono text-xs text-[var(--text-muted)]">
                        {obs.entityRef?.id ?? ''}
                      </span>
                    </div>
                    {obs.note && <p className="text-[var(--text-primary)]">{obs.note}</p>}
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </form>
    </section>
  );
};
