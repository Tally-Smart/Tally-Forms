-- Personal information each employee fills in themselves in the Employee portal, and the leave days
-- left that the manager keeps for them. Seen only by that employee and the manager.

CREATE TABLE employee_profiles (
  user_id               uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  -- Filled in by the employee (see src/employees/model.ts for the fields)
  info                  jsonb NOT NULL DEFAULT '{}'::jsonb,
  info_updated_at       timestamptz,
  -- Kept by the manager
  leave_days_left       numeric(5,1),
  leave_days_updated_at timestamptz,
  leave_days_updated_by text NOT NULL DEFAULT ''
);
