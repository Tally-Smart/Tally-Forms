import type { FastifyRequest } from 'fastify';
import { query, type Queryable } from '../db.js';

export interface AuditEntry {
  action: string; // machine-readable, e.g. "user.create"
  summary: string; // sentence shown in the audit log
  detail?: Record<string, unknown>;
}

/** Write an audit entry on behalf of the signed-in user (or "System" when req is null). */
export async function audit(req: FastifyRequest | null, entry: AuditEntry, db?: Queryable): Promise<void> {
  const user = req?.user ?? null;
  await query(
    `INSERT INTO audit_log (user_id, user_name, action, summary, detail, ip) VALUES ($1, $2, $3, $4, $5, $6)`,
    [user?.id ?? null, user ? user.name : 'System', entry.action, entry.summary, entry.detail ? JSON.stringify(entry.detail) : null, req?.ip ?? null],
    db,
  );
}
