import type { Addon } from '../types.js';
import { migrations } from './migrations.js';
import { sweepOrphans } from './model.js';
import { startDeadlineTimer } from './push.js';
import tasksRoutes from './routes.js';

// Tasks add-on: private to-do lists, and tasks assigned to a colleague with a discussion thread on the card.
// Everything it needs lives in this folder. See src/addons/registry.ts for how it is switched off or removed.

const tasks: Addon = {
  id: 'tasks',
  name: 'Tasks',
  description: 'Private to-do lists for office users, and tasks assigned to a colleague with a discussion thread. No emails; optional push notifications on phones and computers.',
  migrations,
  routes: tasksRoutes,
  tab: {
    href: '/admin/tasks',
    label: 'Tasks',
    icon: '<path d="M9 11l3 3 8-8"/><path d="M20 12v6a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h9"/>',
    scripts: ['/addons/tasks/tasks.js?v=8'],
    // v0.1.121 (Jandre): Tasks is the first tile in the Employee portal, no longer a top tab. Works the same.
    inPortal: true,
  },
  onStart: async (log) => {
    const n = await sweepOrphans();
    if (n) log(`Tasks: removed ${n} private to-do${n === 1 ? '' : 's'} left behind by deleted users`);
    startDeadlineTimer(log);
  },
};

export default tasks;
