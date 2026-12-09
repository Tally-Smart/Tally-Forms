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

// ---------------------------------------------------------------- Sign-off & Handover
// The technician may not know the quote number yet, so "TBC" is allowed. A number is
// kept as just the digits ("TALQ8250", "talq 8250", "8250" -> "8250"); the reference
// still reads SO-TALQ8250-01. A project manager fills in the number before the final submit.

export const TALQ_TBC = 'TBC';

/** "TALQ8250" / "talq 8250" / "8250" -> "8250"; "tbc" -> "TBC". Anything else is left for the check to refuse. */
export function talqDigits(v: string): string {
  const s = v.replace(/[\s-]+/g, '').toUpperCase();
  if (s === TALQ_TBC) return TALQ_TBC;
  const m = /^(?:TALQ)?(\d{3,7})$/.exec(s);
  return m ? m[1] : s;
}

/** True when the value is a real quote number rather than TBC. */
export function hasTalqNumber(v: unknown): boolean {
  return typeof v === 'string' && /^\d{3,7}$/.test(v);
}

export function talqOrTbcField(section: string, extra: Partial<FieldDef> = {}): FieldDef {
  return talqField(section, {
    normalize: talqDigits,
    pattern: /^(\d{3,7}|TBC)$/,
    patternMessage: 'TALQ number must be a number like 8250 or TALQ8250, or TBC if it is not known yet',
    ...extra,
  });
}
