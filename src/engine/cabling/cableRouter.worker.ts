// ============================================================================
// Web Worker Entry Point for Off-Main-Thread Cable Auto-Routing
// Transfers all 7 packed TypedArray buffers zero-copy via Transferable[]
// ZERO DOM / PixiJS dependencies
// ============================================================================

import { getPackedGeometryTransferables, routeCablesPacked } from './cableRouter';
import type { CableWorkerRequest, CableWorkerResponse } from './types';

interface DedicatedCableWorkerScope {
  onmessage: ((event: { data: CableWorkerRequest }) => void) | null;
  postMessage(message: CableWorkerResponse, transfer: Transferable[]): void;
  postMessage(message: CableWorkerResponse): void;
  WorkerGlobalScope?: unknown;
}

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

/**
 * Pure message handler that routes cables and returns both the response payload
 * and the zero-copy Transferable ArrayBuffer list.
 */
export function handleCableWorkerMessage(request: CableWorkerRequest): {
  response: CableWorkerResponse;
  transfer: Transferable[];
} {
  if (!request || request.type !== 'ROUTE_CABLES') {
    return {
      response: {
        type: 'ROUTE_ERROR',
        requestId: typeof request?.requestId === 'number' ? request.requestId : -1,
        error: 'Unsupported cable worker request type',
      },
      transfer: [],
    };
  }

  const startedAt = nowMs();
  try {
    const geometry = routeCablesPacked(request.input);
    const elapsedMs = nowMs() - startedAt;
    const transfer = getPackedGeometryTransferables(geometry);
    return {
      response: {
        type: 'ROUTE_RESULT',
        requestId: request.requestId,
        geometry,
        elapsedMs,
      },
      transfer,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      response: {
        type: 'ROUTE_ERROR',
        requestId: request.requestId,
        error: message,
      },
      transfer: [],
    };
  }
}

// Attach message listener ONLY when running inside a real Web Worker context
const workerScope = globalThis as unknown as DedicatedCableWorkerScope;
if (
  typeof workerScope.WorkerGlobalScope !== 'undefined' &&
  typeof workerScope.postMessage === 'function'
) {
  workerScope.onmessage = (event: { data: CableWorkerRequest }): void => {
    const { response, transfer } = handleCableWorkerMessage(event.data);
    if (transfer.length > 0) {
      workerScope.postMessage(response, transfer);
    } else {
      workerScope.postMessage(response);
    }
  };
}
