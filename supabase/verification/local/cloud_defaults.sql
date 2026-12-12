-- Supabase's cloud default: new public objects are reachable by the API roles unless a migration revokes them.
-- Applied just before the rewards migration (F5 refuses to run when anon already holds privileges), so the
-- rewards migration's own REVOKEs are what the verifiers actually exercise. LOCAL USE ONLY.
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon, authenticated, service_role;
