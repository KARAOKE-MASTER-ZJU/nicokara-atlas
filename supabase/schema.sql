create extension if not exists citext;

create table if not exists public.profiles (
  id uuid primary key default gen_random_uuid(),
  username citext not null unique check (char_length(username::text) between 2 and 24),
  created_at timestamptz not null default now()
);

create table if not exists public.user_favorites (
  profile_id uuid not null references public.profiles(id) on delete cascade,
  item_id text not null,
  created_at timestamptz not null default now(),
  primary key (profile_id, item_id)
);

create table if not exists public.library_state (
  id text primary key check (id = 'main'),
  data jsonb not null,
  updated_at timestamptz not null default now()
);

create table if not exists public.admin_users (
  user_id uuid primary key references auth.users(id) on delete cascade
);

alter table public.profiles enable row level security;
alter table public.user_favorites enable row level security;
alter table public.library_state enable row level security;
alter table public.admin_users enable row level security;

drop policy if exists "public library read" on public.library_state;
drop policy if exists "admins can insert library" on public.library_state;
drop policy if exists "admins can update library" on public.library_state;
drop policy if exists "public can insert library" on public.library_state;
drop policy if exists "public can update library" on public.library_state;
drop policy if exists "admins can identify themselves" on public.admin_users;

create policy "public library read" on public.library_state for select using (true);
create policy "admins can insert library" on public.library_state for insert to authenticated
  with check (exists (select 1 from public.admin_users where user_id = auth.uid()));
create policy "admins can update library" on public.library_state for update to authenticated
  using (exists (select 1 from public.admin_users where user_id = auth.uid()))
  with check (exists (select 1 from public.admin_users where user_id = auth.uid()));
-- Temporary open-edit mode: the browser uses the publishable/anon key.
-- The table only accepts the single shared row whose id is "main".
create policy "public can insert library" on public.library_state for insert to anon
  with check (id = 'main');
create policy "public can update library" on public.library_state for update to anon
  using (id = 'main')
  with check (id = 'main');
create policy "admins can identify themselves" on public.admin_users for select to authenticated
  using (user_id = auth.uid());

create or replace function public.login_username(p_username text)
returns table(profile_id uuid, username text)
language plpgsql security definer set search_path = public
as $$
declare cleaned text := trim(p_username);
begin
  if char_length(cleaned) < 2 or char_length(cleaned) > 24 then
    raise exception '用户名长度应为 2 到 24 个字符';
  end if;
  insert into profiles(username) values (cleaned)
  on conflict on constraint profiles_username_key do nothing;
  return query select p.id, p.username::text from profiles p where p.username = cleaned::citext;
end;
$$;

create or replace function public.get_user_favorites(p_username text)
returns table(item_id text)
language sql security definer set search_path = public
as $$
  select f.item_id from user_favorites f
  join profiles p on p.id = f.profile_id
  where p.username = trim(p_username)::citext
  order by f.created_at;
$$;

create or replace function public.set_user_favorite(p_username text, p_item_id text, p_enabled boolean)
returns void
language plpgsql security definer set search_path = public
as $$
declare target_profile uuid;
begin
  select id into target_profile from profiles where username = trim(p_username)::citext;
  if target_profile is null then raise exception '用户不存在'; end if;
  if p_enabled then
    insert into user_favorites(profile_id, item_id) values (target_profile, p_item_id)
    on conflict do nothing;
  else
    delete from user_favorites where profile_id = target_profile and item_id = p_item_id;
  end if;
end;
$$;

revoke all on public.profiles, public.user_favorites, public.admin_users from anon, authenticated;
grant select on public.library_state to anon, authenticated;
grant insert, update on public.library_state to anon;
grant insert, update on public.library_state to authenticated;
grant select on public.admin_users to authenticated;
grant execute on function public.login_username(text) to anon, authenticated;
grant execute on function public.get_user_favorites(text) to anon, authenticated;
grant execute on function public.set_user_favorite(text, text, boolean) to anon, authenticated;
