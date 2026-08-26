-- Close the PostgREST hole on the Supabase project.
--
-- WHY THIS IS NEEDED
-- Supabase publishes every table in `public` through PostgREST, reachable with
-- the anon key — which is public by design, since it ships inside client apps.
-- Prisma creates its tables without row-level security, so from Supabase's
-- point of view the whole schema was world-readable and world-writable.
--
-- GloryCast does not use PostgREST at all. The NestJS API talks to Postgres
-- directly over DATABASE_URL, so nothing here removes capability the product
-- actually uses.
--
-- WHY `ENABLE` AND NOT `FORCE`
-- ENABLE ROW LEVEL SECURITY applies to ordinary roles but is bypassed by the
-- table owner. Prisma connects as the owner, so the API is blocked while the
-- application keeps full access. FORCE would apply to the owner too and would
-- take the backend down — do not use it here.
--
-- Run against the Supabase project (SQL Editor, or psql on the session-mode
-- connection string). Safe to run more than once.

-- 1. RLS on every table in `public`. With no policies attached, the default is
--    deny-all for any non-owner role, which is exactly what we want.
DO $$
DECLARE t record;
BEGIN
  FOR t IN
    SELECT tablename FROM pg_tables WHERE schemaname = 'public'
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t.tablename);
  END LOOP;
END $$;

-- 2. Belt and braces: take the grants away as well, so the anon and
--    authenticated roles cannot reach these objects even if a policy is ever
--    added by mistake.
REVOKE ALL ON ALL TABLES    IN SCHEMA public FROM anon, authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon, authenticated;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM anon, authenticated;
REVOKE USAGE ON SCHEMA public FROM anon, authenticated;

-- 3. Future tables too. Prisma migrations create new tables over time, and
--    without this each one arrives exposed again.
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  REVOKE ALL ON TABLES FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  REVOKE ALL ON SEQUENCES FROM anon, authenticated;

-- 4. Verify: every row should read rowsecurity = true.
SELECT tablename, rowsecurity
FROM pg_tables
WHERE schemaname = 'public'
ORDER BY rowsecurity, tablename;
