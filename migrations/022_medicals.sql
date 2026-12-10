-- Medicals: employees (Employee portal > Personal information) and subcontractors (Subcontractor portal) upload
-- their medical documents. Subcontractors can now also upload passport copies. Only the person and the manager see them.
ALTER TABLE employee_documents DROP CONSTRAINT IF EXISTS employee_documents_kind_check;
ALTER TABLE employee_documents ADD CONSTRAINT employee_documents_kind_check CHECK (kind IN ('cv', 'contract', 'warning', 'passport', 'medical'));
