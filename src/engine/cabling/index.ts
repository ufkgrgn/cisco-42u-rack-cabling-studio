// ============================================================================
// Pure TypeScript Cable Auto-Router & Web Worker Pipeline Public Exports
// ============================================================================

export {
  CABLE_CATEGORY_CODE,
  type CableCategoryCode,
  type CableDuctSide,
  type CableEndpointGeometry,
  type CableRouteEndpointRef,
  type CableRouteInput,
  type CableRouteItem,
  type CableRouteOptions,
  type CableWorkerErrorResponse,
  type CableWorkerRequest,
  type CableWorkerResponse,
  type CableWorkerSuccessResponse,
  type PackedCableGeometry,
} from './types';

export {
  DEFAULT_CABLE_COLOR,
  EIA_MM_PER_U,
  EIA_U_HEIGHT_PX,
  getCableCategoryCode,
  getPackedGeometryTransferables,
  makeEndpointKey,
  parseHexColorToUint32,
  routeCablesPacked,
} from './cableRouter';

export {
  CableRouteSupersededError,
  CableWorkerClient,
  CableWorkerDisposedError,
  type CableWorkerClientOptions,
  type CableWorkerLike,
} from './cableWorkerClient';
