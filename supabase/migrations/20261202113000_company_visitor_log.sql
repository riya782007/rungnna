-- A tied device may read or write visitor rows belonging to its own company.
drop policy if exists company_visits on public.config;
create policy company_visits on public.config as restrictive for all to authenticated
  using (id not like 'visit:%' or public.rj_full()
         or split_part(id, ':', 2) = public.rj_company()::text)
  with check (id not like 'visit:%' or public.rj_full()
              or split_part(id, ':', 2) = public.rj_company()::text);


-- The app waits for this confirmation before exchanging any visitor data.
create or replace function public.rj_visitor_sync_ready()
returns boolean language sql stable security invoker set search_path = ''
as $$
  select exists (
    select 1 from pg_catalog.pg_policies
    where schemaname = 'public' and tablename = 'config'
      and policyname = 'company_visits' and permissive = 'RESTRICTIVE'
  );
$$;
revoke all on function public.rj_visitor_sync_ready() from public, anon;
grant execute on function public.rj_visitor_sync_ready() to authenticated;

notify pgrst, 'reload schema';
