import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Cable,
  Loader2,
  Maximize2,
  RotateCcw,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { PixiCanvas } from '../../engine/canvas/PixiCanvas';
import { engineBridge } from '../../engine/bridge/EngineBridge';
import type { EngineStatus, SupportedRendererType } from '../../engine/canvas/types';
import type { CableEndpoint } from '../../core/types';
import { useSelectionStore } from '../../core/state/selectionStore';

interface ValidationToastState {
  id: number;
  reason: string;
}

export const Viewport: React.FC = () => {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<PixiCanvas | null>(null);

  const [status, setStatus] = useState<EngineStatus>('initializing');
  const [rendererType, setRendererType] = useState<SupportedRendererType>('webgl');
  const [errorMessage, setErrorMessage] = useState<string>('');
  const [pendingEndpoint, setPendingEndpoint] = useState<CableEndpoint | null>(null);
  const [validationToast, setValidationToast] = useState<ValidationToastState | null>(null);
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
    if (!pendingEndpoint) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        handleCancelPending();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pendingEndpoint, handleCancelPending]);

  useEffect(() => {
    let isCancelled = false;
    let engine: PixiCanvas | null = null;

    const initEngine = async () => {
      if (!canvasRef.current || !containerRef.current) return;

      try {
        setStatus('initializing');
        engine = new PixiCanvas({
          canvas: canvasRef.current,
          container: containerRef.current,
          preference: 'webgpu',
          backgroundColor: 0x070a10,
        });
        engineRef.current = engine;

        await engine.init();

        if (isCancelled) {
          engine.destroy();
          if (engineRef.current === engine) engineRef.current = null;
          return;
        }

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

    const unsubValidationErr = engineBridge.on('cabling:validation-error', ({ reason }) => {
      if (isCancelled) return;
      if (toastTimerRef.current) {
        clearTimeout(toastTimerRef.current);
      }
      const toastId = Date.now();
      setValidationToast({ id: toastId, reason });
      toastTimerRef.current = setTimeout(() => {
        setValidationToast((prev) => (prev?.id === toastId ? null : prev));
      }, 4500);
    });

    const unsubMetrics = engineBridge.on('engine:metrics', (metrics) => {
      if (isCancelled) return;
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

    const unsubPortClick = engineBridge.on('port:click', ({ endpoint }) => {
      if (isCancelled) return;
      const sel = useSelectionStore.getState();
      sel.setActiveRack(endpoint.rackId);
      sel.select('device', endpoint.deviceInstanceId);
    });

    initEngine();

    return () => {
      isCancelled = true;
      unsubReady();
      unsubViewport();
      unsubPending();
      unsubValidationErr();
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
  }, []);

  const showMetricsHud = status === 'ready' || hasMetrics;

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
      className="flex-1 relative w-full h-full overflow-hidden select-none"
      style={{ backgroundColor: 'var(--bg-inset)' }}
    >
      {/* React 19 Owned Canvas Node */}
      <canvas
        ref={canvasRef}
        data-testid="studio-canvas"
        className="absolute inset-0 w-full h-full block touch-none"
      />

      {/* Initializing Spinner Overlay */}
      {status === 'initializing' && (
        <div
          className="absolute inset-0 flex items-center justify-center backdrop-blur-xs z-10 pointer-events-none"
          style={{ backgroundColor: 'var(--modal-backdrop)' }}
        >
          <div className="flex flex-col items-center gap-2" style={{ color: 'var(--text-muted)' }}>
            <Loader2 className="w-6 h-6 animate-spin" style={{ color: 'var(--accent)' }} />
            <span className="text-xs font-mono">Initializing GPU Viewport...</span>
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
              Renderer Initialization Failed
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
              Reload Studio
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
            Connecting from <b className="font-mono">{pendingEndpoint.portId}</b> — click target port or press Esc / Cancel
          </span>
          <button
            type="button"
            onClick={handleCancelPending}
            aria-label="Cancel cable connection"
            className="px-2 py-1 rounded border text-[11px] font-medium cursor-pointer shrink-0"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-color)',
              color: 'var(--text-primary)',
            }}
          >
            Cancel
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
            aria-label="Dismiss validation error"
            onClick={() => setValidationToast(null)}
            className="p-0.5 rounded hover:opacity-80 cursor-pointer shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Floating Touch Controls HUD (44x44px touch targets for tablets) */}
      {status === 'ready' && (
        <div className="absolute bottom-11 right-3 flex flex-col gap-1.5 z-10 select-none">
          <div
            className="flex flex-col backdrop-blur-md rounded-lg border shadow-xl overflow-hidden p-0.5 gap-0.5"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-color)',
            }}
          >
            <button
              type="button"
              onClick={() => {
                const rect = containerRef.current?.getBoundingClientRect();
                const cx = rect ? rect.width / 2 : 500;
                const cy = rect ? rect.height / 2 : 400;
                engineBridge.emit('camera:zoom', { factor: 1.25, screenAnchorX: cx, screenAnchorY: cy });
              }}
              title="Zoom In"
              aria-label="Zoom In"
              className="w-11 h-11 flex items-center justify-center rounded transition-colors cursor-pointer hover:opacity-80"
              style={{ color: 'var(--text-primary)' }}
            >
              <ZoomIn className="w-5 h-5" />
            </button>
            <button
              type="button"
              onClick={() => {
                const rect = containerRef.current?.getBoundingClientRect();
                const cx = rect ? rect.width / 2 : 500;
                const cy = rect ? rect.height / 2 : 400;
                engineBridge.emit('camera:zoom', { factor: 0.8, screenAnchorX: cx, screenAnchorY: cy });
              }}
              title="Zoom Out"
              aria-label="Zoom Out"
              className="w-11 h-11 flex items-center justify-center rounded transition-colors cursor-pointer hover:opacity-80"
              style={{ color: 'var(--text-primary)' }}
            >
              <ZoomOut className="w-5 h-5" />
            </button>
            <button
              type="button"
              onClick={() => {
                engineBridge.emit('camera:fit-all', undefined);
              }}
              title="Fit to Screen"
              aria-label="Fit to Screen"
              className="w-11 h-11 flex items-center justify-center rounded transition-colors cursor-pointer hover:opacity-80"
              style={{ color: 'var(--text-primary)' }}
            >
              <Maximize2 className="w-5 h-5" />
            </button>
            <button
              type="button"
              onClick={() => {
                const rect = containerRef.current?.getBoundingClientRect();
                const cx = rect ? rect.width / 2 : 500;
                const cy = rect ? rect.height / 2 : 400;
                engineBridge.emit('camera:zoom-to', { factor: 1.0, screenX: cx, screenY: cy });
              }}
              title="Reset Zoom (100%)"
              aria-label="Reset Zoom"
              className="w-11 h-11 flex items-center justify-center rounded transition-colors cursor-pointer hover:opacity-80"
              style={{ color: 'var(--text-primary)' }}
            >
              <RotateCcw className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* Lightweight Metrics HUD */}
      {showMetricsHud && (
        <div
          data-testid="viewport-metrics-hud"
          className="absolute bottom-3 right-3 flex items-center gap-1.5 pointer-events-none z-20 font-mono text-[10px]"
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
            ref={zoomBadgeRef}
            className="px-2 py-0.5 rounded border"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-color)',
              color: 'var(--accent)',
            }}
          >
            100%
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
