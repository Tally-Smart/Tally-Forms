-- Projects and small jobs: the manager lists them in the Manager portal, puts one user in charge of each and
-- adds contributors. People see the ones they are on under My projects in their portal.

CREATE SEQUENCE project_number_seq;

CREATE TABLE projects (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  number      integer NOT NULL UNIQUE DEFAULT nextval('project_number_seq'),
  kind        text NOT NULL CHECK (kind IN ('project', 'small_job')),
  name        text NOT NULL,
  job_ref     text NOT NULL DEFAULT '',            -- TALQ / job number
  client      text NOT NULL DEFAULT '',
  site        text NOT NULL DEFAULT '',
  status      text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'on_hold', 'completed')),
  start_date  date,
  due_date    date,
  notes       text NOT NULL DEFAULT '',
  lead_id     uuid REFERENCES users(id) ON DELETE SET NULL,  -- the user in charge
  created_by  text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX projects_kind_status ON projects(kind, status);
CREATE INDEX projects_lead ON projects(lead_id);
ALTER SEQUENCE project_number_seq OWNED BY projects.number;

-- Other contributors (users, and technicians as subcontractors).
CREATE TABLE project_members (
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (project_id, user_id)
);
CREATE INDEX project_members_user ON project_members(user_id);
