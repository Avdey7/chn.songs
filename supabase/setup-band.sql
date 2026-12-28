-- Run once in Supabase: SQL Editor > New query > paste > Run.
-- It adds one small table and does not touch the songs.
-- Everybody may read it, only signed-in editors may write (same as songs).
create table public.band (
  id text primary key,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

alter table public.band enable row level security;

create policy "band read" on public.band for select to anon, authenticated using (true);
create policy "band add" on public.band for insert to authenticated with check (true);
create policy "band change" on public.band for update to authenticated using (true) with check (true);
create policy "band remove" on public.band for delete to authenticated using (true);

grant select on public.band to anon, authenticated;
grant insert, update, delete on public.band to authenticated;
