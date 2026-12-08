import type { FormDef } from './types.js';

function minutes(t: unknown): number | null {
  if (typeof t !== 'string' || !/^\d{2}:\d{2}$/.test(t)) return null;
  const [h, m] = t.split(':').map(Number);
  return h * 60 + m;
}

export function hoursOnSite(arrival: unknown, departure: unknown): string | null {
  const a = minutes(arrival);
  const d = minutes(departure);
  if (a === null || d === null) return null;
  let diff = d - a;
  if (diff < 0) diff += 1440; // past midnight
  return `${Math.floor(diff / 60)}h ${String(diff % 60).padStart(2, '0')}m`;
}

/** "8250", "talq8250", "TALQ 8250", "TALQ-8250" -> "TALQ8250". Anything else is left for the check to refuse. */
export function normalizeTalq(v: string): string {
  const s = v.replace(/[\s-]+/g, '').toUpperCase();
  return /^\d{3,7}$/.test(s) ? `TALQ${s}` : s;
}

export const signoffHandover: FormDef = {
  slug: 'signoff-handover',
  title: 'Sign-off & Handover',
  prefix: 'SO',
  description: 'Hand over completed work, log travel and time on site, and get client sign-off for invoicing.',
  page: 'signoff-handover.html',
  titleField: 'client',
  referenceField: 'talq_number',
  listColumns: ['talq_number', 'client', 'site_address_1', 'handover_date', 'technician_name', 'sales_person'],
  sections: [
    { id: 'job', title: 'Client & job' },
    { id: 'travel', title: 'Travel & time on site', layout: 'table' },
    { id: 'work', title: 'Work carried out' },
    { id: 'feedback', title: 'Client feedback' },
    {
      id: 'signoff',
      title: 'Sign-off',
      panels: [
        { id: 'tech', title: 'Technician · Tally Solutions' },
        { id: 'client', title: 'Client representative' },
      ],
      note: 'The client confirms the work above was carried out and accepted in good order.',
    },
  ],
  fields: [
    { name: 'client', label: 'Client', type: 'text', section: 'job', required: true, searchable: true, prefill: true },
    {
      name: 'talq_number', label: 'TALQ number', type: 'text', section: 'job', required: true, searchable: true, prefill: true, maxLength: 20,
      normalize: normalizeTalq, pattern: /^TALQ\d{3,7}$/, patternMessage: 'TALQ number must look like TALQ8250',
    },
    { name: 'site_address_1', label: 'Site name & address', type: 'text', section: 'job', required: true, searchable: true, prefill: true },
    { name: 'site_address_2', label: 'Site address (line 2)', type: 'text', section: 'job', searchable: true, prefill: true },
    { name: 'handover_date', label: 'Handover action date', type: 'date', section: 'job', required: true, searchable: true, prefill: true },
    { name: 'client_reference', label: 'Client reference', type: 'text', section: 'job', required: true, searchable: true, prefill: true },
    { name: 'invoicing_details', label: 'Invoicing details', type: 'text', section: 'job', required: true, prefill: true },
    { name: 'service', label: 'Service to be signed off', type: 'text', section: 'job', searchable: true, prefill: true, span: true },

    { name: 'km_travelled', label: "Km's travelled", type: 'number', section: 'travel', required: true, min: 0, max: 99 },
    { name: 'time_arrival', label: 'Time in', type: 'time', section: 'travel', required: true },
    { name: 'time_departure', label: 'Time out', type: 'time', section: 'travel', required: true },

    { name: 'work_description', label: 'Description of work done', type: 'textarea', section: 'work', required: true },
    { name: 'materials_used', label: 'Material used on site', type: 'textarea', section: 'work', required: true },

    { name: 'invoice_agreed', label: 'I agree that I will receive an invoice for this work', type: 'radio', section: 'feedback', options: ['Yes', 'No'], span: true },
    { name: 'client_comments', label: 'Client comments', type: 'textarea', section: 'feedback' },

    { name: 'technician_name', label: 'Technician', panelLabel: 'Name', type: 'text', section: 'signoff', panel: 'tech', required: true, searchable: true, prefill: true },
    {
      name: 'sales_person', label: 'Sales person', type: 'select', section: 'signoff', panel: 'tech', required: true, searchable: true, prefill: true,
      options: ['Henk', 'Jandre', 'Cobus', 'Drishan', 'Herman', 'Erik', 'Jason Kriel', 'Eugene Khul'],
    },
    { name: 'technician_signature', label: 'Technician signature', panelLabel: 'Signature', type: 'signature', section: 'signoff', panel: 'tech', required: true },
    { name: 'client_rep_name', label: 'Client representative', panelLabel: 'Name', type: 'text', section: 'signoff', panel: 'client', required: true, searchable: true },
    { name: 'client_email', label: 'Client email', panelLabel: 'Email', type: 'email', section: 'signoff', panel: 'client', required: true },
    { name: 'client_phone', label: 'Client phone number', panelLabel: 'Phone number', type: 'tel', section: 'signoff', panel: 'client', required: true },
    { name: 'client_signature', label: 'Client signature', panelLabel: 'Signature', type: 'signature', section: 'signoff', panel: 'client', required: true },
  ],
  computed: [
    { name: 'hours_on_site', label: 'Hours on site', section: 'travel', compute: (d) => hoursOnSite(d.time_arrival, d.time_departure) },
  ],
};
