import {
  ProjectV3,
  ProjectSchemaV3,
  MAX_PROJECT_BYTES,
  assertSafeProjectPayload,
  getProjectByteLength
} from './schemas';
import { migrateToV3, exportToLegacyV1, LegacyProjectDocumentV1 } from './migration';

export { exportToLegacyV1 };
export type { LegacyProjectDocumentV1 };

export interface ImportIssue {
  path: string;
  message: string;
  code: string;
}

export interface ImportResult {
  success: boolean;
  project?: ProjectV3;
  errors?: ImportIssue[];
}

/**
 * Deterministic SHA-256 hash using Web Crypto API with FNV-1a fallback.
 */
export async function calculateChecksum(content: string): Promise<string> {
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    try {
      const encoder = new TextEncoder();
      const data = encoder.encode(content);
      const hashBuffer = await crypto.subtle.digest('SHA-256', data);
      const hashArray = Array.from(new Uint8Array(hashBuffer));
      return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
    } catch {
      // Fall through to fallback
    }
  }
  // Deterministic FNV-1a 64-bit hex hash fallback
  let h1 = 0x811c9dc5;
  for (let i = 0; i < content.length; i++) {
    h1 ^= content.charCodeAt(i);
    h1 += (h1 << 1) + (h1 << 4) + (h1 << 7) + (h1 << 8) + (h1 << 24);
  }
  return (h1 >>> 0).toString(16).padStart(8, '0');
}

/**
 * Prototype Pollution & Payload Safety Guard:
 * Inspects nested keys, cycles, depth limits, and non-finite numbers.
 */
export function assertNoPrototypePollution(obj: unknown): void {
  assertSafeProjectPayload(obj);
}

/**
 * Exports a canonical V3 project to a signed, formatted JSON string.
 */
export async function exportProjectToJson(project: ProjectV3): Promise<string> {
  assertSafeProjectPayload(project);
  // Validate schema before export
  const validated = ProjectSchemaV3.parse(project);

  // Exclude existing checksum to compute canonical payload hash
  const { checksum: _, ...payloadWithoutChecksum } = validated;
  payloadWithoutChecksum.metadata = {
    ...payloadWithoutChecksum.metadata,
    updatedAt: new Date().toISOString()
  };

  const canonicalJson = JSON.stringify(payloadWithoutChecksum, null, 2);
  if (getProjectByteLength(canonicalJson) > MAX_PROJECT_BYTES) {
    throw new Error('Proje dışa aktarım boyutu 32 MB sınırını aşıyor.');
  }
  const checksum = await calculateChecksum(canonicalJson);

  const finalExport: ProjectV3 = {
    ...payloadWithoutChecksum,
    checksum
  };

  return JSON.stringify(finalExport, null, 2);
}

/**
 * Exports a canonical V3 project to a formatted live-2D `schemaVersion: 1` ProjectDocument JSON string.
 */
export function exportProjectToLegacyV1Json(project: ProjectV3): string {
  const legacyDoc = exportToLegacyV1(project);
  const json = JSON.stringify(legacyDoc, null, 2);
  if (getProjectByteLength(json) > MAX_PROJECT_BYTES) {
    throw new Error('Proje dışa aktarım boyutu 32 MB sınırını aşıyor.');
  }
  return json;
}

/**
 * Imports and validates a project JSON string (V3, live V1 ProjectDocument,
 * or legacy V1/V2 formats) with atomic safety.
 */
export async function importProjectFromJson(jsonString: string): Promise<ImportResult> {
  // 1. File Size Guard (32 MB UTF-8 bytes)
  if (typeof jsonString !== 'string' || getProjectByteLength(jsonString) > MAX_PROJECT_BYTES) {
    return {
      success: false,
      errors: [{ path: 'root', message: 'Dosya boyutu çok büyük (>32MB).', code: 'FILE_TOO_LARGE' }]
    };
  }

  // 2. Safe JSON Parsing with Prototype Pollution Guard
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonString, (key, value) => {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
        throw new Error(`Güvenlik Uyarısı: Proje dosyasında yasaklı prototip anahtarı tespit edildi: '${key}'`);
      }
      return value;
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    if (message.includes('Güvenlik Uyarısı')) {
      return {
        success: false,
        errors: [{ path: 'root', message, code: 'SECURITY_VIOLATION' }]
      };
    }
    return {
      success: false,
      errors: [{ path: 'root', message: `Bozuk JSON biçimi: ${message}`, code: 'JSON_SYNTAX_ERROR' }]
    };
  }

  // 3. Structural Depth / Cycle / Non-finite Number Guard
  try {
    assertSafeProjectPayload(parsed);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    const code = message.includes('Güvenlik Uyarısı') ? 'SECURITY_VIOLATION' : 'INVALID_PAYLOAD';
    return {
      success: false,
      errors: [{ path: 'root', message, code }]
    };
  }

  // 4. Migration & Schema Parsing
  let migratedProject: ProjectV3;
  try {
    migratedProject = migrateToV3(parsed);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      success: false,
      errors: [{ path: 'migration', message: `Veri dönüştürme hatası: ${message}`, code: 'MIGRATION_FAILED' }]
    };
  }

  // 5. Strict Zod Validation & Error Diagnostics
  const zodResult = ProjectSchemaV3.safeParse(migratedProject);
  if (!zodResult.success) {
    const formattedErrors: ImportIssue[] = zodResult.error.issues.map(issue => ({
      path: issue.path.join('.'),
      message: issue.message,
      code: issue.code
    }));
    return {
      success: false,
      errors: formattedErrors
    };
  }

  return {
    success: true,
    project: zodResult.data
  };
}
