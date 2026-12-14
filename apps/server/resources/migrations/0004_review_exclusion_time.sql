alter table songs add column excluded_at timestamptz;
alter table videos add column excluded_at timestamptz;

update songs s set excluded_at = coalesce((
  select a.at from audit_log a
  where a.entity = 'song' and a.entity_id = s.id and a.after->>'status' = 'excluded'
    and a.before->>'status' is distinct from 'excluded'
  order by a.id desc limit 1
), s.created_at) where s.status = 'excluded';

update videos v set excluded_at = coalesce((
  select a.at from audit_log a
  where a.entity = 'video' and a.entity_id = v.id and a.after->>'status' = 'rejected'
    and a.before->>'status' is distinct from 'rejected'
  order by a.id desc limit 1
), v.created_at) where v.status = 'rejected';

create function track_exclusion_time() returns trigger language plpgsql as $$
begin
  if new.status <> tg_argv[0] then
    new.excluded_at := null;
  elsif tg_op = 'INSERT' or old.status is distinct from new.status then
    new.excluded_at := now();
  end if;
  return new;
end $$;

create trigger song_exclusion_time before insert or update of status on songs
  for each row execute function track_exclusion_time('excluded');
create trigger video_exclusion_time before insert or update of status on videos
  for each row execute function track_exclusion_time('rejected');

create index songs_exclusion_time on songs (excluded_at desc, id desc) where status = 'excluded';
create index videos_exclusion_time on videos (excluded_at desc, id desc) where status = 'rejected';
