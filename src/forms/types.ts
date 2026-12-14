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
  /** Tidy what people typed before checking it, e.g. "talq 8250" -> "TALQ8250". */
  normalize?: (value: string) => string;
  /** The tidied value must match this, or `patternMessage` is shown. */
  pattern?: RegExp;
  patternMessage?: string;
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
  /** Worked out for each row and kept on it, e.g. a work day's hours from its time in and out. */
  computed?: { name: string; label: string; compute: (item: Record<string, unknown>) => string | null }[];
  /** A project manager can add and remove rows when reviewing (attendees can only be edited in place). */
  editable?: boolean;
  /** Rows are kept in order of this field (e.g. work days by date). */
  sortBy?: string;
  /** Text for the button that adds rows, e.g. "Add work day". */
  addLabel?: string;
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
  prefix: string; // reference prefix, e.g. "SO"
  /**
   * Field the reference is built from, numbered per value: SO-TALQ8250-01, SO-TALQ8250-02…
   * Without it the reference is date-based: TR-261208-AB12.
   */
  referenceField?: string;
  /** Turns the reference field's value into the middle of the reference, e.g. "8250" -> "TALQ8250". */
  referenceKey?: (value: string) => string;
  /**
   * Public submissions are saved for a project manager to review. No PDF, Excel row or email
   * until a signed-in user makes the final submit. The reference field must then hold a real value.
   */
  review?: boolean;
  /**
   * 'site-report': drawings and photos pinned on them, kept in submission_files. The technician
   * keeps editing a draft through a private link and makes the final submit; see src/site-report/.
   * 'callout': a client's service ticket with photos and a tracker; see src/callouts/.
   */
  kind?: 'site-report' | 'callout';
  description: string;
  page: string; // file in public/forms/
  sections: SectionDef[];
  fields: FieldDef[];
  repeat?: RepeatDef;
  computed?: ComputedDef[];
  /** Checks across fields after each field is checked, e.g. no work day twice. Returns error messages. */
  check?: (data: FormData) => string[];
  /** Field names shown as columns in the backend list (repeat name = item count). */
  listColumns: string[];
  /** Field used as the one-line description in lists and email subjects. */
  titleField: string;
}

export type Signature = { type: 'drawn'; image: string } | { type: 'typed'; text: string };
export type FormData = Record<string, unknown>;
