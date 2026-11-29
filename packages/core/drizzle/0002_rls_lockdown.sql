-- Lock the app's tables away from Supabase's Data API (PostgREST).
--
-- Supabase publishes the "public" schema over HTTP to its anon and
-- authenticated roles. This app never uses that API: the server connects to
-- Postgres directly as the tables' owner, which row level security doesn't
-- restrict. So turn RLS on for every table (with no policies, other roles
-- see no rows) and take away the API roles' privileges, now and for tables
-- created later. On plain Postgres (local Docker) the roles don't exist and
-- only RLS is turned on, which changes nothing for the owner.
--
-- New tables: add them here too (ALTER TABLE ... ENABLE ROW LEVEL SECURITY);
-- test/rls.test.ts fails while any table in "public" has RLS off.
DO $$
DECLARE
  t record;
  r text;
BEGIN
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t.tablename);
  END LOOP;
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM %I', r);
      EXECUTE format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM %I', r);
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM %I', r);
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM %I', r);
    END IF;
  END LOOP;
END
$$;
