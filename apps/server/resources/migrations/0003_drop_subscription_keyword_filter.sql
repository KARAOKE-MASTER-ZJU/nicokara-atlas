alter table subscriptions drop column keyword_filter;

update subscriptions set last_result = last_result - 'skipped'
where last_result ? 'skipped';

update task_runs set progress = progress - 'skipped'
where kind = 'subscription' and progress ? 'skipped';
