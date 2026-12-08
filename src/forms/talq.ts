import type { FieldDef } from './types.js';

// The TALQ quote number, shared by every form whose reference is built from it
// (SO-TALQ8250-01, TR-TALQ8250-01, ...).

/** "8250", "talq8250", "TALQ 8250", "TALQ-8250" -> "TALQ8250". Anything else is left for the check to refuse. */
export function normalizeTalq(v: string): string {
  const s = v.replace(/[\s-]+/g, '').toUpperCase();
  return /^\d{3,7}$/.test(s) ? `TALQ${s}` : s;
}

export function talqField(section: string, extra: Partial<FieldDef> = {}): FieldDef {
  return {
    name: 'talq_number',
    label: 'TALQ number',
    type: 'text',
    section,
    required: true,
    searchable: true,
    prefill: true,
    maxLength: 20,
    normalize: normalizeTalq,
    pattern: /^TALQ\d{3,7}$/,
    patternMessage: 'TALQ number must look like TALQ8250',
    ...extra,
  };
}
