import type { FastifyInstance } from 'fastify';
import type { SessionUser } from '../auth.js';

/** An add-on: a self-contained part of the program that the developer can switch off, or that can be removed. */
export interface Addon {
  /** Short id: settings key, env name (ADDON_<ID>), migration prefix and tab id. */
  id: string;
  name: string;
  /** One sentence for the Settings > Add-ons card. */
  description: string;
  /** SQL run once each, in order, after the core migrations. Recorded as "addon:<id>/<name>". */
  migrations: { name: string; sql: string }[];
  /** The add-on's pages and API. While it is switched off they all answer "not found". */
  routes: (app: FastifyInstance) => Promise<void>;
  /** inPortal: shown as a tile in the Employee portal (first in the row) instead of a top tab. */
  tab?: { href: string; label: string; icon: string; scripts?: string[]; forUser?: (u: SessionUser) => boolean; inPortal?: boolean };
  /** Optional work at start-up, after its migrations. */
  onStart?: (log: (m: string) => void) => Promise<void>;
}
