// ============================================================================
// PortAtlas: Shared Lazy-Cached PixiJS v8 GraphicsContext Connector Atlas
// Reuses procedural connector geometry across hundreds of devices to minimize
// GPU memory & triangulation overhead.
// ============================================================================

import { Graphics, GraphicsContext } from 'pixi.js';
import type { PortType } from '../../core/types';

export { rj45Width } from './FaceplateArtwork';

export type PortGlyphKey =
  | 'rj45'
  | 'sfp'
  | 'qsfp'
  | 'lc'
  | 'sc'
  | 'mpo'
  | 'c13'
  | 'c19'
  | 'terminal'
  | 'dac'
  | 'generic';

export interface PortGlyphSpec {
  readonly key: PortGlyphKey;
  readonly width: number;
  readonly height: number;
  readonly fillColor: number;
  readonly strokeColor: number;
  readonly innerColor: number;
  readonly ledColor?: number;
}

export const PORT_GLYPH_SPECS: Readonly<Record<PortGlyphKey, PortGlyphSpec>> = {
  rj45: {
    key: 'rj45',
    width: 10,
    height: 10,
    fillColor: 0x0f172a,
    strokeColor: 0xa4b2b7,
    innerColor: 0x020617,
    ledColor: 0x677c68,
  },
  sfp: {
    key: 'sfp',
    width: 10,
    height: 11,
    fillColor: 0x334155,
    strokeColor: 0x94a3b8,
    innerColor: 0x0b1220,
    ledColor: 0x657a81,
  },
  qsfp: {
    key: 'qsfp',
    width: 14,
    height: 11,
    fillColor: 0x334155,
    strokeColor: 0xb1bfc4,
    innerColor: 0x0b1220,
    ledColor: 0x657a81,
  },
  lc: {
    key: 'lc',
    width: 10,
    height: 9,
    fillColor: 0x0e7490,
    strokeColor: 0x38bdf8,
    innerColor: 0x020617,
  },
  sc: {
    key: 'sc',
    width: 12,
    height: 10,
    fillColor: 0x1d4ed8,
    strokeColor: 0x60a5fa,
    innerColor: 0x020617,
  },
  mpo: {
    key: 'mpo',
    width: 11,
    height: 9,
    fillColor: 0x6d28d9,
    strokeColor: 0xc084fc,
    innerColor: 0x020617,
  },
  c13: {
    key: 'c13',
    width: 12,
    height: 10,
    fillColor: 0x1e293b,
    strokeColor: 0xf59e0b,
    innerColor: 0x020617,
  },
  c19: {
    key: 'c19',
    width: 14,
    height: 11,
    fillColor: 0x1e293b,
    strokeColor: 0xf97316,
    innerColor: 0x020617,
  },
  terminal: {
    key: 'terminal',
    width: 10,
    height: 10,
    fillColor: 0x172554,
    strokeColor: 0x60a5fa,
    innerColor: 0x090e16,
  },
  dac: {
    key: 'dac',
    width: 11,
    height: 11,
    fillColor: 0x1e293b,
    strokeColor: 0x14b8a6,
    innerColor: 0x0f766e,
    ledColor: 0x2dd4bf,
  },
  generic: {
    key: 'generic',
    width: 10,
    height: 10,
    fillColor: 0x1e293b,
    strokeColor: 0x64748b,
    innerColor: 0x090e16,
  },
};

const graphicsContextCache = new Map<PortGlyphKey, GraphicsContext>();

/**
 * Maps any domain PortType (or raw connector string) to its canonical atlas glyph key.
 */
export function resolvePortGlyphKey(portType: PortType | string): PortGlyphKey {
  const normalized = String(portType).toLowerCase();
  switch (normalized) {
    case 'rj45':
      return 'rj45';
    case 'sfp':
    case 'sfp+':
    case 'sfp28':
      return 'sfp';
    case 'qsfp+':
    case 'qsfp28':
      return 'qsfp';
    case 'lc':
      return 'lc';
    case 'sc':
      return 'sc';
    case 'mpo':
      return 'mpo';
    case 'c13':
    case 'c14':
      return 'c13';
    case 'c19':
    case 'c20':
      return 'c19';
    case 'terminal':
      return 'terminal';
    case 'dac':
      return 'dac';
    default:
      return 'generic';
  }
}

/**
 * Returns the immutable geometry/color descriptor for a given connector type.
 */
export function getPortGlyphSpec(portType: PortType | string): PortGlyphSpec {
  return PORT_GLYPH_SPECS[resolvePortGlyphKey(portType)];
}

/**
 * Builds a centered (origin at 0,0) procedural GraphicsContext for a connector family.
 */
function buildPortGraphicsContext(spec: PortGlyphSpec): GraphicsContext {
  const ctx = new GraphicsContext();
  const hw = spec.width / 2;
  const hh = spec.height / 2;

  // Outer connector shell
  ctx
    .roundRect(-hw, -hh, spec.width, spec.height, 1.2)
    .fill({ color: spec.fillColor })
    .stroke({ color: spec.strokeColor, width: 0.75 });

  switch (spec.key) {
    case 'rj45': {
      // Recessed jack cavity + top latch tab
      ctx.rect(-hw + 1.5, -hh + 2.5, spec.width - 3, spec.height - 4).fill({ color: spec.innerColor });
      ctx.rect(-2, -hh + 1, 4, 1.8).fill({ color: spec.innerColor });
      for (let pin = 0; pin < 8; pin++) {
        ctx.rect(-3.25 + pin * .88, 1.4, .42, 2.2);
      }
      ctx.fill({ color: 0xd7b46c });
      // Link/activity LED
      if (spec.ledColor !== undefined) {
        ctx.circle(hw - 2, -hh + 1.8, 1).fill({ color: spec.ledColor });
      }
      break;
    }

    case 'sfp': {
      ctx.rect(-hw + .6, hh - 2, spec.width - 1.2, 1).fill(0xc1ccd3);
      // Optical cage aperture
      ctx.rect(-hw + 1.5, -hh + 2.5, spec.width - 3, spec.height - 4.5).fill({ color: spec.innerColor });
      if (spec.ledColor !== undefined) {
        ctx.circle(0, -hh + 1.4, 1).fill({ color: spec.ledColor });
      }
      break;
    }

    case 'qsfp': {
      // Wide 4-lane cage aperture + dual status LEDs
      ctx.rect(-hw + 1.5, -hh + 2.5, spec.width - 3, spec.height - 4.5).fill({ color: spec.innerColor });
      if (spec.ledColor !== undefined) {
        ctx.circle(-2.5, -hh + 1.4, 1).fill({ color: spec.ledColor });
        ctx.circle(2.5, -hh + 1.4, 1).fill({ color: spec.ledColor });
      }
      break;
    }

    case 'lc': {
      // Duplex twin ferrule bores
      ctx.rect(-hw + 1.5, -hh + 2, 2.8, spec.height - 4).fill({ color: spec.innerColor });
      ctx.rect(hw - 4.3, -hh + 2, 2.8, spec.height - 4).fill({ color: spec.innerColor });
      break;
    }

    case 'sc': {
      // Square push-pull ceramic sleeve
      ctx.rect(-hw + 2.5, -hh + 2, spec.width - 5, spec.height - 4).fill({ color: spec.innerColor });
      break;
    }

    case 'mpo': {
      // Wide ribbon fiber aperture
      ctx.rect(-hw + 1.5, -hh + 2.5, spec.width - 3, spec.height - 5).fill({ color: spec.innerColor });
      break;
    }

    case 'c13': {
      // IEC C13/C14 3-prong trapezoidal socket slots
      ctx.rect(-1, -hh + 1.8, 2, 2.5).fill({ color: spec.innerColor });
      ctx.rect(-hw + 2.2, 0.5, 2, 2.8).fill({ color: spec.innerColor });
      ctx.rect(hw - 4.2, 0.5, 2, 2.8).fill({ color: spec.innerColor });
      break;
    }

    case 'c19': {
      // IEC C19/C20 3 horizontal high-current blade slots
      ctx.rect(-1.5, -hh + 1.8, 3, 2).fill({ color: spec.innerColor });
      ctx.rect(-hw + 2, 0.8, 3.2, 2).fill({ color: spec.innerColor });
      ctx.rect(hw - 5.2, 0.8, 3.2, 2).fill({ color: spec.innerColor });
      break;
    }

    case 'terminal': {
      // Console serial recess
      ctx.rect(-hw + 2, -hh + 2, spec.width - 4, spec.height - 4).fill({ color: spec.innerColor });
      break;
    }

    case 'dac': {
      // Twinax cage + pull-tab bar
      ctx.rect(-hw + 1.5, -hh + 2.2, spec.width - 3, spec.height - 4.4).fill({ color: spec.innerColor });
      if (spec.ledColor !== undefined) {
        ctx.rect(-3, hh - 2.2, 6, 1.2).fill({ color: spec.ledColor });
      }
      break;
    }

    case 'generic': {
      ctx.rect(-hw + 2, -hh + 2, spec.width - 4, spec.height - 4).fill({ color: spec.innerColor });
      break;
    }
  }

  return ctx;
}

/**
 * Returns the shared lazy-cached PixiJS v8 GraphicsContext for a connector type.
 * Multiple Graphics instances sharing the same context reuse one GPU geometry build.
 */
export function getPortGraphicsContext(portType: PortType | string): GraphicsContext {
  const key = resolvePortGlyphKey(portType);
  const existing = graphicsContextCache.get(key);
  if (existing && !existing.destroyed) {
    return existing;
  }
  const spec = PORT_GLYPH_SPECS[key];
  const created = buildPortGraphicsContext(spec);
  graphicsContextCache.set(key, created);
  return created;
}

/**
 * Instantiates a lightweight Graphics node referencing the shared PortAtlas context
 * positioned at centered local coordinates (x, y).
 */
export function createPortGlyph(
  portType: PortType | string,
  x = 0,
  y = 0,
  label?: string
): Graphics {
  const glyph = new Graphics({ context: getPortGraphicsContext(portType) });
  glyph.position.set(x, y);
  if (label !== undefined) {
    glyph.label = label;
  }
  return glyph;
}

/**
 * Returns the current count of live cached GraphicsContext entries in the atlas.
 */
export function getPortAtlasCacheSize(): number {
  return graphicsContextCache.size;
}

/**
 * Destroys all cached GraphicsContext instances and resets the atlas cache.
 * Intended for test teardown or full engine disposal.
 */
export function clearPortAtlasCache(): void {
  for (const ctx of graphicsContextCache.values()) {
    if (!ctx.destroyed) {
      ctx.destroy();
    }
  }
  graphicsContextCache.clear();
}
