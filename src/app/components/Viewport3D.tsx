import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Box,
  DoorClosed,
  DoorOpen,
  Focus, Maximize, Minimize,
  Loader2,
  Moon,
  Sun,
} from 'lucide-react';
import { useSelectionStore } from '../../core/state/selectionStore';
import { useI18n } from '../i18n';
import { RackViewer3D } from '../../engine/viewer3d/RackViewer3D';
import type {
  CameraPreset3D,
  DepthOverflowIssue,
  LightingMode3D,
  Viewer3DMetrics,
} from '../../engine/viewer3d/types';

type Viewer3DStatus = 'initializing' | 'ready' | 'error';

const CAMERA_PRESETS: ReadonlyArray<{ id: CameraPreset3D; tr: string; en: string; trTitle: string; enTitle: string }> = [
  { id: 'iso', tr: 'İzo', en: 'Iso', trTitle: 'İzometrik Görünüm', enTitle: 'Isometric View' },
  { id: 'front', tr: 'Ön', en: 'Front', trTitle: 'Ön Görünüm', enTitle: 'Front View' },
  { id: 'rear', tr: 'Arka', en: 'Rear', trTitle: 'Arka Görünüm', enTitle: 'Rear View' },
  { id: 'top', tr: 'Üst', en: 'Top', trTitle: 'Üstten Görünüm', enTitle: 'Top View' },
  { id: 'focus', tr: 'Odak', en: 'Focus', trTitle: 'Seçili Kabin / Cihaza Odaklan', enTitle: 'Focus Selected Rack / Device' },
];

export const Viewport3D: React.FC = () => {
  const { t } = useI18n();
  const containerRef = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<RackViewer3D | null>(null);
  const overflowCursorRef = useRef<number>(0);

  const [presenting, setPresenting] = useState(false);
  useEffect(() => {
    const onEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setPresenting(false);
    };
    window.addEventListener('keydown', onEscape);
    return () => window.removeEventListener('keydown', onEscape);
  }, []);
  const [status, setStatus] = useState<Viewer3DStatus>('initializing');
  const [errorMessage, setErrorMessage] = useState<string>('');
  const [activePreset, setActivePreset] = useState<CameraPreset3D>('iso');
  const [doorsOpen, setDoorsOpen] = useState<boolean>(false);
  const [lightingMode, setLightingMode] = useState<LightingMode3D>('studio');
  const [depthOverflows, setDepthOverflows] = useState<readonly DepthOverflowIssue[]>([]);
  const [metrics, setMetrics] = useState<Viewer3DMetrics | null>(null);

  useEffect(() => {
    let instance: RackViewer3D | null = null;

    const mountViewer = () => {
      if (!containerRef.current) return;
      try {
        setStatus('initializing');
        instance = new RackViewer3D({
          container: containerRef.current,
          initialLighting: 'studio',
          initialDoorsOpen: false,
          onMetrics: (nextMetrics) => {
            setMetrics(nextMetrics);
          },
          onDepthOverflows: (issues) => {
            setDepthOverflows(issues);
            overflowCursorRef.current = 0;
          },
        });
        viewerRef.current = instance;
        setDepthOverflows(instance.getDepthOverflows());
        setMetrics(instance.getMetrics());
        setStatus('ready');
      } catch (err: unknown) {
        const msg =
          err instanceof Error ? err.message : 'WebGL 3D context creation failed.';
        setErrorMessage(msg);
        setStatus('error');
      }
    };

    mountViewer();

    return () => {
      if (instance) {
        instance.dispose();
        if (viewerRef.current === instance) {
          viewerRef.current = null;
        }
        instance = null;
      }
    };
  }, []);

  const handleSelectPreset = useCallback((preset: CameraPreset3D) => {
    setActivePreset(preset);
    viewerRef.current?.setCameraPreset(preset);
  }, []);

  const handleToggleDoors = useCallback(() => {
    setDoorsOpen((prev) => {
      const next = !prev;
      viewerRef.current?.setDoorsOpen(next);
      return next;
    });
  }, []);

  const handleToggleLighting = useCallback(() => {
    setLightingMode((prev) => {
      const next: LightingMode3D = prev === 'studio' ? 'datacenter' : 'studio';
      viewerRef.current?.setLightingMode(next);
      return next;
    });
  }, []);

  const handleFocusDepthOverflow = useCallback(() => {
    if (depthOverflows.length === 0) return;
    const idx = overflowCursorRef.current % depthOverflows.length;
    overflowCursorRef.current = (idx + 1) % depthOverflows.length;
    const issue = depthOverflows[idx];
    if (!issue) return;

    const sel = useSelectionStore.getState();
    sel.setActiveRack(issue.rackId);
    sel.select('device', issue.deviceInstanceId);
    setActivePreset('focus');
    viewerRef.current?.setCameraPreset('focus');
  }, [depthOverflows]);

  return (
    <div
      data-testid="studio-viewport-3d"
      data-viewer-status={status}
      className={presenting ? 'fixed inset-0 z-50 overflow-hidden' : 'flex-1 relative w-full h-full overflow-hidden select-none'}
      style={{ backgroundColor: 'var(--bg-inset)' }}
    >
      {/* WebGL / Three.js Mount Container */}
      <div
        ref={containerRef}
        data-testid="viewer3d-canvas-container"
        className="w-full h-full"
      />

      <button className="presentation" aria-label={t('Sunum modu', 'Presentation mode')} title={t('Sunum modu (Çıkmak için Esc)', 'Presentation mode (Esc to exit)')}
        aria-pressed={presenting} onClick={() => setPresenting(!presenting)}>
        {presenting ? <Minimize size={17}/> : <Maximize size={17}/>}
      </button>
      {/* Initializing Overlay */}
      {status === 'initializing' && (
        <div
          className="absolute inset-0 flex flex-col items-center justify-center backdrop-blur-sm z-20"
          style={{ backgroundColor: 'var(--bg-inset)', color: 'var(--text-primary)' }}
        >
          <Loader2 className="w-7 h-7 animate-spin mb-2.5" style={{ color: 'var(--accent)' }} />
          <p className="text-xs font-medium tracking-wide">{t('3D WebGL Sahnesi Yükleniyor...', 'Loading 3D WebGL Scene...')}</p>
        </div>
      )}

      {/* Graceful WebGL Fallback Overlay */}
      {status === 'error' && (
        <div
          data-testid="viewer3d-error-fallback"
          role="alert"
          className="absolute inset-0 flex flex-col items-center justify-center p-6 text-center z-20"
          style={{ backgroundColor: 'var(--bg-inset)', color: 'var(--text-primary)' }}
        >
          <Box className="w-10 h-10 mb-3" style={{ color: 'var(--status-warn)' }} />
          <h3 className="text-sm font-semibold mb-1">{t('3D WebGL Görünümü Kullanılamıyor', '3D WebGL View Unavailable')}</h3>
          <p className="text-xs max-w-md mb-3" style={{ color: 'var(--text-muted)' }}>
            {errorMessage || t('Tarayıcı veya GPU ortamında WebGL bağlamı başlatılamadı.', 'Failed to initialize WebGL context in browser or GPU environment.')}
          </p>
          <span
            className="text-[11px] px-2.5 py-1 rounded border"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-color)',
              color: 'var(--text-muted)',
            }}
          >
            {t('2D görünümüne geçerek kabin ve kablolama düzenlemelerine devam edebilirsiniz.', 'Switch back to 2D view to continue editing racks and cabling.')}
          </span>
        </div>
      )}

      {/* Top-Left 3D Pro Controls HUD */}
      <div
        data-testid="viewer3d-controls-hud"
        className="absolute top-3 left-3 z-10 flex flex-wrap items-center gap-1.5"
      >
        <div
          className="flex items-center gap-1 p-1 rounded-lg border backdrop-blur shadow-lg"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-color)',
          }}
        >
          {CAMERA_PRESETS.map((preset) => {
            const isActive = activePreset === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                data-testid={`viewer3d-preset-${preset.id}`}
                onClick={() => handleSelectPreset(preset.id)}
                title={t(preset.trTitle, preset.enTitle)}
                className="px-2 py-1 rounded text-[11px] font-medium transition-colors cursor-pointer inline-flex items-center gap-1"
                style={{
                  backgroundColor: isActive ? 'var(--accent)' : 'transparent',
                  color: isActive ? 'var(--text-on-accent)' : 'var(--text-primary)',
                }}
              >
                {preset.id === 'focus' && <Focus className="w-3 h-3" />}
                <span>{t(preset.tr, preset.en)}</span>
              </button>
            );
          })}
        </div>

        <button
          type="button"
          data-testid="viewer3d-doors-toggle"
          onClick={handleToggleDoors}
          aria-pressed={doorsOpen}
          title={doorsOpen ? t('Kabin Kapaklarını Kapat', 'Close Rack Doors') : t('Kabin Kapaklarını Aç', 'Open Rack Doors')}
          className="px-2.5 py-1.5 rounded-lg border backdrop-blur shadow-lg text-[11px] font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors"
          style={{
            backgroundColor: doorsOpen ? 'var(--accent)' : 'var(--bg-surface)',
            borderColor: 'var(--border-color)',
            color: doorsOpen ? 'var(--text-on-accent)' : 'var(--text-primary)',
          }}
        >
          {doorsOpen ? <DoorOpen className="w-3.5 h-3.5" /> : <DoorClosed className="w-3.5 h-3.5" />}
          <span>{t('Kapak', 'Doors')}</span>
        </button>

        <button
          type="button"
          data-testid="viewer3d-lighting-toggle"
          onClick={handleToggleLighting}
          aria-pressed={lightingMode === 'datacenter'}
          title={t('Stüdyo / Veri Merkezi Aydınlatması', 'Studio / Datacenter Lighting')}
          className="px-2.5 py-1.5 rounded-lg border backdrop-blur shadow-lg text-[11px] font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-color)',
            color: 'var(--text-primary)',
          }}
        >
          {lightingMode === 'studio' ? (
            <Sun className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />
          ) : (
            <Moon className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />
          )}
          <span>{lightingMode === 'studio' ? t('Stüdyo', 'Studio') : t('Veri Merkezi', 'Datacenter')}</span>
        </button>

        {depthOverflows.length > 0 && (
          <button
            type="button"
            data-testid="viewer3d-depth-overflow-badge"
            onClick={handleFocusDepthOverflow}
            title={t('Derinlik aşımı olan cihaza odaklan', 'Focus device with depth overflow')}
            className="px-2.5 py-1.5 rounded-lg border shadow-lg text-[11px] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--status-danger)',
              color: 'var(--status-danger)',
            }}
          >
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            <span>{t('Derinlik Aşımı', 'Depth Overflow')} ({depthOverflows.length})</span>
          </button>
        )}
      </div>

      {/* Bottom-Left Demand-Driven Metrics Pill */}
      {metrics && (
        <div
          data-testid="viewer3d-metrics-hud"
          className="absolute bottom-3 left-3 z-10 px-2.5 py-1 rounded border backdrop-blur text-[10px] font-mono flex items-center gap-2 shadow-lg pointer-events-none"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-color)',
            color: 'var(--text-muted)',
          }}
        >
          <span className="font-semibold" style={{ color: 'var(--accent)' }}>
            3D WebGL
          </span>
          <span>•</span>
          <span>{metrics.drawCalls} {t('çizim', 'draw')}</span>
          <span>•</span>
          <span>{metrics.renderCount} {t('kare', 'render')}</span>
          <span>•</span>
          <span
            style={{
              color: metrics.idle ? 'var(--status-ok)' : 'var(--status-warn)',
            }}
          >
            {metrics.idle ? t('Boşta', 'Idle') : t('Aktif', 'Active')}
          </span>
        </div>
      )}
    </div>
  );
};
