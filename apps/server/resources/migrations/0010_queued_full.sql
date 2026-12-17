alter table subscriptions add column queued_full boolean not null default false;

-- 旧断点没有记录扫描模式，从断点读到结尾以免漏页。已在队列里的按升级时的设置判断。
update subscriptions
   set queued_full = cursor ? 'resume'
       or kind not in ('uploader', 'favorite')
       or not (cursor @> '{"complete": true}')
       or coalesce((cursor->>'sinceFull')::int, 0) + 1 >= coalesce(
         (select (value->>'fullScanEvery')::int from app_settings where key='maintenance'), 5)
 where queued or running_since is not null or cursor ? 'resume';
