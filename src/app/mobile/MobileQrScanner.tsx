import React, { useEffect, useMemo, useState } from 'react';
import { Eye, QrCode, Route, Search, Server, X } from 'lucide-react';
import { useProjectStore } from '../../core/state/projectStore';
import type { DeviceInstance, ProjectV3, RackModel } from '../../core/persistence/schemas';
import {
  getDeviceDisplayName,
  getDevicePortEntries,
  resolveDeviceCatalogItem,
} from './MobileRackList';
import { useI18n } from '../i18n';

export interface MobileQrScannerProps {
  onNavigateToRackDevice: (rackId: string, deviceInstanceId: string) => void;
  onNavigateToTrace: (
    rackId: string,
    deviceInstanceId: string,
    portId?: string,
    face?: 'front' | 'rear'
  ) => void;
  renderPreview?: () => React.ReactNode;
}

type QrResolution =
  | {
      kind: 'device';
      rack: RackModel;
      device: DeviceInstance;
      displayName: string;
    }
  | {
      kind: 'rack';
      rack: RackModel;
    };

function extractNormalizedToken(rawQuery: string): { kindHint?: 'rack' | 'device'; token: string } {
  const trimmed = rawQuery.trim();
  if (!trimmed) return { token: '' };

  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const rec = parsed as Record<string, unknown>;
        const idVal = typeof rec['id'] === 'string' ? rec['id'].trim() : '';
        const kindVal = rec['kind'] === 'rack' || rec['kind'] === 'device' ? rec['kind'] : undefined;
        if (idVal) return { kindHint: kindVal, token: idVal };
      }
    } catch {
      // Fall back to literal token matching
    }
  }

  const lower = trimmed.toLowerCase();
  if (lower.startsWith('device:')) return { kindHint: 'device', token: trimmed.slice(7).trim() };
  if (lower.startsWith('rack:')) return { kindHint: 'rack', token: trimmed.slice(5).trim() };
  if (lower.startsWith('asset:')) return { kindHint: 'device', token: trimmed.slice(6).trim() };
  return { token: trimmed };
}

export function resolveQrLookup(project: ProjectV3, rawQuery: string): QrResolution | null {
  const { kindHint, token } = extractNormalizedToken(rawQuery);
  const needle = token.toLowerCase();
  if (!needle) return null;

  const findDeviceMatch = (exactOnly: boolean): QrResolution | null => {
    for (const rack of project.racks) {
      for (const device of rack.devices) {
        const cat = resolveDeviceCatalogItem(project, device.catalogId);
        const displayName = getDeviceDisplayName(device, cat);
        const candidates = [
          device.assetTag,
          device.instanceId,
          device.hostname,
          device.customLabel,
          device.serialNumber,
          device.name,
        ]
          .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
          .map((v) => v.trim().toLowerCase());

        const matched = exactOnly
          ? candidates.some((c) => c === needle)
          : candidates.some((c) => c.includes(needle));
        if (matched) {
          return { kind: 'device', rack, device, displayName };
        }
      }
    }
    return null;
  };

  const findRackMatch = (exactOnly: boolean): QrResolution | null => {
    for (const rack of project.racks) {
      const candidates = [rack.id, rack.name].map((v) => v.trim().toLowerCase());
      const matched = exactOnly
        ? candidates.some((c) => c === needle)
        : candidates.some((c) => c.includes(needle));
      if (matched) {
        return { kind: 'rack', rack };
      }
    }
    return null;
  };

  if (kindHint === 'rack') {
    return findRackMatch(true) ?? findRackMatch(false);
  }
  if (kindHint === 'device') {
    return findDeviceMatch(true) ?? findDeviceMatch(false);
  }

  return (
    findDeviceMatch(true) ??
    findRackMatch(true) ??
    findDeviceMatch(false) ??
    findRackMatch(false)
  );
}

export const MobileQrScanner: React.FC<MobileQrScannerProps> = ({
  onNavigateToRackDevice,
  onNavigateToTrace,
  renderPreview,
}) => {
  const { t } = useI18n();
  const project = useProjectStore((s) => s.project);
  const [query, setQuery] = useState('');
  const [previewOpen, setPreviewOpen] = useState(false);

  useEffect(() => {
    if (!previewOpen || typeof window === 'undefined') return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPreviewOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [previewOpen]);

  const resolved = useMemo(() => resolveQrLookup(project, query), [project, query]);

  const quickPickSamples = useMemo(() => {
    const samples: Array<{ label: string; token: string }> = [];
    for (const rack of project.racks) {
      for (const dev of rack.devices) {
        const cat = resolveDeviceCatalogItem(project, dev.catalogId);
        const token = dev.assetTag || dev.hostname || dev.instanceId;
        samples.push({
          label: `${getDeviceDisplayName(dev, cat)} (${token})`,
          token,
        });
        if (samples.length >= 4) return samples;
      }
    }
    for (const rack of project.racks) {
      if (samples.length >= 4) break;
      samples.push({ label: rack.name, token: rack.id });
    }
    return samples;
  }, [project]);

  const handleOpenTraceForDevice = (rack: RackModel, device: DeviceInstance) => {
    const cat = resolveDeviceCatalogItem(project, device.catalogId);
    const ports = getDevicePortEntries(device, cat, project.cables);
    const preferred = ports.find((p) => p.cable !== undefined) ?? ports[0];
    onNavigateToTrace(rack.id, device.instanceId, preferred?.port.id, preferred?.face);
  };

  return (
    <section aria-label={t('QR ve varlık etiketi tarayıcı', 'QR and asset tag scanner')} className="space-y-3">
      <div className="rounded-xl border border-[var(--border-color)] bg-[var(--bg-surface)] p-3 space-y-3">
        <div className="flex items-center gap-2 border-b border-[var(--border-color)] pb-2">
          <QrCode className="h-4 w-4 text-[var(--accent)]" />
          <h2 className="text-sm font-semibold text-[var(--text-primary)]">{t('QR / Varlık Etiketi Sorgula', 'QR / Asset Tag Lookup')}</h2>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
          }}
          className="space-y-2"
        >
          <label htmlFor="qr-lookup-input" className="block text-xs text-[var(--text-muted)]">
            {t('QR kodu, varlık etiketi (Asset Tag), hostname veya cihaz ID girin', 'Enter QR code, asset tag, hostname, or device ID')}
          </label>
          <div className="relative">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]"
              aria-hidden="true"
            />
            <input
              id="qr-lookup-input"
              type="search"
              aria-label={t('QR veya varlık etiketi ara', 'Search QR or asset tag')}
              placeholder={t('Örn: AST-1001, dev-sw-1 veya core-sw-01', 'e.g., AST-1001, dev-sw-1, or core-sw-01')}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className="w-full min-h-[44px] rounded-lg border border-[var(--border-color)] bg-[var(--bg-inset)] pl-9 pr-3 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[#049fd9] focus:outline-none"
            />
          </div>
        </form>

        {quickPickSamples.length > 0 && (
          <div className="space-y-1.5">
            <span className="block text-xs font-medium text-[var(--text-muted)]">
              {t('Hızlı Saha Test Örnekleri', 'Quick Field Test Samples')}
            </span>
            <div className="flex flex-wrap gap-1.5">
              {quickPickSamples.map((sample) => (
                <button
                  key={sample.token}
                  type="button"
                  onClick={() => setQuery(sample.token)}
                  className="min-h-[44px] rounded-lg border border-[var(--border-color)] bg-[var(--bg-inset)] px-2.5 text-xs font-medium text-[var(--text-primary)] hover:border-[#049fd9]"
                >
                  {sample.label}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Resolution Result */}
      {query.trim() !== '' && !resolved && (
        <div
          role="status"
          className="rounded-xl border border-[var(--border-color)] bg-[var(--bg-surface)] p-4 text-sm text-[var(--text-muted)]"
        >
          {t(`"${query.trim()}" ile eşleşen kabin veya cihaz bulunamadı.`, `No rack or device found matching "${query.trim()}".`)}
        </div>
      )}

      {resolved && resolved.kind === 'device' && (
        <div className="rounded-xl border border-[#049fd9] bg-[var(--bg-surface)] p-3 space-y-3">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded bg-[var(--accent)]/20 px-2 py-0.5 font-mono text-xs font-bold text-[var(--accent)]">
                U{resolved.device.startU}
              </span>
              <span className="text-sm font-bold text-[var(--text-primary)]">{resolved.displayName}</span>
            </div>
            <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-[var(--text-muted)]">
              <span>{t('Kabin:', 'Rack:')} {resolved.rack.name}</span>
              <span className="font-mono">ID: {resolved.device.instanceId}</span>
              {resolved.device.assetTag && (
                <span className="font-mono text-emerald-300">
                  {t('Varlık:', 'Asset:')} {resolved.device.assetTag}
                </span>
              )}
              {resolved.device.hostname && (
                <span className="font-mono">Host: {resolved.device.hostname}</span>
              )}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() =>
                onNavigateToRackDevice(resolved.rack.id, resolved.device.instanceId)
              }
              className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl bg-[var(--accent)] px-3 text-xs font-semibold text-[var(--text-primary)] hover:bg-[#0380b0]"
            >
              <Server className="h-4 w-4" />
              <span>{t('Kabinde Aç', 'Open in Rack')}</span>
            </button>
            <button
              type="button"
              onClick={() => handleOpenTraceForDevice(resolved.rack, resolved.device)}
              className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-[#049fd9]/60 bg-[var(--accent)]/15 px-3 text-xs font-semibold text-[var(--accent)]"
            >
              <Route className="h-4 w-4" />
              <span>{t('Port İzle', 'Trace Port')}</span>
            </button>
          </div>
        </div>
      )}

      {resolved && resolved.kind === 'rack' && (
        <div className="rounded-xl border border-[#049fd9] bg-[var(--bg-surface)] p-3 space-y-3">
          <div className="space-y-1">
            <div className="text-sm font-bold text-[var(--text-primary)]">{resolved.rack.name}</div>
            <div className="font-mono text-xs text-[var(--text-muted)]">
              {resolved.rack.totalU}U · {resolved.rack.devices.length} {t('cihaz', 'devices')}
            </div>
          </div>
          <button
            type="button"
            onClick={() =>
              onNavigateToRackDevice(
                resolved.rack.id,
                resolved.rack.devices[0]?.instanceId ?? ''
              )
            }
            className="inline-flex w-full min-h-[44px] items-center justify-center gap-1.5 rounded-xl bg-[var(--accent)] px-3 text-xs font-semibold text-[var(--text-primary)] hover:bg-[#0380b0]"
          >
            <Server className="h-4 w-4" />
            <span>{t('Kabini Aç', 'Open Rack')}</span>
          </button>
        </div>
      )}

      {/* Optional Read-Only 2D Preview Modal Toggle */}
      {renderPreview && (
        <div className="rounded-xl border border-[var(--border-color)] bg-[var(--bg-surface)] p-3">
          <button
            type="button"
            aria-haspopup="dialog"
            aria-expanded={previewOpen}
            onClick={() => setPreviewOpen(true)}
            className="inline-flex w-full min-h-[44px] items-center justify-center gap-2 rounded-xl border border-[var(--border-color)] bg-[var(--bg-inset)] px-4 text-xs font-semibold text-[var(--text-primary)] hover:border-[#049fd9]"
          >
            <Eye className="h-4 w-4 text-[var(--accent)]" />
            <span>{t('Salt Okunur 2D Önizleme', 'Read-Only 2D Preview')}</span>
          </button>
        </div>
      )}

      {previewOpen && renderPreview && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={t('Salt Okunur 2D Önizleme', 'Read-Only 2D Preview')}
          className="fixed inset-0 z-50 flex flex-col bg-[var(--bg-inset)]/95 p-3"
        >
          <div className="flex items-center justify-between border-b border-[var(--border-color)] pb-2">
            <span className="text-sm font-semibold text-[var(--text-primary)]">{t('Salt Okunur 2D Önizleme', 'Read-Only 2D Preview')}</span>
            <button
              type="button"
              aria-label={t('Önizlemeyi kapat', 'Close preview')}
              onClick={() => setPreviewOpen(false)}
              className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg border border-[var(--border-color)] bg-[var(--bg-surface)] px-3 text-xs font-semibold text-[var(--text-primary)]"
            >
              <X className="h-4 w-4" />
              <span className="ml-1">{t('Kapat', 'Close')}</span>
            </button>
          </div>
          <div className="mt-3 flex-1 overflow-auto rounded-xl border border-[var(--border-color)] bg-[var(--bg-surface)] p-2">
            {renderPreview()}
          </div>
        </div>
      )}
    </section>
  );
};
