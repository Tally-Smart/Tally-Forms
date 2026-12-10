// South African public holidays (Public Holidays Act 36 of 1994, see www.gov.za/about-sa/public-holidays).
// Whenever a public holiday falls on a Sunday, the Monday after it is a public holiday. If that Monday is
// already a holiday (e.g. Christmas on a Sunday, Day of Goodwill on the Monday), the next free day is.
// One-off days the President declares (e.g. election days) are not in the Act, so they are not here.
// The leave form gets the same list from the server, so the browser counts days the same way.

export interface Holiday {
  date: string; // YYYY-MM-DD
  name: string;
}

const FIXED: [string, string][] = [
  ['01-01', "New Year's Day"],
  ['03-21', 'Human Rights Day'],
  ['04-27', 'Freedom Day'],
  ['05-01', "Workers' Day"],
  ['06-16', 'Youth Day'],
  ['08-09', "National Women's Day"],
  ['09-24', 'Heritage Day'],
  ['12-16', 'Day of Reconciliation'],
  ['12-25', 'Christmas Day'],
  ['12-26', 'Day of Goodwill'],
];

const iso = (d: Date) => d.toISOString().slice(0, 10);
const shift = (s: string, n: number) => {
  const d = new Date(`${s}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return iso(d);
};

/** Easter Sunday (Gregorian calendar, anonymous algorithm). */
export function easterSunday(year: number): string {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

const cache = new Map<number, Holiday[]>();

/** Every public holiday in a year, with the Monday off for holidays that fall on a Sunday. Sorted by date. */
export function publicHolidays(year: number): Holiday[] {
  const hit = cache.get(year);
  if (hit) return hit;
  const easter = easterSunday(year);
  const base: Holiday[] = [
    ...FIXED.map(([md, name]) => ({ date: `${year}-${md}`, name })),
    { date: shift(easter, -2), name: 'Good Friday' },
    { date: shift(easter, 1), name: 'Family Day' },
  ].sort((x, y) => x.date.localeCompare(y.date));
  const taken = new Set(base.map((h) => h.date));
  const out = [...base];
  for (const h of base) {
    if (new Date(`${h.date}T00:00:00Z`).getUTCDay() !== 0) continue;
    let day = shift(h.date, 1);
    while (taken.has(day)) day = shift(day, 1);
    taken.add(day);
    out.push({ date: day, name: `${h.name} (observed)` });
  }
  out.sort((x, y) => x.date.localeCompare(y.date));
  cache.set(year, out);
  return out;
}

/** Public holidays from start to end (both included). */
export function holidaysBetween(start: string, end: string): Holiday[] {
  const out: Holiday[] = [];
  for (let y = Number(start.slice(0, 4)); y <= Number(end.slice(0, 4)); y++) {
    for (const h of publicHolidays(y)) if (h.date >= start && h.date <= end) out.push(h);
  }
  return out;
}
