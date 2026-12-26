-- Storm data follows the paid switch (canvass isolation audit 2026-12-26, finding 5).
-- NOT APPLIED. These three tables could be read by any signed-in person straight from the database, around the company's Storm
-- layer switch. The app only reads and writes them on the server (service role: /api/canvass/weather, which checks the switch, and
-- the storm crons), so the direct read rules go. Row security stays on, so with no rule a direct read finds nothing. No rows change.
-- No app change needed; works before or after any deploy.
-- Rollback:
--   create policy weather_cache_authenticated_select on public.weather_cache for select to authenticated using (true);
--   create policy weather_swaths_authenticated_select on public.weather_swaths for select to authenticated using (true);
--   create policy weather_refresh_runs_authenticated_select on public.weather_refresh_runs for select to authenticated using (true);

begin;

drop policy if exists weather_cache_authenticated_select on public.weather_cache;
drop policy if exists weather_swaths_authenticated_select on public.weather_swaths;
drop policy if exists weather_refresh_runs_authenticated_select on public.weather_refresh_runs;

commit;
