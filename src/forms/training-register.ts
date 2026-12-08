import type { FormDef } from './types.js';
import { talqField } from './talq.js';

export const trainingRegister: FormDef = {
  slug: 'training-register',
  title: 'Training Register',
  prefix: 'TR',
  description: 'Record a training session and collect signatures from the trainer, client and attendees.',
  page: 'training-register.html',
  titleField: 'company_name',
  referenceField: 'talq_number',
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
    talqField('client'),
    { name: 'company_name', label: 'Company name', type: 'text', section: 'client', searchable: true, prefill: true },
    { name: 'contact_person', label: 'Contact person', type: 'text', section: 'client', searchable: true, prefill: true },
    { name: 'site', label: 'Site', type: 'text', section: 'client', searchable: true, prefill: true, span: true },
    { name: 'training_given_by', label: 'Training given by', type: 'text', section: 'training', searchable: true, prefill: true },
    { name: 'training_date', label: 'Training date', type: 'date', section: 'training', searchable: true, prefill: true },
    { name: 'training_type', label: 'Training type', type: 'textarea', section: 'training', searchable: true, prefill: true },
    { name: 'trainer_signature', label: 'Trainer signature', panelLabel: 'Signature', type: 'signature', section: 'signoff', panel: 'trainer' },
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
