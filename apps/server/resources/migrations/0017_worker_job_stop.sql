alter table worker_jobs drop constraint worker_jobs_status_check,
  add constraint worker_jobs_status_check check (status in ('queued', 'running', 'done', 'failed', 'stopped'));
