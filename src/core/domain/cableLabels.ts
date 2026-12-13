/** Allocate once per batch. Never rename existing references on import or delete. */
export function cableNumbering(existing: ReadonlyMap<string, unknown>) {
  let serial = 1;
  return () => {
    let id: string;
    do { id = 'CBL-' + String(serial++).padStart(3,'0'); } while (existing.has(id));
    return id;
  };
}

/** Compact display only for machine-generated identifiers. Stable across sorting and edits. */
export function cableLabel(id: string) {
  if (id.length < 16 || !/^(?:(?:cbl|cable)-\d{10,}-|(?:cable-)?[a-f\d]{8}-[a-f\d]{4}-|[a-f\d]{20,}$)/i.test(id)) return id;
  let hash = 2166136261;
  for (let i=0; i<id.length; i++) hash = Math.imul(hash ^ id.charCodeAt(i),16777619);
  return 'C·' + (hash >>> 0).toString(36).toUpperCase().padStart(6,'0');
}
