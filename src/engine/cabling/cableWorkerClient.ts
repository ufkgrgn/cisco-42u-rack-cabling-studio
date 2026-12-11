// ============================================================================
// Off-Main-Thread Cable Router Client with Latest-Wins Sequencing
// Automatically falls back to synchronous routing when Worker is unavailable
// ZERO DOM / PixiJS dependencies
// ============================================================================

import { routeCablesPacked } from './cableRouter';
import type {
  CableRouteInput,
  CableWorkerRequest,
  CableWorkerResponse,
  PackedCableGeometry,
} from './types';

export interface CableWorkerLike {
  onmessage: ((event: { data: CableWorkerResponse }) => void) | null;
  onerror: ((event: { message?: string }) => void) | null;
  postMessage(message: CableWorkerRequest): void;
  terminate(): void;
}

export interface CableWorkerClientOptions {
  /** Optional custom worker factory (for tests or custom bundler wiring) */
  workerFactory?: () => CableWorkerLike | null;
  /** Force synchronous in-thread routing even when Worker exists */
  forceSync?: boolean;
}

export class CableRouteSupersededError extends Error {
  public readonly supersededRequestId: number;
  public readonly latestRequestId: number;

  constructor(supersededRequestId: number, latestRequestId: number) {
    super(
      `Cable route request #${supersededRequestId} was superseded by #${latestRequestId}`
    );
    this.name = 'CableRouteSupersededError';
    this.supersededRequestId = supersededRequestId;
    this.latestRequestId = latestRequestId;
  }
}

export class CableWorkerDisposedError extends Error {
  constructor() {
    super('CableWorkerClient has been disposed');
    this.name = 'CableWorkerDisposedError';
  }
}

interface PendingRouteRequest {
  requestId: number;
  resolve: (geometry: PackedCableGeometry) => void;
  reject: (reason: Error) => void;
}

function createDefaultWorker(): CableWorkerLike | null {
  if (typeof Worker === 'undefined') {
    return null;
  }
  try {
    return new Worker(new URL('./cableRouter.worker.ts', import.meta.url), {
      type: 'module',
    }) as unknown as CableWorkerLike;
  } catch {
    // Restricted CSP / non-module runtime / headless fallback
    return null;
  }
}

/**
 * Manages off-main-thread cable routing via Web Worker with:
 * - Monotonic `requestId` latest-wins sequencing (stale responses dropped)
 * - Automatic synchronous fallback when `Worker` is unavailable or blocked
 * - Clean `dispose()` teardown with zero leaked handles
 */
export class CableWorkerClient {
  private worker: CableWorkerLike | null = null;
  private latestRequestId = 0;
  private pending: PendingRouteRequest | null = null;
  private disposed = false;

  constructor(options?: CableWorkerClientOptions) {
    if (!options?.forceSync) {
      const factory = options?.workerFactory ?? createDefaultWorker;
      try {
        this.worker = factory();
      } catch {
        this.worker = null;
      }
    }

    if (this.worker) {
      this.worker.onmessage = (event: { data: CableWorkerResponse }): void => {
        this.handleWorkerMessage(event.data);
      };
      this.worker.onerror = (event: { message?: string }): void => {
        this.handleWorkerError(event?.message);
      };
    }
  }

  public getMode(): 'worker' | 'sync' {
    return this.worker !== null ? 'worker' : 'sync';
  }

  public isDisposed(): boolean {
    return this.disposed;
  }

  public getLatestRequestId(): number {
    return this.latestRequestId;
  }

  /**
   * Route cables off-main-thread (or synchronously in fallback mode).
   * If a newer `route()` call is issued before an earlier worker request resolves,
   * the older request is superseded and any stale worker response is dropped.
   */
  public route(input: CableRouteInput): Promise<PackedCableGeometry> {
    if (this.disposed) {
      return Promise.reject(new CableWorkerDisposedError());
    }

    const requestId = ++this.latestRequestId;

    // Synchronous fallback path (Node / Vitest / restricted CSP)
    if (!this.worker) {
      try {
        const geometry = routeCablesPacked(input);
        return Promise.resolve(geometry);
      } catch (err) {
        return Promise.reject(err instanceof Error ? err : new Error(String(err)));
      }
    }

    // Supersede any in-flight request (latest-wins)
    if (this.pending) {
      const prev = this.pending;
      this.pending = null;
      prev.reject(new CableRouteSupersededError(prev.requestId, requestId));
    }

    return new Promise<PackedCableGeometry>((resolve, reject) => {
      this.pending = { requestId, resolve, reject };
      const message: CableWorkerRequest = {
        type: 'ROUTE_CABLES',
        requestId,
        input,
      };
      try {
        this.worker?.postMessage(message);
      } catch (err) {
        if (this.pending && this.pending.requestId === requestId) {
          this.pending = null;
        }
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  /**
   * Terminate the underlying Web Worker and reject any in-flight request cleanly.
   */
  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    if (this.pending) {
      const active = this.pending;
      this.pending = null;
      active.reject(new CableWorkerDisposedError());
    }

    if (this.worker) {
      this.worker.onmessage = null;
      this.worker.onerror = null;
      this.worker.terminate();
      this.worker = null;
    }
  }

  private handleWorkerMessage(response: CableWorkerResponse): void {
    if (this.disposed || !response) return;

    // Drop stale responses whose requestId is no longer the latest
    if (response.requestId !== this.latestRequestId) {
      return;
    }

    if (!this.pending || this.pending.requestId !== response.requestId) {
      return;
    }

    const active = this.pending;
    this.pending = null;

    if (response.type === 'ROUTE_RESULT') {
      active.resolve(response.geometry);
    } else {
      active.reject(new Error(response.error || 'Cable routing worker failed'));
    }
  }

  private handleWorkerError(message?: string): void {
    if (this.disposed) return;
    if (this.pending) {
      const active = this.pending;
      this.pending = null;
      active.reject(new Error(message || 'Cable router worker encountered an error'));
    }
  }
}
