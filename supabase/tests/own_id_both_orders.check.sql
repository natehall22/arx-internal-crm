-- :own / :two = is each check expected to be in place (1 / 0). See run-own-id-both-orders.sh.
begin;
create temp table got (what text, ok boolean);
grant all on got to authenticated, service_role;
select set_config('t.own', :'own', true), set_config('t.two', :'two', true);

-- Signed in as a with the second step done: always gets an answer about themself, about b only while the own-id check is missing.
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"00000000-0000-4000-8000-00000000000a","aal":"aal2"}', true);
set local role authenticated;
insert into got values
  ('own role', get_user_role(auth.uid()) = 'admin'),
  ('own sub', get_sub_id_for_user(auth.uid()) is not null),
  ('own manager', is_admin_or_manager(auth.uid())),
  ('own company', get_user_org_id(auth.uid()) is not null),
  ('own permission', user_has_permission(auth.uid(), 'x')),
  ('other role', (get_user_role('00000000-0000-4000-8000-00000000000b') is null) = (current_setting('t.own') = '1')),
  ('other sub', (get_sub_id_for_user('00000000-0000-4000-8000-00000000000b') is null) = (current_setting('t.own') = '1'));
-- Password only: the two-step check decides.
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"00000000-0000-4000-8000-00000000000a","aal":"aal1"}', true);
insert into got values
  ('password only: role', (get_user_role(auth.uid()) is null) = (current_setting('t.two') = '1')),
  ('password only: sub', (get_sub_id_for_user(auth.uid()) is null) = (current_setting('t.two') = '1'));
reset role;

-- The other three answer about b only while 202612260110 is not applied (its own mark: signed-in people can't run the list).
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"00000000-0000-4000-8000-00000000000a","aal":"aal2"}', true);
select set_config('t.applied', (not has_function_privilege('authenticated', 'public.get_canvass_visible_user_ids(uuid)', 'execute'))::text, true);
insert into got values
  ('other manager', (is_admin_or_manager('00000000-0000-4000-8000-00000000000b') is not true) = current_setting('t.applied')::boolean),
  ('other company', (get_user_org_id('00000000-0000-4000-8000-00000000000b') is null) = current_setting('t.applied')::boolean),
  ('other permission', (user_has_permission('00000000-0000-4000-8000-00000000000b', 'x') is not true) = current_setting('t.applied')::boolean);

-- The server (service role) and SQL run in the database: always answered.
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
insert into got values ('server', get_user_role('00000000-0000-4000-8000-00000000000b') = 'admin' and get_sub_id_for_user('00000000-0000-4000-8000-00000000000b') is not null and is_admin_or_manager('00000000-0000-4000-8000-00000000000b'));
select set_config('request.jwt.claims', '', true);
insert into got values ('direct', get_user_role('00000000-0000-4000-8000-00000000000b') = 'admin' and is_admin_or_manager('00000000-0000-4000-8000-00000000000b'));

do $$ declare bad text; begin
  select string_agg(what, ', ') into bad from got where ok is not true;
  if bad is not null then raise exception 'wrong answer: %', bad; end if;
end $$;
rollback;
