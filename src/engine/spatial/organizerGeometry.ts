import type { DeviceCatalogItem } from '../../core/types';

export function organizerKind(item: DeviceCatalogItem) {
  const key = [item.id, item.modelTag, item.name].join(' ').toLowerCase();
  if (/d[- ]?ring/.test(key)) return 'dring';
  if (/vertical/.test(key)) return 'vertical';
  if (/finger/.test(key)) return 'finger';
  if (/duct/.test(key)) return 'duct';
  if (/pass/.test(key)) return 'pass';
  if (/ring/.test(key)) return 'metal';
  return 'brush';
}

// Local 528-wide face. Five equal bays across the 480-wide mounting plate.
export const guideCenters = [72, 168, 264, 360, 456] as const;
