import type { FormDef } from './types.js';

// Site Report: site details, drawings, and photos each pinned on a drawing with a description.
// Drawings and photos are not form fields: they live in submission_files (see src/site-report/).
// The counts are copied into the data on every save so lists, search and Excel can show them.

export const siteReport: FormDef = {
  slug: 'site-report',
  title: 'Site Report',
  prefix: 'SR',
  kind: 'site-report',
  description: 'Walk the site with the drawings, take photos, mark where each was taken and describe it. Makes a numbered photo report.',
  page: 'site-report.html',
  titleField: 'site_name',
  listColumns: ['site_name', 'client', 'technician_name', 'report_date', 'photo_count'],
  sections: [
    { id: 'site', title: 'Site details' },
    { id: 'drawings', title: 'Drawings' },
    { id: 'photos', title: 'Photos' },
  ],
  fields: [
    { name: 'site_name', label: 'Site name', type: 'text', section: 'site', required: true, searchable: true },
    { name: 'client', label: 'Client', type: 'text', section: 'site', required: true, searchable: true },
    { name: 'technician_name', label: 'Technician', type: 'text', section: 'site', required: true, searchable: true },
    { name: 'report_date', label: 'Report date', type: 'date', section: 'site', required: true },
  ],
  computed: [
    { name: 'drawing_count', label: 'Drawings', section: 'drawings', compute: (d) => String(d.drawing_count ?? 0) },
    { name: 'photo_count', label: 'Photos', section: 'photos', compute: (d) => String(d.photo_count ?? 0) },
  ],
};
