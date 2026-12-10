import type { FormDef } from './types.js';

// Callout / service ticket: a client logs a fault from the public link. The ticket is tracked in
// the backend under Callouts (src/callouts/), and the client is emailed at each stage.
// Photos are not form fields: they live in submission_files and their count is copied into the data.

export const SYSTEM_TYPES = ['CCTV', 'Access control', 'Alarm', 'Intercom', 'Network / Data', 'Fire', 'Other'];
export const URGENCIES = ['Low', 'Normal', 'Urgent'];

export const callout: FormDef = {
  slug: 'callout',
  title: 'Callout',
  prefix: 'CO',
  kind: 'callout',
  description: 'Clients: log a fault or service request. You get a reference straight away and an email when it is scheduled and completed.',
  page: 'callout.html',
  titleField: 'company',
  listColumns: ['company', 'site_name', 'system_type', 'urgency', 'contact_name'],
  sections: [
    { id: 'contact', title: 'Your details' },
    { id: 'site', title: 'Site' },
    { id: 'problem', title: 'The problem' },
    { id: 'photos', title: 'Photos' },
  ],
  fields: [
    { name: 'company', label: 'Company', type: 'text', section: 'contact', required: true, searchable: true, prefill: true },
    { name: 'contact_name', label: 'Contact person', type: 'text', section: 'contact', required: true, searchable: true },
    { name: 'contact_phone', label: 'Phone number', type: 'tel', section: 'contact', required: true, searchable: true },
    { name: 'contact_email', label: 'Email', type: 'email', section: 'contact', required: true, searchable: true },

    { name: 'site_name', label: 'Site name', type: 'text', section: 'site', required: true, searchable: true, prefill: true },
    { name: 'site_address', label: 'Site address', type: 'text', section: 'site', required: true, searchable: true, prefill: true, span: true },

    { name: 'system_type', label: 'System', type: 'select', section: 'problem', required: true, searchable: true, options: SYSTEM_TYPES },
    { name: 'urgency', label: 'Urgency', type: 'radio', section: 'problem', required: true, searchable: true, options: URGENCIES },
    { name: 'location', label: 'Where on site', type: 'text', section: 'problem', searchable: true },
    { name: 'started_on', label: 'Problem started on', type: 'date', section: 'problem' },
    { name: 'fault_description', label: "What's wrong", type: 'textarea', section: 'problem', required: true, searchable: true, maxLength: 5000 },
  ],
  computed: [{ name: 'photo_count', label: 'Photos', section: 'photos', compute: (d) => String(d.photo_count ?? 0) }],
};
