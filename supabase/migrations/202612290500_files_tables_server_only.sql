-- Job and customer files are read and written by the server only. NOT applied; Nathan approves.
--
-- In plain words: a signed-in person's own login token could read every row of the company's file list (`documents`: names and labels,
-- supplier bills included), and add or change rows in the file, photo and receipt lists, straight through the database API and around the
-- app's permission checks. The app never does that: every screen, the crew links and the iPhone app go through the server. This takes
-- those direct doors away.
-- Existing data: no row changes. Nothing on screen changes.
--
-- Dropped: documents SELECT / INSERT / UPDATE; photos INSERT / UPDATE; cost_attachments INSERT / UPDATE (member policies, company check only).
-- Kept: photos SELECT, cost_attachments SELECT with its job-board rule, any restrictive policy (two-step sign-in), row level security ON.
-- The server's own key skips row level security, so the app is not affected.
-- Proof that nothing uses them: lib/__tests__/rls-s3-user-token-writes.test.ts. Database test: supabase/tests/run-files-tables-lock.sh.
-- Safe to run twice. Rollback: supabase/rollbacks/202612290500_files_tables_server_only_rollback.sql.

begin;
set local lock_timeout = '5s';

alter table public.documents enable row level security;
alter table public.photos enable row level security;
alter table public.cost_attachments enable row level security;

drop policy if exists "Users can view documents in their org" on public.documents;
drop policy if exists "Users can insert documents in their org" on public.documents;
drop policy if exists "Users can update documents in their org" on public.documents;
drop policy if exists "Users can insert photos in their org" on public.photos;
drop policy if exists "Users can update photos in their org" on public.photos;
drop policy if exists "Users can insert cost attachments in their org" on public.cost_attachments;
drop policy if exists "Users can update cost attachments in their org" on public.cost_attachments;

-- A door under another name would leave this half done: stop and say which (nothing is changed then).
do $$
declare v_left text;
begin
  select string_agg(format('%s: %s (%s)', tablename, policyname, cmd), '; ') into v_left
  from pg_policies
  where schemaname = 'public' and permissive = 'PERMISSIVE' and roles <> array['service_role']::name[]
    and (tablename = 'documents' or (tablename in ('photos', 'cost_attachments') and cmd <> 'SELECT'));
  if v_left is not null then
    raise exception 'files_tables_server_only: another policy still opens these tables: %', v_left;
  end if;
end $$;

commit;
