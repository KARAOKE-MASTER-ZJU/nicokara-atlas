alter table subscriptions add column last_stopped boolean not null default false;

alter table task_runs drop constraint task_runs_status_check,
  add constraint task_runs_status_check check (status in ('running', 'done', 'failed', 'stopped'));
