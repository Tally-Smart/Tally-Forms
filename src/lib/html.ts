// Tiny HTML templating: every interpolated value is escaped unless wrapped in raw().

export class Raw {
  constructor(public readonly value: string) {}
  toString() {
    return this.value;
  }
}

export const raw = (s: string) => new Raw(s);

export function esc(v: unknown): string {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function piece(v: unknown): string {
  if (v === null || v === undefined || v === false) return '';
  if (v instanceof Raw) return v.value;
  if (Array.isArray(v)) return v.map(piece).join('');
  return esc(v);
}

export function html(strings: TemplateStringsArray, ...values: unknown[]): Raw {
  let out = strings[0];
  for (let i = 0; i < values.length; i++) out += piece(values[i]) + strings[i + 1];
  return new Raw(out);
}

/**
 * A form's settings for its page script: a JSON data block (never run, so the Content-Security-Policy
 * allows it) plus the small file that puts it in window.TALLY_FORM. Goes before the form's own script.
 */
export function formConfigScript(cfg: unknown): string {
  return `<script type="application/json" id="tally-form-config">${jsonForScript(cfg)}</script><script src="/assets/form-config.js"></script>`;
}

/** JSON safe to place inside a <script> tag. */
export function jsonForScript(v: unknown): string {
  return JSON.stringify(v).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');
}
