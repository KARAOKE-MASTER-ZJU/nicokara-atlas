-- Run immediately before the final export. Retain the old tables as a read-only migration snapshot.
begin;
revoke insert, update, delete on public.library_state from anon, authenticated;
revoke execute on function public.login_username(text) from public, anon, authenticated;
revoke execute on function public.set_user_favorite(text, text, boolean) from public, anon, authenticated;
commit;
