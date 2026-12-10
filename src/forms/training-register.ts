import type { FormDef } from './types.js';
import { talqOrTbcField } from './talq.js';

export const trainingRegister: FormDef = {
  slug: 'training-register',
  title: 'Training Register',
  prefix: 'TR',
  description: 'Record a training session and collect signatures from the trainer, client and attendees.',
  page: 'training-register.html',
  titleField: 'company_name',
  referenceField: 'talq_number',
  // Stored as "8250"; the reference keeps the TALQ in it: TR-TALQ8250-01.
  referenceKey: (v) => `TALQ${v}`,
  // Same as Sign-off: saved for a project manager to review, set the TALQ number and send.
  review: true,
  listColumns: ['talq_number', 'company_name', 'site', 'training_given_by', 'training_date', 'attendees'],
  sections: [
    { id: 'client', title: 'Client details' },
    { id: 'training', title: 'Training info' },
    { id: 'attendees', title: 'Attendees' },
    {
      id: 'signoff',
      title: 'Sign-off',
      panels: [
        { id: 'trainer', title: 'Trainer · Tally Solutions' },
        { id: 'client', title: 'Client representative' },
      ],
      note: 'The client confirms the training above was given to the attendees listed.',
    },
  ],
  fields: [
    talqOrTbcField('client'),
    { name: 'company_name', label: 'Company name', type: 'text', section: 'client', searchable: true, prefill: true },
    { name: 'contact_person', label: 'Contact person', type: 'text', section: 'client', searchable: true, prefill: true },
    { name: 'site', label: 'Site', type: 'text', section: 'client', searchable: true, prefill: true, span: true },
    { name: 'training_given_by', label: 'Training given by', type: 'text', section: 'training', searchable: true, prefill: true },
    { name: 'training_date', label: 'Training date', type: 'date', section: 'training', searchable: true, prefill: true },
    { name: 'training_type', label: 'Training type', type: 'textarea', section: 'training', searchable: true, prefill: true },
    // Filled in from "Training given by", "Contact person" and "Company name" on the form; can be changed.
    { name: 'trainer_name', label: 'Trainer name', panelLabel: 'Name', type: 'text', section: 'signoff', panel: 'trainer', searchable: true },
    // Optional: the trainer gets a draft copy when they submit and the final copy after the PM's final submit.
    { name: 'technician_email', label: 'Trainer email', panelLabel: 'Email', type: 'email', section: 'signoff', panel: 'trainer' },
    { name: 'trainer_signature', label: 'Trainer signature', panelLabel: 'Signature', type: 'signature', section: 'signoff', panel: 'trainer' },
    { name: 'client_rep_name', label: 'Client representative', panelLabel: 'Name', type: 'text', section: 'signoff', panel: 'client', searchable: true },
    { name: 'client_rep_company', label: 'Client representative company', panelLabel: 'Company', type: 'text', section: 'signoff', panel: 'client' },
    { name: 'client_rep_signature', label: 'Client representative signature', panelLabel: 'Signature', type: 'signature', section: 'signoff', panel: 'client' },
  ],
  repeat: {
    name: 'attendees',
    prefix: 'attendee',
    label: 'Attendees',
    itemLabel: 'Attendee',
    section: 'attendees',
    max: 20,
    fields: [
      { name: 'name', label: 'Full name', type: 'text', searchable: true },
      { name: 'position', label: 'Position', type: 'text' },
      { name: 'company', label: 'Company', type: 'text' },
      { name: 'signature', label: 'Signature', type: 'signature' },
    ],
  },
};
