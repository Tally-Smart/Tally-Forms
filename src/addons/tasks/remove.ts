import { pool } from '../../db.js';
import { REMOVE_SQL } from './migrations.js';

// Removes the Tasks add-on's data for good: every task, message and file. Run only after taking it out of
// src/addons/registry.ts (or setting ADDON_TASKS=off), e.g.  docker compose exec app node dist/addons/tasks/remove.js --yes

if (!process.argv.includes('--yes')) {
  console.log('This deletes every task, message and file of the Tasks add-on for good. Run again with --yes to go ahead.');
  process.exit(1);
}
await pool.query(REMOVE_SQL);
await pool.end();
console.log('Tasks add-on tables removed.');
