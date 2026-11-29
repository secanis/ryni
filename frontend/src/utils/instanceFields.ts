import type { InstanceField, InstanceFieldType } from '~/types';

/** Built-in ping fields — a declared field must not shadow them. */
export const BUILT_IN_KEYS = ['instance_id', 'version', 'activeUsers', 'deployment'];

export const INSTANCE_FIELD_KEY = /^[A-Za-z][A-Za-z0-9_.-]{0,31}$/;

export const MAX_INSTANCE_FIELDS = 20;

const TYPES: InstanceFieldType[] = ['string', 'number', 'boolean'];

/**
 * Parse the comma/newline separated `key:type:label` text from the settings
 * dialog. Invalid keys, built-in keys and anything past the cap are dropped;
 * a missing type becomes `string`, a missing label becomes the key. Repeated
 * keys keep the last entry so the UI can be edited without surprises.
 */
export function parseInstanceFields(input: string): InstanceField[] {
  const out: InstanceField[] = [];
  const seen = new Set<string>();

  for (const raw of input.split(/[,\n]/)) {
    const entry = raw.trim();
    if (!entry) continue;

    const [rawKey, rawType, ...rest] = entry.split(':');
    const key = (rawKey || '').trim();
    if (!INSTANCE_FIELD_KEY.test(key)) continue;
    if (BUILT_IN_KEYS.includes(key)) continue;

    const type = TYPES.includes((rawType || '').trim() as InstanceFieldType)
      ? ((rawType || '').trim() as InstanceFieldType)
      : 'string';
    const label = rest.join(':').trim() || key;

    if (seen.has(key)) {
      const at = out.findIndex((f) => f.key === key);
      if (at >= 0) out[at] = { key, type, label };
      continue;
    }
    if (out.length >= MAX_INSTANCE_FIELDS) continue;

    seen.add(key);
    out.push({ key, type, label });
  }

  return out;
}

/** Text for the settings textarea, the inverse of parseInstanceFields. */
export function formatInstanceFields(fields: InstanceField[] | undefined): string {
  return (fields || []).map((f) => `${f.key}:${f.type}:${f.label}`).join(', ');
}
