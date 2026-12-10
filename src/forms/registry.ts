import type { FieldDef, FormDef } from './types.js';
import { signoffHandover } from './signoff-handover.js';
import { trainingRegister } from './training-register.js';
import { siteReport } from './site-report.js';
import { callout } from './callout.js';

/** Every form the system knows, in the order they are shown. */
export const FORMS: FormDef[] = [signoffHandover, trainingRegister, siteReport, callout];

export function getForm(slug: string): FormDef | undefined {
  return FORMS.find((f) => f.slug === slug);
}

/** Label for a list column: a field, a computed value or the repeat group. */
export function columnLabel(def: FormDef, name: string): string {
  if (def.repeat?.name === name) return def.repeat.label;
  return def.fields.find((f) => f.name === name)?.label ?? def.computed?.find((c) => c.name === name)?.label ?? name;
}

export function fieldByName(def: FormDef, name: string): FieldDef | undefined {
  return def.fields.find((f) => f.name === name);
}
