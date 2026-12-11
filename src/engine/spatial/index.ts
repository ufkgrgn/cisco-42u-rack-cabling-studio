// ============================================================================
// Spatial Engine Barrel Exports
// ============================================================================

export {
  RACK_WIDTH_PX,
  RACK_GAP_PX,
  RACK_STRIDE_PX,
  RACK_HEADER_PX,
  RACK_FOOTER_PX,
  U_HEIGHT_PX,
  DEVICE_X_OFFSET_PX,
  DEVICE_WIDTH_PX,
  EAR_WIDTH_PX,
  CHASSIS_WIDTH_PX,
  LEFT_DUCT_X_OFFSET,
  RIGHT_DUCT_X_OFFSET,
  TOP_TRAY_Y_OFFSET_PX,
  makePortKey,
  computeRackWorldRect,
  computeDeviceWorldRect,
  computePortWorldPositions,
  buildWorldGeometryIndex,
  resolveEndpointWorldPoint,
} from './worldGeometry';

export type {
  RackWorldRect,
  DeviceWorldRect,
  PortWorldPosition,
  CatalogResolver,
  WorldGeometryIndex,
  ResolveEndpointOptions,
} from './worldGeometry';

export {
  SpatialRTree,
  distanceToSegmentSq,
  hitTestPackedCables,
} from './rtree';

export type {
  SpatialEntry,
  CableHitResult,
  IndexArray,
} from './rtree';
