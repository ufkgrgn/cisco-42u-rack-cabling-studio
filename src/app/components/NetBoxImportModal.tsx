import React, { useEffect, useMemo, useState } from 'react';
import {
  FileUp,
  FileCode2,
  CheckCircle2,
  AlertCircle,
  AlertTriangle,
  X,
  Download,
} from 'lucide-react';
import { importNetBoxYaml } from '../../core/catalog/catalogRegistry';
import { useProjectStore } from '../../core/state/projectStore';
import type { PortDefinition } from '../../core/types';
import { tx, useI18n } from '../i18n';

export interface NetBoxImportModalProps {
  isOpen: boolean;
  onClose: () => void;
  onImported?: (deviceId: string) => void;
}

const SAMPLE_NETBOX_YAML = `manufacturer: Cisco
model: Catalyst 9300-24P
slug: cisco-catalyst-9300-24p
part_number: C9300-24P-E
u_height: 1
is_full_depth: true
weight: 7.4
weight_unit: kg
console-ports:
  - name: con 0
    type: rj-45
power-ports:
  - name: PSU-1
    type: iec-60320-c14
    maximum_draw: 715
interfaces:
  - name: GigabitEthernet1/0/1
    type: 1000base-t
    poe_mode: pse
  - name: GigabitEthernet1/0/2
    type: 1000base-t
    poe_mode: pse
  - name: TenGigabitEthernet1/1/1
    type: 10gbase-x-sfpp
`;

function summarizePorts(frontPorts: readonly PortDefinition[], rearPorts: readonly PortDefinition[]): Array<{ type: string; count: number }> {
  const counts = new Map<string, number>();
  for (const port of frontPorts) {
    counts.set(port.type, (counts.get(port.type) ?? 0) + 1);
  }
  for (const port of rearPorts) {
    counts.set(port.type, (counts.get(port.type) ?? 0) + 1);
  }
  return Array.from(counts.entries()).map(([type, count]) => ({ type, count }));
}

export const NetBoxImportModal: React.FC<NetBoxImportModalProps> = ({
  isOpen,
  onClose,
  onImported,
}) => {
  const { t } = useI18n();
  const [yamlText, setYamlText] = useState('');
  const [fileError, setFileError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  const importResult = useMemo(() => {
    if (!yamlText.trim()) return null;
    return importNetBoxYaml(yamlText);
  }, [yamlText]);

  const portBreakdown = useMemo(() => {
    if (!importResult?.success || !importResult.device) return [];
    return summarizePorts(importResult.device.ports, importResult.device.rearPorts ?? []);
  }, [importResult]);

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setFileError(null);

    if (typeof file.text === 'function') {
      file
        .text()
        .then((text) => {
          setYamlText(text);
        })
        .catch(() => {
          setFileError(tx('Seçilen YAML dosyası okunamadı.', 'Failed to read selected YAML file.'));
        });
    } else {
      const reader = new FileReader();
      reader.onload = () => {
        setYamlText(typeof reader.result === 'string' ? reader.result : '');
      };
      reader.onerror = () => {
        setFileError(tx('Seçilen YAML dosyası okunamadı.', 'Failed to read selected YAML file.'));
      };
      reader.readAsText(file);
    }

    e.target.value = '';
  };

  const handleConfirmImport = () => {
    if (!importResult?.success || !importResult.device) return;
    const raw = importResult.device;
    useProjectStore.getState().importCustomDevices([
      {
        ...raw,
        manufacturer: raw.manufacturer || 'Custom',
        depthMm: raw.depthMm ?? 400,
        powerWatts: raw.powerWatts ?? 0,
        ports: raw.ports ?? [],
        rearPorts: raw.rearPorts ?? [],
        isCustom: true,
      },
    ]);
    onImported?.(raw.id);
    onClose();
  };

  if (!isOpen) return null;

  const device = importResult?.success ? importResult.device : undefined;
  const totalFront = device?.ports.length ?? 0;
  const totalRear = device?.rearPorts?.length ?? 0;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: 'var(--modal-backdrop)' }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t('NetBox Cihaz Tipi İçe Aktar', 'Import NetBox Device Type')}
        className="w-full max-w-2xl rounded-xl border shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-color)',
          color: 'var(--text-primary)',
        }}
      >
        {/* Modal Header */}
        <div
          className="flex items-center justify-between px-4 py-3 border-b"
          style={{ borderColor: 'var(--border-color)' }}
        >
          <div className="flex items-center gap-2">
            <FileCode2 className="w-4 h-4" style={{ color: 'var(--accent)' }} />
            <h2 className="text-sm font-semibold">{t('NetBox Device-Type YAML İçe Aktar', 'Import NetBox Device-Type YAML')}</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('NetBox içe aktarma penceresini kapat', 'Close NetBox import modal')}
            className="p-1 rounded hover:opacity-80 cursor-pointer"
            style={{ color: 'var(--text-muted)' }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-4 space-y-4 overflow-y-auto flex-1">
          {/* Upload & Sample Actions */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border text-xs font-medium cursor-pointer transition-colors"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-color)',
                color: 'var(--text-primary)',
              }}
            >
              <FileUp className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />
              <span>{t('.yml / .yaml Yükle', 'Upload .yml / .yaml')}</span>
              <input
                type="file"
                accept=".yml,.yaml,text/yaml,application/x-yaml"
                onChange={handleFileUpload}
                aria-label={t('NetBox YAML dosyası yükle', 'Upload NetBox YAML file')}
                className="hidden"
              />
            </label>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setFileError(null);
                  setYamlText(SAMPLE_NETBOX_YAML);
                }}
                className="px-2.5 py-1.5 rounded-md border text-xs cursor-pointer"
                style={{
                  backgroundColor: 'var(--bg-primary)',
                  borderColor: 'var(--border-color)',
                  color: 'var(--text-muted)',
                }}
              >
                {t('Örnek Yükle', 'Load Sample')}
              </button>
              {yamlText && (
                <button
                  type="button"
                  onClick={() => {
                    setFileError(null);
                    setYamlText('');
                  }}
                  className="px-2.5 py-1.5 rounded-md border text-xs cursor-pointer"
                  style={{
                    backgroundColor: 'var(--bg-primary)',
                    borderColor: 'var(--border-color)',
                    color: 'var(--text-muted)',
                  }}
                >
                  {t('Temizle', 'Clear')}
                </button>
              )}
            </div>
          </div>

          {/* YAML Editor */}
          <div>
            <label
              htmlFor="netbox-yaml-textarea"
              className="block text-xs font-medium mb-1.5"
              style={{ color: 'var(--text-muted)' }}
            >
              {t('NetBox devicetype-library YAML yapıştırın', 'Paste NetBox devicetype-library YAML')}
            </label>
            <textarea
              id="netbox-yaml-textarea"
              value={yamlText}
              onChange={(e) => {
                setFileError(null);
                setYamlText(e.target.value);
              }}
              rows={9}
              spellCheck={false}
              placeholder="manufacturer: Cisco&#10;model: Catalyst 9300-48P&#10;u_height: 1&#10;interfaces:&#10;  - name: GigabitEthernet1/0/1&#10;    type: 1000base-t"
              className="w-full rounded-lg border p-3 font-mono text-xs outline-none resize-y"
              style={{
                backgroundColor: 'var(--bg-primary)',
                borderColor: 'var(--border-color)',
                color: 'var(--text-primary)',
              }}
            />
          </div>

          {fileError && (
            <div
              role="alert"
              className="rounded-lg border p-3 text-xs flex items-start gap-2"
              style={{
                borderColor: 'var(--status-danger)',
                backgroundColor: 'var(--bg-elevated)',
                color: 'var(--status-danger)',
              }}
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{fileError}</span>
            </div>
          )}

          {/* Validation Errors */}
          {importResult && !importResult.success && (
            <div
              role="alert"
              className="rounded-lg border p-3 space-y-1.5 text-xs"
              style={{
                borderColor: 'var(--status-danger)',
                backgroundColor: 'var(--bg-elevated)',
                color: 'var(--text-primary)',
              }}
            >
              <div className="flex items-center gap-1.5 font-semibold" style={{ color: 'var(--status-danger)' }}>
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{t('Geçersiz NetBox YAML', 'Invalid NetBox YAML')}</span>
              </div>
              <ul className="list-disc pl-5 space-y-0.5">
                {importResult.errors.map((err, index) => (
                  <li key={`${err.path}-${index}`}>
                    <span className="font-mono font-semibold">{err.path}</span>: {err.message}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Live Device Preview */}
          {device && (
            <div
              className="rounded-lg border p-3.5 space-y-3"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-color)',
              }}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <CheckCircle2 className="w-4 h-4 shrink-0" style={{ color: 'var(--status-ok)' }} />
                  <span className="text-xs font-semibold truncate" data-testid="netbox-preview-model">
                    {device.name}
                  </span>
                </div>
                <span
                  className="px-2 py-0.5 rounded text-[11px] font-mono font-medium shrink-0"
                  style={{
                    backgroundColor: 'var(--bg-primary)',
                    color: 'var(--accent)',
                  }}
                >
                  {device.id}
                </span>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                <div className="rounded p-2" style={{ backgroundColor: 'var(--bg-primary)' }}>
                  <div className="text-[10px] uppercase" style={{ color: 'var(--text-muted)' }}>
                    {t('U Yüksekliği', 'U Height')}
                  </div>
                  <div className="font-semibold" data-testid="netbox-preview-u">
                    {device.u}U
                  </div>
                </div>
                <div className="rounded p-2" style={{ backgroundColor: 'var(--bg-primary)' }}>
                  <div className="text-[10px] uppercase" style={{ color: 'var(--text-muted)' }}>
                    {t('Kategori', 'Category')}
                  </div>
                  <div className="font-semibold capitalize" data-testid="netbox-preview-category">
                    {device.category}
                  </div>
                </div>
                <div className="rounded p-2" style={{ backgroundColor: 'var(--bg-primary)' }}>
                  <div className="text-[10px] uppercase" style={{ color: 'var(--text-muted)' }}>
                    {t('Ön / Arka Port', 'Front / Rear Ports')}
                  </div>
                  <div className="font-semibold" data-testid="netbox-preview-ports-total">
                    {totalFront} / {totalRear}
                  </div>
                </div>
                <div className="rounded p-2" style={{ backgroundColor: 'var(--bg-primary)' }}>
                  <div className="text-[10px] uppercase" style={{ color: 'var(--text-muted)' }}>
                    {t('Güç / Derinlik', 'Power / Depth')}
                  </div>
                  <div className="font-semibold">
                    {device.powerWatts ?? 0}W • {device.depthMm ?? 400}mm
                  </div>
                </div>
              </div>

              {/* Port Breakdown */}
              <div>
                <div className="text-[11px] font-medium mb-1.5" style={{ color: 'var(--text-muted)' }}>
                  {t('Port Dağılımı', 'Port Breakdown')} ({t(`toplam ${totalFront + totalRear}`, `${totalFront + totalRear} total`)})
                </div>
                {portBreakdown.length === 0 ? (
                  <div className="text-xs italic" style={{ color: 'var(--text-muted)' }}>
                    {t('Fiziksel port tanımlanmadı', 'No physical ports defined')}
                  </div>
                ) : (
                  <div className="flex flex-wrap gap-1.5" data-testid="netbox-preview-breakdown">
                    {portBreakdown.map((entry) => (
                      <span
                        key={entry.type}
                        className="px-2 py-0.5 rounded border text-[11px] font-mono"
                        style={{
                          backgroundColor: 'var(--bg-primary)',
                          borderColor: 'var(--border-color)',
                          color: 'var(--text-primary)',
                        }}
                      >
                        {entry.count} × {entry.type.toUpperCase()}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              {importResult && importResult.warnings.length > 0 && (
                <div
                  className="rounded border p-2 text-[11px] space-y-1"
                  style={{
                    borderColor: 'var(--status-warn)',
                    backgroundColor: 'var(--bg-primary)',
                    color: 'var(--status-warn)',
                  }}
                >
                  <div className="flex items-center gap-1 font-medium">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                    <span>{t('Uyarılar', 'Warnings')} ({importResult.warnings.length})</span>
                  </div>
                  <ul className="list-disc pl-4 space-y-0.5">
                    {importResult.warnings.map((w, idx) => (
                      <li key={idx}>{w}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div
          className="flex items-center justify-end gap-2 px-4 py-3 border-t"
          style={{
            borderColor: 'var(--border-color)',
            backgroundColor: 'var(--bg-primary)',
          }}
        >
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 rounded-md border text-xs font-medium cursor-pointer"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-color)',
              color: 'var(--text-primary)',
            }}
          >
            {t('İptal', 'Cancel')}
          </button>
          <button
            type="button"
            onClick={handleConfirmImport}
            disabled={!device}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md text-xs font-semibold transition-opacity disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
            style={{
              backgroundColor: 'var(--accent)',
              color: 'var(--text-on-accent)',
            }}
          >
            <Download className="w-3.5 h-3.5" />
            <span>{t('Cihazı İçe Aktar', 'Import Device')}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
