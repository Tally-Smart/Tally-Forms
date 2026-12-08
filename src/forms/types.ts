// A form is described once here; validation, PDF, Excel and search all read from it.
// To add a form: write a FormDef in src/forms/, add its page in public/forms/, register it in registry.ts.

export type FieldType = 'text' | 'textarea' | 'date' | 'time' | 'number' | 'email' | 'tel' | 'select' | 'radio' | 'signature';

export interface FieldDef {
  name: string; // must match the input's name attribute on the page
  label: string;
  /** Shorter label inside a sign-off panel, e.g. "Name" under "Client representative". */
  panelLabel?: string;
  type: FieldType;
  section: string; // SectionDef.id
  panel?: string; // SectionDef.panels[].id, for side-by-side sign-off panels
  required?: boolean;
  searchable?: boolean; // included in the backend search box
  prefill?: boolean; // may be filled in from a shared link (?name=value)
  options?: string[]; // select / radio
  min?: number;
  max?: number;
  maxLength?: number;
  span?: boolean; // full width in the PDF
}

export interface RepeatDef {
  name: string; // key in the stored data, e.g. "attendees"
  prefix: string; // input names look like `${prefix}_${n}_${field}`
  label: string; // "Attendees"
  itemLabel: string; // "Attendee"
  section: string;
  max: number;
  fields: Omit<FieldDef, 'section' | 'panel'>[];
}

export interface ComputedDef {
  name: string;
  label: string;
  section: string;
  compute: (data: Record<string, unknown>) => string | null;
}

export interface SectionDef {
  id: string;
  title: string;
  layout?: 'cells' | 'table'; // table: one row with a dark header, like the job card's time table
  panels?: { id: string; title: string }[];
  note?: string;
}

export interface FormDef {
  slug: string; // URL: /f/<slug>
  title: string;
  prefix: string; // reference prefix, e.g. "SO" -> SO-261208-AB12
  description: string;
  page: string; // file in public/forms/
  sections: SectionDef[];
  fields: FieldDef[];
  repeat?: RepeatDef;
  computed?: ComputedDef[];
  /** Field names shown as columns in the backend list (repeat name = item count). */
  listColumns: string[];
  /** Field used as the one-line description in lists and email subjects. */
  titleField: string;
}

export type Signature = { type: 'drawn'; image: string } | { type: 'typed'; text: string };
export type FormData = Record<string, unknown>;
