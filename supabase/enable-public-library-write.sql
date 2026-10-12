-- Run this once in Supabase Dashboard -> SQL Editor.
-- This matches the current website mode where recording/editing does not
-- require an administrator login.
-- Security note: anyone who can open the website can overwrite the shared
-- library. Remove these policies when administrator-only editing is restored.

alter table public.library_state enable row level security;

drop policy if exists "public can insert library" on public.library_state;
drop policy if exists "public can update library" on public.library_state;

create policy "public can insert library"
on public.library_state
for insert
to anon
with check (id = 'main');

create policy "public can update library"
on public.library_state
for update
to anon
using (id = 'main')
with check (id = 'main');

grant select, insert, update on public.library_state to anon;
