-- DB test for the permit list (migration 202612290200) and the copy of old permits (supabase/data-fixes/2026-12-29_copy_old_permits.sql), on
-- production's real schema (supabase/tests/money/build_db.sh). Run: supabase/tests/run-job-permits.sh. Leaves nothing behind (rolled back).
\set ON_ERROR_STOP 1
\i supabase/data-fixes/2026-12-29_copy_old_permits.sql
begin;
create function pg_temp.ok(p_name text, p_pass boolean) returns void language plpgsql as $$
begin if p_pass is distinct from true then raise exception 'FAILED: %', p_name; end if; raise notice 'ok: %', p_name; end $$;
create function pg_temp.refused(p_sql text, p_want text) returns boolean language plpgsql as $$
begin execute p_sql; return false; exception when others then return sqlerrm = p_want; end $$;

insert into orgs (id, name) values ('00000000-0000-0000-0000-0000000000a1', 'Alpha'), ('00000000-0000-0000-0000-0000000000b1', 'Bravo');
insert into auth.users (id) values ('00000000-0000-0000-0000-0000000000a2') on conflict do nothing;
insert into users (id, org_id, role) values ('00000000-0000-0000-0000-0000000000a2', '00000000-0000-0000-0000-0000000000a1', 'admin') on conflict (id) do update set org_id = excluded.org_id;
-- Only the job rows matter here: skip their own foreign keys and triggers while seeding.
set local session_replication_role = replica;
insert into projects (id, org_id) values ('40000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000a1');
create function pg_temp.job(n int, p_org text, p_required boolean, p_status text, p_number text, p_job_status text default 'sold') returns uuid language sql as $$
  insert into production_jobs (id, org_id, project_id, job_number, address_text, created_by, status, permit_required, permit_status, permit_number, sale_amount, commission_comp_base, cancelled_at, cancellation_reason, cancellation_notes)
  values (('10000000-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid, ('00000000-0000-0000-0000-0000000000' || p_org)::uuid, '40000000-0000-0000-0000-000000000001', 'T-' || lpad(n::text, 3, '0'), 'x',
          '00000000-0000-0000-0000-0000000000a2', p_job_status, p_required, p_status, p_number, 1000, 900,
          case when p_job_status = 'cancelled' then now() end, case when p_job_status = 'cancelled' then 'other' end, 'test') returning id $$;
select pg_temp.job(1, 'a1', false, 'not_needed', null);
select pg_temp.job(2, 'a1', true, 'approved', 'OLD-2');
select pg_temp.job(3, 'a1', true, 'pending', null);
select pg_temp.job(4, 'a1', false, 'not_needed', 'KEPT-4');
select pg_temp.job(5, 'a1', true, 'not_needed', null);
select pg_temp.job(6, 'a1', true, 'pending', 'C-6', 'cancelled');
select pg_temp.job(7, 'b1', true, 'denied', 'B-7');
select pg_temp.job(8, 'a1', false, 'not_needed', null);
select pg_temp.job(9, 'a1', false, 'not_needed', 'KEPT-9');
select pg_temp.job(10, 'a1', true, 'pending', 'OLD-10');
set local session_replication_role = origin;

create function pg_temp.j(n int) returns uuid language sql as $$ select ('10000000-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid $$;
create function pg_temp.old(n int) returns text language sql as $$ select permit_required || '/' || permit_status || '/' || coalesce(permit_number, '-') from production_jobs where id = pg_temp.j(n) $$;
create function pg_temp.rows(n int) returns bigint language sql as $$ select count(*) from job_permits where job_id = pg_temp.j(n) $$;
create function pg_temp.save(n int, p_permit uuid, p_patch jsonb, p_key text default null, p_old boolean default false, p_org text default 'a1') returns jsonb language sql as $$
  select save_job_permit(('00000000-0000-0000-0000-0000000000' || p_org)::uuid, pg_temp.j(n), p_permit, p_old, p_patch, '00000000-0000-0000-0000-0000000000a2', p_key) $$;
create function pg_temp.tap(n int, p_action text, p_number text default null) returns jsonb language sql as $$
  select tap_job_permit('00000000-0000-0000-0000-0000000000a1', pg_temp.j(n), p_action, p_number, '00000000-0000-0000-0000-0000000000a2') $$;
create temp table before_all as select id, to_jsonb(p) - 'permit_required' - 'permit_status' - 'permit_number' - 'updated_at' as r from production_jobs p;

-- ---- the three old buttons, one row -----------------------------------------------------------------------------------------------
select pg_temp.tap(1, 'applied');
select pg_temp.ok('applied: old fields as today', pg_temp.old(1) = 'true/pending/-');
select pg_temp.tap(1, 'applied');
select pg_temp.ok('double tap: still one row', pg_temp.rows(1) = 1);
select pg_temp.tap(1, 'approved', ' BP-1 ');
select pg_temp.ok('approved with a number', pg_temp.old(1) = 'true/approved/BP-1');
select pg_temp.tap(1, 'not_needed');
select pg_temp.ok('not needed keeps the number, as today', pg_temp.old(1) = 'false/not_needed/BP-1');
select pg_temp.tap(1, 'applied');
select pg_temp.ok('back again: the same row and number', pg_temp.old(1) = 'true/pending/BP-1' and pg_temp.rows(1) = 1);
select pg_temp.tap(1, 'approved', '');
select pg_temp.ok('an emptied number is cleared', pg_temp.old(1) = 'true/approved/-');
select pg_temp.tap(9, 'applied');
select pg_temp.ok('a number kept from before the list comes back', pg_temp.old(9) = 'true/pending/KEPT-9');
select pg_temp.tap(5, 'not_needed');
select pg_temp.ok('old fields that disagreed are put right', pg_temp.old(5) = 'false/not_needed/-');
select pg_temp.ok('a cancelled job: refused', pg_temp.refused($q$select pg_temp.tap(6, 'approved')$q$, 'job_not_found') and pg_temp.old(6) = 'true/pending/C-6');
select pg_temp.ok('another company''s job: refused', pg_temp.refused($q$select pg_temp.tap(7, 'approved')$q$, 'job_not_found') and pg_temp.old(7) = 'true/denied/B-7');

-- ---- several permits --------------------------------------------------------------------------------------------------------------
create temp table made as select pg_temp.save(10, null, '{"permit_type":"Electrical","permit_number":"E-1","status":"denied","fee":75.5}', 'k1') as r;
select pg_temp.ok('adding a second one keeps the old one as the first', pg_temp.rows(10) = 2 and exists (select 1 from job_permits where job_id = pg_temp.j(10) and permit_type = 'Building' and permit_number = 'OLD-10'));
select pg_temp.ok('any denied = denied; the number is the building permit''s', pg_temp.old(10) = 'true/denied/OLD-10');
select pg_temp.ok('the same save twice makes one', (pg_temp.save(10, null, '{"permit_type":"Electrical"}', 'k1')->>'created') = 'false' and pg_temp.rows(10) = 2);
select pg_temp.ok('old buttons with several: refused, nothing changes', pg_temp.refused($q$select pg_temp.tap(10, 'approved', 'X')$q$, 'several_permits')
  and pg_temp.refused($q$select pg_temp.tap(10, 'not_needed')$q$, 'several_permits') and pg_temp.refused($q$select pg_temp.tap(10, 'applied')$q$, 'several_permits') and pg_temp.old(10) = 'true/denied/OLD-10');
create function pg_temp.pid(n int, p_type text) returns uuid language sql as $$ select id from job_permits where job_id = pg_temp.j(n) and permit_type = p_type $$;
select pg_temp.save(10, pg_temp.pid(10, 'Electrical'), '{"status":"approved"}');
select pg_temp.ok('denied then approved: the other still waits', pg_temp.old(10) = 'true/pending/OLD-10');
select pg_temp.ok('a change touches only what was sent', (select fee = 75.5 and permit_number = 'E-1' from job_permits where id = pg_temp.pid(10, 'Electrical')));
select pg_temp.save(10, pg_temp.pid(10, 'Building'), '{"status":"approved"}');
select pg_temp.ok('all approved = approved', pg_temp.old(10) = 'true/approved/OLD-10');
select pg_temp.save(10, pg_temp.pid(10, 'Building'), '{"voided":true}');
select pg_temp.ok('building permit removed: the other one''s number', pg_temp.old(10) = 'true/approved/E-1');
select pg_temp.ok('a removed permit cannot be changed', pg_temp.refused($q$select pg_temp.save(10, pg_temp.pid(10, 'Building'), '{"status":"denied"}')$q$, 'permit_removed'));
select pg_temp.save(10, pg_temp.pid(10, 'Electrical'), '{"voided":true}');
select pg_temp.ok('none left = not needed', pg_temp.old(10) = 'false/not_needed/E-1');
select pg_temp.tap(10, 'applied');
select pg_temp.ok('a new one never takes a removed permit''s number', pg_temp.old(10) = 'true/pending/-' and pg_temp.rows(10) = 3);
select pg_temp.save(10, pg_temp.pid(10, 'Electrical'), '{"voided":false}');
select pg_temp.ok('put back', pg_temp.old(10) = 'true/pending/-' and (select voided_at is null and void_reason is null from job_permits where id = pg_temp.pid(10, 'Electrical')));
select pg_temp.ok('another company cannot reach it', pg_temp.refused($q$select pg_temp.save(10, pg_temp.pid(10, 'Electrical'), '{"status":"denied"}', null, false, 'b1')$q$, 'job_not_found')
  and pg_temp.refused($q$select pg_temp.save(7, pg_temp.pid(10, 'Electrical'), '{"status":"denied"}', null, false, 'b1')$q$, 'permit_not_found'));
select pg_temp.ok('a cancelled job: no edits', pg_temp.refused($q$select pg_temp.save(6, null, '{"permit_type":"Roofing"}', 'z')$q$, 'job_cancelled'));
select pg_temp.save(8, null, '{"permit_type":"Roofing","permit_number":"R-8","status":"approved","expires_on":"2027-01-15"}', 'k8');
select pg_temp.ok('no building permit: the first one''s number', pg_temp.old(8) = 'true/approved/R-8');
do $$ declare v uuid := '20000000-0000-0000-0000-000000000001'; begin
  perform pg_temp.save(8, pg_temp.pid(8, 'Roofing'), jsonb_build_object('add_document', v)); perform pg_temp.save(8, pg_temp.pid(8, 'Roofing'), jsonb_build_object('add_document', v));
  perform pg_temp.ok('a file is listed once', (select document_ids = array[v] from job_permits where id = pg_temp.pid(8, 'Roofing')));
  perform pg_temp.save(8, pg_temp.pid(8, 'Roofing'), jsonb_build_object('remove_document', v));
  perform pg_temp.ok('and comes off', (select document_ids = '{}' from job_permits where id = pg_temp.pid(8, 'Roofing')));
end $$;

-- ---- the old answer edited as a row -----------------------------------------------------------------------------------------------
select pg_temp.save(3, null, '{"note":"Call Dana"}', null, true);
select pg_temp.ok('the old permit becomes one row and keeps its status', pg_temp.old(3) = 'true/pending/-' and pg_temp.rows(3) = 1 and (select note = 'Call Dana' from job_permits where job_id = pg_temp.j(3)));
select pg_temp.ok('a second tab doing the same is told to look again', pg_temp.refused($q$select pg_temp.save(3, null, '{"note":"x"}', null, true)$q$, 'permit_changed'));

-- ---- permit inspections -----------------------------------------------------------------------------------------------------------
insert into job_permit_inspections (id, org_id, job_id, permit_id, inspection_type, inspection_date, result) values ('30000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000a1', pg_temp.j(8), pg_temp.pid(8, 'Roofing'), 'Final', '2026-12-20', 'failed');
insert into job_permit_inspections (org_id, job_id, permit_id, inspection_type, inspection_date, reinspection_of) values ('00000000-0000-0000-0000-0000000000a1', pg_temp.j(8), pg_temp.pid(8, 'Roofing'), 'Final', '2026-12-30', '30000000-0000-0000-0000-000000000001');
do $$ begin
  begin
    insert into job_permit_inspections (org_id, job_id, permit_id, inspection_type, inspection_date, reinspection_of) values ('00000000-0000-0000-0000-0000000000a1', pg_temp.j(8), pg_temp.pid(8, 'Roofing'), 'Final', '2026-12-31', '30000000-0000-0000-0000-000000000001');
    raise exception 'FAILED: two re-inspections for one failure';
  exception when unique_violation then raise notice 'ok: one re-inspection per failure'; end;
end $$;
select pg_temp.ok('a permit inspection never moves the old fields', pg_temp.old(8) = 'true/approved/R-8');

-- ---- nothing else on a job ever moves (money, commission base, status) ---------------------------------------------------------------
select pg_temp.ok('no other job column changed', not exists (select 1 from production_jobs p join before_all b using (id) where b.r <> to_jsonb(p) - 'permit_required' - 'permit_status' - 'permit_number' - 'updated_at'));
select pg_temp.ok('no cost line, payment or invoice was made', (select count(*) from job_cost_lines) + (select count(*) from job_payments) + (select count(*) from job_invoices) = 0);

-- ---- the copy: preview, apply, undo -----------------------------------------------------------------------------------------------
update production_jobs set permit_required = true where id = pg_temp.j(5); -- "needs one" but "not needed" again
delete from job_permits where job_id = pg_temp.j(5);
create temp table snap as select id, permit_required, permit_status, permit_number, updated_at from production_jobs;
create temp table prev as select release_backups.copy_old_permits('preview') as r;
select pg_temp.ok('preview lists 2, 4, 6 and 7, and asks about 5', (select (r->>'to_copy')::int = 4 and jsonb_array_length(r->'needs_a_person') = 1 and r->'needs_a_person'->0->>'job' = 'T-005' and (r->>'copied')::int = 0 from prev));
select pg_temp.ok('preview writes nothing', pg_temp.rows(2) = 0 and pg_temp.rows(4) = 0);
select pg_temp.ok('one company only, when asked', (release_backups.copy_old_permits('preview', '00000000-0000-0000-0000-0000000000b1')->>'to_copy')::int = 1);
create temp table done as select release_backups.copy_old_permits('apply') as r;
select pg_temp.ok('apply copies the same four', (select (r->>'copied')::int = 4 from done));
select pg_temp.ok('same status and number', (select permit_type = 'Building' and status = 'approved' and permit_number = 'OLD-2' and voided_at is null from job_permits where job_id = pg_temp.j(2)) and (select status = 'denied' and permit_number = 'B-7' from job_permits where job_id = pg_temp.j(7)));
select pg_temp.ok('a number on a job that needs none is kept as a removed row', (select permit_number = 'KEPT-4' and void_reason = 'not_needed' from job_permits where job_id = pg_temp.j(4)));
select pg_temp.ok('no job moved, not even its last-changed time', not exists (select 1 from production_jobs p join snap s using (id) where (p.permit_required, p.permit_status, p.permit_number, p.updated_at) is distinct from (s.permit_required, s.permit_status, s.permit_number, s.updated_at)));
select pg_temp.ok('a second apply copies nothing', (release_backups.copy_old_permits('apply')->>'copied')::int = 0);
select pg_temp.save(2, (select id from job_permits where job_id = pg_temp.j(2)), '{"pulled_by":"Dana"}');
insert into job_permit_inspections (org_id, job_id, permit_id, inspection_type, inspection_date) select org_id, job_id, id, 'Final', '2027-01-02' from job_permits where job_id = pg_temp.j(7);
create temp table undone as select release_backups.undo_copy_old_permits() as r;
select pg_temp.ok('undo takes back the untouched two and keeps the two people used', (select (r->>'undone')::int = 2 and jsonb_array_length(r->'kept') = 2 from undone) and pg_temp.rows(4) = 0 and pg_temp.rows(6) = 0 and pg_temp.rows(2) = 1 and pg_temp.rows(7) = 1);
select pg_temp.ok('undo leaves every job as it was', not exists (select 1 from production_jobs p join snap s using (id) where (p.permit_required, p.permit_status, p.permit_number) is distinct from (s.permit_required, s.permit_status, s.permit_number)));
select pg_temp.ok('undo twice does nothing more', (release_backups.undo_copy_old_permits()->>'undone')::int = 0);

-- ---- who can reach it ---------------------------------------------------------------------------------------------------------------
-- The test build grants every table and function to every role, so the file's own REVOKEs are run again here.
revoke all on job_permits, job_permit_inspections from anon, authenticated;
revoke all on function save_job_permit(uuid,uuid,uuid,boolean,jsonb,uuid,text), tap_job_permit(uuid,uuid,text,text,uuid), sync_job_permit_fields(uuid), adopt_old_job_permit(uuid,uuid) from public, anon, authenticated;
select pg_temp.ok('row security on, no policies', (select bool_and(relrowsecurity) from pg_class where oid in ('job_permits'::regclass, 'job_permit_inspections'::regclass)) and not exists (select 1 from pg_policies where tablename in ('job_permits', 'job_permit_inspections')));
select pg_temp.ok('a signed-in browser cannot read or call it', not has_table_privilege('authenticated', 'job_permits', 'select') and not has_table_privilege('anon', 'job_permit_inspections', 'select')
  and not has_function_privilege('authenticated', 'save_job_permit(uuid,uuid,uuid,boolean,jsonb,uuid,text)', 'execute') and not has_function_privilege('anon', 'tap_job_permit(uuid,uuid,text,text,uuid)', 'execute'));
set local role service_role;
select pg_temp.ok('really the server role', current_user = 'service_role');
select tap_job_permit('00000000-0000-0000-0000-0000000000a1', '10000000-0000-0000-0000-000000000003', 'approved', 'S-3', null);
reset role;
select pg_temp.ok('the server can', pg_temp.old(3) = 'true/approved/S-3');
delete from job_permits where job_id = pg_temp.j(3);
select pg_temp.ok('a deleted row never touches the job', pg_temp.old(3) = 'true/approved/S-3');
rollback;
\echo 'REPORT: all assertions passed'
