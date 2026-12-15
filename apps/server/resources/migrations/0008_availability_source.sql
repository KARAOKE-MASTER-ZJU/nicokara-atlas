-- 失效检查读到库里缺的分 P 时顺手收录，来源记为 availability
alter table videos drop constraint videos_source_check;
alter table videos add constraint videos_source_check
  check (source in ('manual', 'submission', 'availability') or source like 'subscription:%');
