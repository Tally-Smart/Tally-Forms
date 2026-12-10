-- Passport copies: employees upload a scan or photo of each passport (Employee portal > My documents) so
-- management can book flights. Only the employee and the manager see them.
ALTER TABLE employee_documents DROP CONSTRAINT IF EXISTS employee_documents_kind_check;
ALTER TABLE employee_documents ADD CONSTRAINT employee_documents_kind_check CHECK (kind IN ('cv', 'contract', 'warning', 'passport'));
ALTER TABLE employee_documents ADD COLUMN IF NOT EXISTS expires_on date;
