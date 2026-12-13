import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Cable,
  Loader2,
  Maximize2,
  Minus, Plus, Focus,
  X,

} from 'lucide-react';
import { getProjectIndexes, useProjectStore } from '../../core/state/projectStore';
import { endpointTitle, PortReadout } from './PortReadout';
import { PixiCanvas } from '../../engine/canvas/PixiCanvas';
import { WorkspaceNavigation } from './WorkspaceNavigation';
import { BundleMenu } from './WorkspaceControls';
import { SmartPatch } from './SmartPatch';
import {useTabs} from './ProjectTabs';
import { CanvasTools } from './CanvasTools';
import { engineBridge } from '../../engine/bridge/EngineBridge';
import type { CableViewMode } from '../../engine/cabling/types';
import type { EngineStatus, SupportedRendererType } from '../../engine/canvas/types';
import type { CableEndpoint } from '../../core/types';
import { useSelectionStore } from '../../core/state/selectionStore';
import {useToolHints} from './useToolHints';
import { useI18n } from '../i18n';

interface ValidationToastState {
  id: number;
  reason: string;
}

export const Viewport: React.FC<{ readOnly?: boolean; mode?: 'layout' | 'analysis' | 'cabling'; metrics?: boolean }> = ({ readOnly = false, mode = 'layout', metrics = false }) => {
  const { t } = useI18n();
  const containerRef = useRef<HTMLDivElement>(null);
  useEffect(()=>{
    const host=containerRef.current;
    if(!host || readOnly)return;
    let timer=0;
    function wake(event?:PointerEvent) {
      clearTimeout(timer);
      host!.classList.remove('tools-idle');
      if(event?.pointerType==='mouse' && event.target===canvasRef.current && !event.buttons)
        timer=window.setTimeout(()=>host!.classList.add('tools-idle'),3200);
    }
    const events=new AbortController();
    const signal=events.signal;
    host.addEventListener('pointermove',wake,{signal});
    host.addEventListener('pointerleave',()=>wake(),{signal});
    host.addEventListener('focusin',()=>wake(),{signal});
    host.addEventListener('pointerdown',()=>wake(),{signal});
    return ()=>{events.abort();wake();};
  },[readOnly]);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<PixiCanvas | null>(null);

  useToolHints(containerRef);
  const [status, setStatus] = useState<EngineStatus>('initializing');
  const [rendererType, setRendererType] = useState<SupportedRendererType>('webgl');
  const [errorMessage, setErrorMessage] = useState<string>('');
  const [pendingEndpoint, setPendingEndpoint] = useState<CableEndpoint | null>(null);
  const pendingLabel = React.useMemo(() => pendingEndpoint &&
    endpointTitle(pendingEndpoint,getProjectIndexes(useProjectStore.getState().project)).port,[pendingEndpoint]);
  const [validationToast, setValidationToast] = useState<ValidationToastState | null>(null);
  const [opacity, setOpacity] = useState(100);
  const analysisLayer=useSelectionStore(s=>s.analysisLayer??'power');
  useEffect(()=>{
    if(mode==='analysis'){
      engineRef.current?.updatePowerMap();
      engineRef.current?.markDirty();
    }
  },[analysisLayer,mode]);
  const projectId=useTabs(s=>s.active);
  const hoveredPort = useSelectionStore(state => state.hoveredPort);
  const cableViewMode = useSelectionStore(state => state.cableViewMode);
  const setCableViewMode = useSelectionStore(state => state.setCableViewMode);
  const [hasMetrics, setHasMetrics] = useState<boolean>(false);

  const zoomBadgeRef = useRef<HTMLSpanElement>(null);
  const racksBadgeRef = useRef<HTMLSpanElement>(null);
  const lodBadgeRef = useRef<HTMLSpanElement>(null);
  const frameMsBadgeRef = useRef<HTMLSpanElement>(null);
  const latestZoomRef = useRef<number>(1);
  const latestMetricsRef = useRef<{
    visibleRacks: number;
    totalRacks: number;
    lodTier: string;
    lastFrameMs: number;
  } | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const applyMetricsToDom = useCallback(() => {
    if (zoomBadgeRef.current) {
      zoomBadgeRef.current.textContent = `${Math.round(latestZoomRef.current * 100)}%`;
    }
    const m = latestMetricsRef.current;
    if (!m) return;
    if (racksBadgeRef.current) {
      racksBadgeRef.current.textContent = `${m.visibleRacks}/${m.totalRacks} racks`;
    }
    if (lodBadgeRef.current) {
      lodBadgeRef.current.textContent = m.lodTier.toUpperCase();
    }
    if (frameMsBadgeRef.current) {
      frameMsBadgeRef.current.textContent = `${m.lastFrameMs.toFixed(1)}ms`;
    }
  }, []);

  const handleCancelPending = useCallback(() => {
    const portInteraction = engineRef.current?.portInteraction;
    if (portInteraction && portInteraction.getPendingConnection()) {
      portInteraction.cancelPending();
    } else {
      useSelectionStore.getState().cancelConnection();
      engineBridge.emit('cabling:pending', { from: null });
    }
    setPendingEndpoint(null);
  }, []);

  useEffect(() => {
    if (readOnly) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented && !(e.target instanceof Element && e.target.closest('input,textarea,dialog,[contenteditable]'))) {
        const selection = useSelectionStore.getState();
        if (!pendingEndpoint && !selection.selectedType) return;
        selection.clearSelection();
        e.preventDefault();
        if (pendingEndpoint) handleCancelPending();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pendingEndpoint, handleCancelPending, readOnly]);

  useEffect(() => {
    let isCancelled = false;
    let engine: PixiCanvas | null = null;

    const initEngine = async () => {
      if (isCancelled || !canvasRef.current || !containerRef.current) return;

      try {
        setStatus('initializing');
        engine = new PixiCanvas({
          canvas: canvasRef.current,
          container: containerRef.current,
          preference: 'webgpu',
          backgroundAlpha: 0,
          readOnly,
        });
        engineRef.current = engine;

        await engine.init();

        if (isCancelled) {
          engine.destroy();
          if (engineRef.current === engine) engineRef.current = null;
          return;
        }

        if(!readOnly&&useSelectionStore.getState().selectedId)engine.focusActiveRack?.();
        setStatus('ready');
      } catch (err: unknown) {
        if (isCancelled) return;
        const message =
          err instanceof Error ? err.message : 'WebGL / WebGPU context creation failed.';
        console.error('[Viewport] Graphics engine failed to initialize:', err);
        setErrorMessage(message);
        setStatus('error');
      }
    };

    const unsubReady = engineBridge.on('engine:ready', ({ renderer }) => {
      if (!isCancelled) setRendererType(renderer);
    });

    const unsubViewport = engineBridge.on('viewport:change', ({ zoom }) => {
      latestZoomRef.current = zoom;
      if (zoomBadgeRef.current) {
        zoomBadgeRef.current.textContent = `${Math.round(zoom * 100)}%`;
      }
    });

    const unsubPending = engineBridge.on('cabling:pending', ({ from }) => {
      if (!isCancelled) {
        setPendingEndpoint(from);
      }
    });

    const notify = ({reason}:{reason:string}) => {
      if (isCancelled) return;
      if (toastTimerRef.current) {
        clearTimeout(toastTimerRef.current);
      }
      const toastId = Date.now();
      setValidationToast({ id: toastId, reason });
      toastTimerRef.current = setTimeout(() => {
        setValidationToast((prev) => (prev?.id === toastId ? null : prev));
      }, 4500);
    };
    const unsubValidationErr=engineBridge.on('cabling:validation-error',notify);
    const offPlacement=engineBridge.on('placement:error',notify);

    const unsubMetrics = engineBridge.on('engine:metrics', (metrics) => {
      if (isCancelled) return;
      const badge = zoomBadgeRef.current;
      if (badge && badge.dataset.lod !== metrics.lodTier) badge.dataset.lod = metrics.lodTier;
      latestMetricsRef.current = {
        visibleRacks: metrics.visibleRacks,
        totalRacks: metrics.totalRacks,
        lodTier: metrics.lodTier,
        lastFrameMs: metrics.lastFrameMs,
      };
      setHasMetrics((prev) => (prev ? prev : true));
      applyMetricsToDom();
    });

    const unsubCableSelect = engineBridge.on('cable:select', ({ cableId }) => {
      if (isCancelled) return;
      const sel = useSelectionStore.getState();
      if (cableId) {
        sel.select('cable', cableId);
      } else if (sel.selectedType === 'cable') {
        sel.clearSelection();
      }
    });

    const unsubPortClick = engineBridge.on('port:click', ({endpoint}) => {
      const selection = useSelectionStore.getState();
      if (!isCancelled && !selection.pendingConnection) selection.selectPort(endpoint);
    });

    queueMicrotask(() => void initEngine());

    return () => {
      isCancelled = true;
      unsubReady();
      unsubViewport();
      unsubPending();
      unsubValidationErr();
      offPlacement();
      unsubMetrics();
      unsubCableSelect();
      unsubPortClick();
      if (toastTimerRef.current) {
        clearTimeout(toastTimerRef.current);
        toastTimerRef.current = null;
      }
      if (engine) {
        engine.destroy();
        if (engineRef.current === engine) engineRef.current = null;
        engine = null;
      }
    };
  }, [readOnly, applyMetricsToDom]);

  const showMetricsHud = metrics && (status === 'ready' || hasMetrics);
  useEffect(() => {
    if (status === 'ready') {
      engineRef.current?.setStudioMode?.(mode);
      applyMetricsToDom();
    }
  }, [mode, status, applyMetricsToDom]);

  useEffect(() => {
    const engine = engineRef.current;
    if (status !== 'ready' || !engine?.sceneGraph || mode === 'analysis') return;
    engine.sceneGraph.cableBatchRenderer.setDensity(mode === 'layout' ? .55 : opacity / 100);
    engine.markDirty();
  }, [status, mode, opacity]);

  const zoom = (factor: number) => {
    const el = containerRef.current;
    if (!el) return;
    const screenX = el.clientWidth / 2, screenY = el.clientHeight / 2;
    if (factor === 1) engineBridge.emit('camera:zoom-to', {factor, screenX, screenY});
    else engineBridge.emit('camera:zoom', {factor, screenAnchorX: screenX, screenAnchorY: screenY});
  };

  useEffect(() => {
    if (showMetricsHud) {
      applyMetricsToDom();
    }
  }, [showMetricsHud, applyMetricsToDom]);

  return (
    <div
      ref={containerRef}
      data-testid="studio-viewport"
      data-engine-status={status}
      className="studio-workplane flex-1 relative w-full h-full overflow-hidden select-none"
    >
      {/* React 19 Owned Canvas Node */}
      <canvas
        ref={canvasRef}
        data-testid="studio-canvas"
        className="absolute inset-0 w-full h-full block touch-none"
      />

      {!readOnly && status === 'ready' && engineRef.current && !pendingEndpoint && (
        <CanvasTools key={'tools:'+projectId} engine={engineRef.current} />
      )}

      {/* Initializing Spinner Overlay */}
      {status === 'initializing' && (
        <div
          className="absolute inset-0 flex items-center justify-center backdrop-blur-xs z-10 pointer-events-none"
          style={{ backgroundColor: 'var(--modal-backdrop)' }}
        >
          <div className="flex flex-col items-center gap-2" style={{ color: 'var(--text-muted)' }}>
            <Loader2 className="w-6 h-6 animate-spin" style={{ color: 'var(--accent)' }} />
            <span className="text-xs font-mono">{t('GPU Görünümü Başlatılıyor...', 'Initializing GPU Viewport...')}</span>
          </div>
        </div>
      )}

      {/* Context Error Overlay */}
      {status === 'error' && (
        <div
          className="absolute inset-0 flex items-center justify-center z-20 p-6"
          style={{ backgroundColor: 'var(--bg-inset)' }}
        >
          <div
            className="max-w-md border rounded-lg p-5 text-center shadow-2xl"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--status-danger)',
            }}
          >
            <AlertCircle className="w-8 h-8 mx-auto mb-2" style={{ color: 'var(--status-danger)' }} />
            <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
              {t('Görüntü Motoru Başlatılamadı', 'Renderer Initialization Failed')}
            </h3>
            <p className="text-xs mt-2 mb-4 leading-relaxed font-mono" style={{ color: 'var(--text-muted)' }}>
              {errorMessage}
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-4 py-1.5 text-xs rounded font-medium transition cursor-pointer"
              style={{
                backgroundColor: 'var(--accent)',
                color: 'var(--text-on-accent)',
              }}
            >
              {t('Stüdyoyu Yenile', 'Reload Studio')}
            </button>
          </div>
        </div>
      )}

      {/* Pending Cable Connection Banner */}
      {pendingEndpoint && (
        <div
          data-testid="cabling-pending-banner"
          role="status"
          className="absolute top-3 left-1/2 -translate-x-1/2 z-30 flex items-center gap-3 px-3.5 py-2 rounded-lg border shadow-xl text-xs max-w-[92vw]"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--accent)',
            color: 'var(--text-primary)',
          }}
        >
          <Cable className="w-4 h-4 shrink-0" style={{ color: 'var(--accent)' }} />
          <span className="truncate">
            {t('Bağlantı kaynağı:', 'Connecting from')} <b className="font-mono">{pendingLabel}</b> — {t('boş bir porta tıklayın veya bırakın · İptal için Esc', 'click or drop on a free port · Esc to cancel')}
          </span>
          <button
            type="button"
            onClick={handleCancelPending}
            aria-label={t('Kablo bağlantısını iptal et', 'Cancel cable connection')}
            className="px-2 py-1 rounded border text-[11px] font-medium cursor-pointer shrink-0"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-color)',
              color: 'var(--text-primary)',
            }}
          >
            {t('İptal', 'Cancel')}
          </button>
        </div>
      )}

      {/* Cabling Validation Error Toast */}
      {validationToast && (
        <div
          data-testid="cabling-validation-toast"
          role="alert"
          className="absolute top-14 left-1/2 -translate-x-1/2 z-30 flex items-center gap-2.5 px-3.5 py-2 rounded-lg border shadow-xl text-xs max-w-[92vw]"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--status-danger)',
            color: 'var(--status-danger)',
          }}
        >
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span className="font-medium">{validationToast.reason}</span>
          <button
            type="button"
            aria-label={t('Doğrulama hatasını kapat', 'Dismiss validation error')}
            onClick={() => setValidationToast(null)}
            className="p-0.5 rounded hover:opacity-80 cursor-pointer shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Floating Touch Controls HUD (44x44px touch targets for tablets) */}
      {status === 'ready' && (
        <div className="studio-dock">
        <div className="zoom-dock">
          <button data-hint={t('Uzaklaştır', 'Zoom Out')} aria-label={t('Uzaklaştır', 'Zoom Out')} onClick={() => zoom(.8)}><Minus /></button>
          <button data-hint={t('Yakınlaştırmayı Sıfırla (%100)', 'Reset Zoom (100%)')} aria-label={t('Yakınlaştırmayı Sıfırla', 'Reset Zoom')} onClick={() => zoom(1)}><span ref={zoomBadgeRef}>100%</span></button>
          <button data-hint={t('Yakınlaştır', 'Zoom In')} aria-label={t('Yakınlaştır', 'Zoom In')} onClick={() => zoom(1.25)}><Plus /></button>
          <button aria-keyshortcuts="F" data-hint={t('Ekrana Sığdır', 'Fit to Screen')} aria-label={t('Ekrana Sığdır', 'Fit to Screen')} onClick={() => engineBridge.emit('camera:fit-all', undefined)}><Maximize2 /><span>{t('Sığdır', 'Fit')}</span></button>
          <button data-hint={t('Seçili cihaz veya aktif kabine odaklan', 'Focus selected device or active rack')} aria-label={t('Seçili cihaz veya aktif kabine odaklan', 'Focus selected device or active rack')} onClick={() => engineRef.current?.focusActiveRack()}><Focus /><span>{t('Odaklan', 'Focus')}</span></button>
        </div>
      {!readOnly && status==='ready' && engineRef.current && containerRef.current &&
        <WorkspaceNavigation key={'navigation:'+projectId} engine={engineRef.current} host={containerRef.current}/>}
      {mode === 'cabling' && !pendingEndpoint && <label className="power-legend cable-opacity" style={{pointerEvents:'auto'}}>
        <span>{t('Kablo opaklığı', 'Cable opacity')}</span>
        <input type="range" aria-label={t('Kablo opaklığı', 'Cable opacity')} min={5} max={100} value={opacity}
          onChange={event => setOpacity(Number(event.target.value))} />
        {opacity}%
      </label>}
        </div>
      )}
      {mode === 'analysis' && <div className="power-legend" style={{pointerEvents:'auto'}}>
        <select aria-label={t('Analiz haritası', 'Analysis map')} value={analysisLayer} onChange={e=>useSelectionStore.setState({analysisLayer:e.target.value as typeof analysisLayer})}>
          <option value="power">{t('Cihaz gücü · W/U', 'Device power · W/U')}</option><option value="vlan">{t('Port VLAN’ları', 'Port VLANs')}</option><option value="poe">{t('PoE bütçesi', 'PoE budget')}</option>
        </select>
        {analysisLayer==='power'?<><i/>0 – 500+</>:analysisLayer==='poe'?t('Yeşil <%80 · Sarı ≥%80 · Kırmızı >%100', 'Green <80% · Amber ≥80% · Red >100%'):t('Yapılandırılmış portlar', 'Configured ports')}
      </div>}
      {mode==='cabling' && !pendingEndpoint && status==='ready' && (
        <div className="studio-segment cable-view-modes" role="group" aria-label={t('Kablo görünüm modu', 'Cable view mode')}>
          {([
            ['realistic', t('Gerçekçi', 'Realistic')],
            ['schematic', t('Şematik', 'Schematic')],
            ['bundled', t('Demet', 'Bundled')],
            ['hidden', t('Gizli', 'Hidden')],
          ] as const).map(([id, label]) => (
            <button
              key={id}
              type="button"
              aria-pressed={cableViewMode === id}
              onClick={() => setCableViewMode(id as CableViewMode)}
            >
              {label}
            </button>
          ))}
          {cableViewMode==='bundled' && engineRef.current?.sceneGraph &&
            <BundleMenu engine={engineRef.current} renderer={engineRef.current.sceneGraph.cableBatchRenderer}/>}
        </div>
      )}
      {mode==='layout' && cableViewMode!=='realistic' && !pendingEndpoint && status==='ready' && (
        <button
          type="button"
          className="cable-mode-badge"
          onClick={() => setCableViewMode('realistic')}
        >
          {t('Kablolar:', 'Cables:')} {cableViewMode === 'schematic' ? t('Şematik', 'schematic') : cableViewMode === 'bundled' ? t('Demet', 'bundled') : t('Gizli', 'hidden')} · {t('Gerçekçiyi göster', 'Show realistic')}
        </button>
      )}
      {mode!=='analysis' && !readOnly && status==='ready' && <SmartPatch trigger={mode==='cabling' && !pendingEndpoint} engine={engineRef.current}/>}
      {!readOnly && !pendingEndpoint && hoveredPort && mode !== 'analysis' && engineRef.current && containerRef.current && (
        <PortReadout ep={hoveredPort} engine={engineRef.current} host={containerRef.current} />
      )}

      {/* Lightweight Metrics HUD */}
      {showMetricsHud && (
        <div
          data-testid="viewport-metrics-hud"
          className="absolute bottom-20 right-3 flex items-center gap-1.5 pointer-events-none z-20 font-mono text-[10px]"
        >
          <span
            className="px-2 py-0.5 rounded border"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-color)',
              color: 'var(--text-muted)',
            }}
          >
            {rendererType.toUpperCase()}
          </span>
          <span
            ref={racksBadgeRef}
            className="px-2 py-0.5 rounded border hidden sm:inline"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-color)',
              color: 'var(--text-muted)',
            }}
          >
            0/0 racks
          </span>
          <span
            ref={lodBadgeRef}
            className="px-2 py-0.5 rounded border hidden md:inline"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-color)',
              color: 'var(--text-muted)',
            }}
          >
            STANDARD
          </span>
          <span
            ref={frameMsBadgeRef}
            className="px-2 py-0.5 rounded border hidden md:inline"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-color)',
              color: 'var(--status-ok)',
            }}
          >
            0.0ms
          </span>
        </div>
      )}
    </div>
  );
};
