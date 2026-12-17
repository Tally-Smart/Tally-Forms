import { z } from 'zod';
import { one, query, tx } from '../db.js';

// Projects and small jobs. The manager (and the developer while they have manager rights) adds them, puts one
// user in charge and adds contributors. Each person sees the ones they are on in their own portal. No emails.

export const KINDS = { project: 'Projects', small_job: 'Small jobs' } as const;
export const KIND_ONE = { project: 'Project', small_job: 'Small job' } as const;
export type Kind = keyof typeof KINDS;

export const STATUSES = { active: 'Active', on_hold: 'On hold', completed: 'Completed' } as const;
export type ProjectStatus = keyof typeof STATUSES;
export const STATUS_TONE: Record<ProjectStatus, string> = { active: 'ok', on_hold: 'warn', completed: '' };

export const reference = (p: { kind: Kind; number: number }) => `${p.kind === 'project' ? 'PRJ' : 'SJ'}-${String(p.number).padStart(3, '0')}`;

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const optDate = z
  .string()
  .trim()
  .optional()
  .transform((v) => (v ? v : null))
  .refine((v) => v === null || (ISO.test(v) && !Number.isNaN(Date.parse(v))), 'Dates must be real dates');
const optText = (max: number) => z.string().trim().max(max).optional().transform((v) => v ?? '');
const UUID = /^[0-9a-f-]{36}$/i;

/**
 * The add / edit form. Contributors arrive as "member_<user id>": "on" (one tick box each), so the
 * ordinary form script can send them.
 */
export const projectSchema = z
  .object({
    kind: z.enum(['project', 'small_job'], { message: 'Choose Project or Small job' }),
    name: z.string().trim().min(1, 'Give it a name').max(200),
    job_ref: optText(60),
    client: optText(200),
    site: optText(300),
    status: z.enum(['active', 'on_hold', 'completed'], { message: 'Choose a status' }).default('active'),
    start_date: optDate,
    due_date: optDate,
    notes: optText(5000),
    lead_id: z
      .string()
      .optional()
      .transform((v) => (v && UUID.test(v) ? v : null)),
  })
  .passthrough()
  .refine((p) => !p.start_date || !p.due_date || p.start_date <= p.due_date, { message: 'The due date must be on or after the start date', path: ['due_date'] })
  .transform((p) => {
    const members = Object.keys(p)
      .filter((k) => k.startsWith('member_') && ['on', 'true', true].includes((p as Record<string, unknown>)[k] as string))
      .map((k) => k.slice(7))
      .filter((id) => UUID.test(id) && id !== p.lead_id);
    return { kind: p.kind, name: p.name, job_ref: p.job_ref, client: p.client, site: p.site, status: p.status, start_date: p.start_date, due_date: p.due_date, notes: p.notes, lead_id: p.lead_id, members: [...new Set(members)] };
  });
export type ProjectInput = z.infer<typeof projectSchema>;

export interface ProjectRow {
  id: string;
  number: number;
  kind: Kind;
  name: string;
  job_ref: string;
  client: string;
  site: string;
  status: ProjectStatus;
  start_date: Date | null;
  due_date: Date | null;
  notes: string;
  lead_id: string | null;
  lead_name: string | null;
  created_by: string;
  created_at: Date;
  updated_at: Date;
  members: { id: string; name: string; technician: boolean }[];
}

export const SELECT = `SELECT p.*, l.name AS lead_name,
  coalesce((SELECT json_agg(json_build_object('id', u.id, 'name', u.name, 'technician', u.role = 'technician') ORDER BY u.name)
              FROM project_members m JOIN users u ON u.id = m.user_id WHERE m.project_id = p.id), '[]'::json) AS members
  FROM projects p LEFT JOIN users l ON l.id = p.lead_id`;

export async function getProject(id: string): Promise<ProjectRow | null> {
  if (!UUID.test(id)) return null;
  return one<ProjectRow>(`${SELECT} WHERE p.id = $1`, [id]);
}

/** Only active users can be put in charge, and active users or technicians added as contributors. */
async function checkPeople(input: ProjectInput): Promise<string | null> {
  if (input.lead_id && !(await one(`SELECT 1 FROM users WHERE id = $1 AND active AND role = 'user'`, [input.lead_id]))) return 'The person in charge must be an active Tally Employee (not a service provider).';
  if (input.members.length) {
    const n = (await query<{ n: number }>(`SELECT count(*)::int AS n FROM users WHERE id = ANY($1::uuid[]) AND active`, [input.members])).rows[0].n;
    if (n !== input.members.length) return 'One of the contributors is no longer an active user.';
  }
  return null;
}

export async function saveProject(id: string | null, input: ProjectInput, by: string): Promise<{ id?: string; error?: string }> {
  const bad = await checkPeople(input);
  if (bad) return { error: bad };
  const cols = [input.kind, input.name, input.job_ref, input.client, input.site, input.status, input.start_date, input.due_date, input.notes, input.lead_id];
  const out = await tx(async (c) => {
    let pid = id;
    if (pid) {
      const r = await c.query(
        `UPDATE projects SET kind = $2, name = $3, job_ref = $4, client = $5, site = $6, status = $7, start_date = $8, due_date = $9, notes = $10, lead_id = $11, updated_at = now() WHERE id = $1`,
        [pid, ...cols],
      );
      if (!r.rowCount) return null;
      await c.query('DELETE FROM project_members WHERE project_id = $1', [pid]);
    } else {
      pid = (
        await c.query<{ id: string }>(
          `INSERT INTO projects (kind, name, job_ref, client, site, status, start_date, due_date, notes, lead_id, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
          [...cols, by],
        )
      ).rows[0].id;
    }
    for (const m of input.members) await c.query('INSERT INTO project_members (project_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [pid, m]);
    return pid;
  });
  return out ? { id: out } : { error: 'Project not found' };
}

export async function deleteProject(id: string): Promise<boolean> {
  if (!UUID.test(id)) return false;
  return ((await query('DELETE FROM projects WHERE id = $1', [id])).rowCount ?? 0) > 0;
}

/** The projects one person is on: in charge first, then contributing; open ones before completed. */
export async function myProjects(userId: string): Promise<(ProjectRow & { role: 'lead' | 'member' })[]> {
  return (
    await query<ProjectRow & { role: 'lead' | 'member' }>(
      `SELECT * FROM (${SELECT.replace('SELECT p.*,', `SELECT p.*, CASE WHEN p.lead_id = $1 THEN 'lead' ELSE 'member' END AS role,`)}
         WHERE p.lead_id = $1 OR EXISTS (SELECT 1 FROM project_members m WHERE m.project_id = p.id AND m.user_id = $1)) x
       ORDER BY (status = 'completed'), (role = 'member'), due_date NULLS LAST, number DESC LIMIT 200`,
      [userId],
    )
  ).rows;
}

/** Can this person open the project? The manager always; otherwise the person in charge or a contributor. */
export const canSee = (u: { id: string; cards: readonly string[]; isTechnician: boolean }, p: ProjectRow) => (!u.isTechnician && u.cards.includes('projects')) || p.lead_id === u.id || p.members.some((m) => m.id === u.id);

export async function projectCounts(): Promise<{ projects: number; jobs: number; overdue: number; unassigned: number }> {
  return (
    await query<{ projects: number; jobs: number; overdue: number; unassigned: number }>(
      `SELECT count(*) FILTER (WHERE kind = 'project' AND status <> 'completed')::int AS projects,
              count(*) FILTER (WHERE kind = 'small_job' AND status <> 'completed')::int AS jobs,
              count(*) FILTER (WHERE status <> 'completed' AND due_date < (now() AT TIME ZONE 'Africa/Johannesburg')::date)::int AS overdue,
              count(*) FILTER (WHERE status <> 'completed' AND lead_id IS NULL)::int AS unassigned
         FROM projects`,
    )
  ).rows[0];
}

/** "12 Jan 2027" */
export const fmtDate = (d: Date | string | null) => {
  if (!d) return '';
  const iso = typeof d === 'string' ? d.slice(0, 10) : d.toISOString().slice(0, 10);
  return new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
};
export const isoDate = (d: Date | string | null) => (!d ? '' : typeof d === 'string' ? d.slice(0, 10) : d.toISOString().slice(0, 10));
