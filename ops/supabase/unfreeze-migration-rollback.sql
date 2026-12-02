-- Only use as part of a deliberate rollback. First export any post-cutover ECS edits.
begin;
grant insert, update on public.library_state to anon, authenticated;
grant execute on function public.login_username(text) to anon, authenticated;
grant execute on function public.set_user_favorite(text, text, boolean) to anon, authenticated;
commit;
