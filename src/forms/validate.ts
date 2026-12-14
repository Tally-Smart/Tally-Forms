import type { FieldDef, FormData, FormDef, Signature } from './types.js';

const MAX_SIGNATURE_CHARS = 400_000; // base64 PNG, ~300 KB
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const TEL = /^[0-9+()\s-]{9,20}$/;

function validDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(s);
}

export function cleanSignature(v: unknown): Signature | null | 'bad' {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v !== 'object') return 'bad';
  const o = v as Record<string, unknown>;
  if (o.type === 'drawn' && typeof o.image === 'string') {
    if (!o.image.startsWith('data:image/png;base64,') || o.image.length > MAX_SIGNATURE_CHARS) return 'bad';
    if (!/^[A-Za-z0-9+/=]+$/.test(o.image.slice('data:image/png;base64,'.length))) return 'bad';
    return { type: 'drawn', image: o.image };
  }
  if (o.type === 'typed' && typeof o.text === 'string') {
    const text = o.text.trim().slice(0, 120);
    return text.length >= 2 ? { type: 'typed', text } : null;
  }
  return 'bad';
}

/** Check one field. Returns the cleaned value and an error message, if any. */
function cleanField(f: Omit<FieldDef, 'section' | 'panel'>, v: unknown): { value: unknown; error?: string } {
  if (f.type === 'signature') {
    const s = cleanSignature(v);
    if (s === 'bad') return { value: null, error: `${f.label}: the signature could not be read. Please sign again.` };
    if (!s && f.required) return { value: null, error: `${f.label} is required` };
    return { value: s };
  }
  let s = typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '';
  if (!s) return f.required ? { value: '', error: `${f.label} is required` } : { value: '' };
  const max = f.maxLength ?? (f.type === 'textarea' ? 5000 : 300);
  if (s.length > max) return { value: s, error: `${f.label} is too long (max ${max} characters)` };
  if (f.normalize) s = f.normalize(s);
  if (f.pattern && !f.pattern.test(s)) return { value: s, error: f.patternMessage ?? `${f.label} is not in the right format` };
  switch (f.type) {
    case 'date':
      return validDate(s) ? { value: s } : { value: s, error: `${f.label} is not a valid date` };
    case 'time':
      return /^([01]\d|2[0-3]):[0-5]\d$/.test(s) ? { value: s } : { value: s, error: `${f.label} is not a valid time` };
    case 'number': {
      const n = Number(s);
      if (!Number.isFinite(n)) return { value: s, error: `${f.label} must be a number` };
      if ((f.min !== undefined && n < f.min) || (f.max !== undefined && n > f.max)) {
        return { value: n, error: `${f.label} must be between ${f.min ?? '…'} and ${f.max ?? '…'}` };
      }
      return { value: n };
    }
    case 'email':
      return EMAIL.test(s) ? { value: s.toLowerCase() } : { value: s, error: `${f.label} is not a valid email address` };
    case 'tel':
      return TEL.test(s) ? { value: s } : { value: s, error: `${f.label} is not a valid phone number` };
    case 'select':
    case 'radio':
      return f.options?.includes(s) ? { value: s } : { value: s, error: `${f.label}: choose one of the options` };
    default:
      return { value: s };
  }
}

/** Validate a submission from the public page. Unknown keys are dropped. */
export function normalizeSubmission(def: FormDef, input: unknown): { data: FormData; errors: string[] } {
  const raw = input && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
  const data: FormData = {};
  const errors: string[] = [];

  for (const f of def.fields) {
    const r = cleanField(f, raw[f.name]);
    data[f.name] = r.value;
    if (r.error) errors.push(r.error);
  }

  if (def.repeat) {
    const rep = def.repeat;
    const names = rep.fields.map((f) => f.name).join('|');
    const re = new RegExp(`^${rep.prefix}_(\\d{1,4})_(${names})$`);
    const groups = new Map<number, Record<string, unknown>>();
    for (const [k, v] of Object.entries(raw)) {
      const m = re.exec(k);
      if (!m) continue;
      const n = Number(m[1]);
      if (!groups.has(n)) groups.set(n, {});
      groups.get(n)![m[2]] = v;
    }
    const items: Record<string, unknown>[] = [];
    for (const n of [...groups.keys()].sort((a, b) => a - b)) {
      const item: Record<string, unknown> = {};
      let filled = false;
      for (const f of rep.fields) {
        const r = cleanField(f, groups.get(n)![f.name]);
        item[f.name] = r.value;
        if (r.value !== '' && r.value !== null) filled = true;
        if (r.error) errors.push(`${rep.itemLabel} ${items.length + 1}: ${r.error}`);
      }
      for (const c of rep.computed ?? []) item[c.name] = c.compute(item);
      if (filled) items.push(item);
    }
    if (rep.sortBy) items.sort((a, b) => String(a[rep.sortBy!] ?? '').localeCompare(String(b[rep.sortBy!] ?? '')));
    if (items.length > rep.max) errors.push(`No more than ${rep.max} ${rep.label.toLowerCase()} per form`);
    data[rep.name] = items;
  }

  for (const c of def.computed ?? []) data[c.name] = c.compute(data);
  if (def.check) errors.push(...def.check(data));
  return { data, errors };
}

/**
 * A project manager's edits on top of what was submitted. Signatures are never taken from the
 * edit (they stay as the technician and client signed); everything else is checked as usual.
 */
export function mergeEdits(def: FormDef, current: FormData, edits: unknown): { data: FormData; errors: string[] } {
  const raw = edits && typeof edits === 'object' && !Array.isArray(edits) ? (edits as Record<string, unknown>) : {};
  const merged: Record<string, unknown> = {};
  for (const f of def.fields) {
    if (f.type === 'signature') merged[f.name] = current[f.name];
    else merged[f.name] = f.name in raw ? raw[f.name] : current[f.name];
  }
  // Repeat rows are edited as prefix_<n>_<field>, n from 1. Attendees are edited in place (rows can't be
  // added or removed). An editable repeat (work days) sends its rows with a `<prefix>__rows` marker and the
  // rows sent replace the ones kept, so rows can be added and removed.
  const rep = def.repeat;
  if (rep?.editable && `${rep.prefix}__rows` in raw) {
    const re = new RegExp(`^${rep.prefix}_\\d{1,4}_(${rep.fields.map((f) => f.name).join('|')})$`);
    for (const [k, v] of Object.entries(raw)) if (re.test(k)) merged[k] = v;
  } else if (rep) {
    ((current[rep.name] as Record<string, unknown>[]) ?? []).forEach((item, i) => {
      for (const f of rep.fields) {
        const key = `${rep.prefix}_${i + 1}_${f.name}`;
        merged[key] = f.type !== 'signature' && key in raw ? raw[key] : item[f.name];
      }
    });
  }
  return normalizeSubmission(def, merged);
}

/** Labels of the fields whose value changed, for the audit log. */
export function changedFields(def: FormDef, before: FormData, after: FormData): string[] {
  const changed = def.fields.filter((f) => JSON.stringify(before[f.name] ?? '') !== JSON.stringify(after[f.name] ?? '')).map((f) => f.label);
  if (def.repeat && JSON.stringify(before[def.repeat.name] ?? []) !== JSON.stringify(after[def.repeat.name] ?? [])) changed.push(def.repeat.label);
  return changed;
}

/** Lower-case text the backend search box looks through. */
export function searchText(def: FormDef, data: FormData, reference: string): string {
  const parts: string[] = [reference];
  for (const f of def.fields) if (f.searchable && data[f.name]) parts.push(String(data[f.name]));
  if (def.repeat) {
    for (const item of (data[def.repeat.name] as Record<string, unknown>[]) ?? []) {
      for (const f of def.repeat.fields) if (f.searchable && item[f.name]) parts.push(String(item[f.name]));
    }
  }
  return parts.join(' • ').toLowerCase();
}

/** Plain-text value for lists, Excel and email (signatures become "Signed"). */
export function displayValue(type: FieldDef['type'] | 'computed', v: unknown): string {
  if (v === null || v === undefined || v === '') return '';
  if (type === 'signature') return 'Signed';
  if (type === 'date' && typeof v === 'string') {
    const d = new Date(`${v}T00:00:00Z`);
    return Number.isNaN(d.getTime()) ? v : d.toLocaleDateString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  }
  return String(v);
}
