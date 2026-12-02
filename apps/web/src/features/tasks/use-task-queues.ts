import { computed, onBeforeUnmount, onMounted, shallowRef, watch } from "vue";
import { activeTask, blankQueues } from "../../domain/tasks/model.ts";
import type {
  CheckJob,
  ResourceJob,
  TaskControl,
  TaskJob,
  TaskLane,
  TaskQueues,
  VocalJob,
} from "../../domain/tasks/model.ts";
import {
  controlTask,
  readTaskQueues,
  startCheckTask,
  startManualTask,
  startSearchTask,
  startSourceTask,
  startVocalTask,
} from "../../services/api/tasks-client.ts";
import type { ManualIntent } from "../../services/api/tasks-client.ts";
import {
  readPreference,
  writePreference,
} from "../../services/storage/preferences.ts";
import { createTaskRequestIds } from "../../services/tasks/request-ids.ts";
import { createTaskPoller } from "../../services/tasks/task-poller.ts";
import { useAccountStore } from "../account/account-store.ts";

type Submission = TaskLane | "manual";

function initialDismissals(kind: TaskLane) {
  const ids = new Set<string>();
  try {
    const saved: unknown = JSON.parse(
      readPreference("atlas-dismissed-tasks-" + kind) ?? "[]",
    );
    if (Array.isArray(saved))
      for (const id of saved) if (typeof id === "string") ids.add(id);
    const legacy =
      kind === "resource" && readPreference("atlas-dismissed-resource-job-v2");
    if (legacy) ids.add(legacy);
  } catch {
    /* Unreadable optional history preferences do not block progress. */
  }
  return ids;
}

export function useTaskQueues(visible: () => boolean) {
  const account = useAccountStore();
  const snapshot = shallowRef<TaskQueues>(blankQueues);
  const pending = shallowRef<ReadonlySet<string>>(new Set());
  const dismissals = {
    resource: initialDismissals("resource"),
    check: initialDismissals("check"),
    vocal: initialDismissals("vocal"),
  };
  const observed = new Set<string>();
  const requestIds = createTaskRequestIds(() => crypto.randomUUID());
  let revision = 0;
  const signedIn = () =>
    !!account.profile && !account.profile.mustChangePassword;
  const live = computed(
    () =>
      activeTask(snapshot.value.resource) ||
      snapshot.value.resource?.queued.some(activeTask) ||
      snapshot.value.check.some(activeTask) ||
      snapshot.value.vocal.some(activeTask),
  );
  const available = () =>
    visible() && signedIn() && document.visibilityState === "visible";
  const poller = createTaskPoller({
    live: () => Boolean(live.value),
    async read() {
      const owner = account.epoch,
        current = revision;
      return { owner, current, queues: await readTaskQueues() };
    },
    display({ owner, current, queues }) {
      if (owner !== account.epoch || current !== revision || !available())
        return;
      if (queues.resource && activeTask(queues.resource))
        observed.add(queues.resource.id);
      for (const job of queues.resource?.queued ?? [])
        if (activeTask(job)) observed.add(job.id);
      snapshot.value = { ...snapshot.value, ...queues };
    },
  });

  function onVisibility() {
    poller.setVisible(available());
  }

  watch(
    () => account.epoch,
    () => {
      revision++;
      observed.clear();
      requestIds.clear();
      snapshot.value = blankQueues;
      pending.value = new Set();
      onVisibility();
      void poller.refresh();
    },
  );
  watch([visible, signedIn], onVisibility);
  onMounted(() => {
    document.addEventListener("visibilitychange", onVisibility);
    onVisibility();
  });
  onBeforeUnmount(() => {
    document.removeEventListener("visibilitychange", onVisibility);
    poller.stop();
  });

  function running(key: string) {
    return pending.value.has(key);
  }
  function start(key: string) {
    pending.value = new Set([...pending.value, key]);
  }
  function finish(key: string, owner: number) {
    if (account.epoch !== owner) return;
    const next = new Set(pending.value);
    next.delete(key);
    pending.value = next;
    void poller.refresh();
  }

  function resourceResponse(job: ResourceJob) {
    const current = snapshot.value.resource;
    observed.add(job.id);
    const main =
      current?.id === job.id
        ? { ...job, queued: current.queued }
        : current && activeTask(current) && activeTask(job)
          ? {
              ...current,
              queued: [
                ...current.queued.filter((item) => item.id !== job.id),
                job,
              ],
            }
          : job;
    snapshot.value = { ...snapshot.value, resource: main };
  }

  async function submit<Job extends TaskJob>(
    kind: Submission,
    intent: unknown,
    send: (id: string) => Promise<Job>,
    accept: (job: Job) => void,
  ) {
    if (running(kind)) return;
    if (!signedIn()) throw new Error("请先登录后提交任务");
    const owner = account.epoch,
      id = requestIds.requestId(kind, intent);
    start(kind);
    try {
      const job = await send(id);
      if (owner !== account.epoch) return;
      revision++;
      requestIds.acknowledge(kind, id);
      accept(job);
      return job;
    } finally {
      finish(kind, owner);
    }
  }

  function search(ids: readonly string[]) {
    return submit(
      "resource",
      ids,
      (id) => startSearchTask(ids, id),
      resourceResponse,
    );
  }
  async function startSource(input: string) {
    if (!signedIn()) throw new Error("请先登录后提交任务");
    const owner = account.epoch;
    const job = await startSourceTask(input);
    if (owner === account.epoch) {
      revision++;
      resourceResponse(job);
      void poller.refresh();
    }
    return job.id;
  }

  function manual(intent: ManualIntent) {
    return submit(
      "manual",
      intent,
      (id) => startManualTask(intent, id),
      resourceResponse,
    );
  }
  function check(ids: readonly string[]) {
    return submit(
      "check",
      ids,
      (id) => startCheckTask(ids, id),
      (job) => {
        snapshot.value = {
          ...snapshot.value,
          check: [
            job,
            ...snapshot.value.check.filter((item) => item.id !== job.id),
          ],
        };
      },
    );
  }
  function vocal(ids: readonly string[]) {
    return submit(
      "vocal",
      ids,
      (id) => startVocalTask(ids, id),
      (job) => {
        snapshot.value = {
          ...snapshot.value,
          vocal: [
            job,
            ...snapshot.value.vocal.filter((item) => item.id !== job.id),
          ],
        };
      },
    );
  }

  function showUpdated(
    lane: TaskLane,
    id: string,
    updated: Awaited<ReturnType<typeof controlTask>>,
  ) {
    const current = snapshot.value;
    if (lane === "resource") {
      if (!current.resource) return;
      const job = updated as ResourceJob | null;
      const resource =
        current.resource.id === id
          ? job
            ? { ...job, queued: current.resource.queued }
            : null
          : {
              ...current.resource,
              queued: current.resource.queued.flatMap((item) =>
                item.id !== id
                  ? [item]
                  : job && job.status !== "cancelled"
                    ? [job]
                    : [],
              ),
            };
      snapshot.value = { ...current, resource };
    } else if (lane === "check") {
      const job = updated as CheckJob | null;
      snapshot.value = {
        ...current,
        check: current.check.flatMap((item) =>
          item.id !== id ? [item] : job ? [job] : [],
        ),
      };
    } else {
      const job = updated as VocalJob | null;
      snapshot.value = {
        ...current,
        vocal: current.vocal.flatMap((item) =>
          item.id !== id ? [item] : job ? [job] : [],
        ),
      };
    }
  }

  async function control(lane: TaskLane, job: TaskJob, action: TaskControl) {
    const key = lane + ":" + job.id;
    if (running(key) || !signedIn()) return;
    const owner = account.epoch;
    start(key);
    try {
      const updated = await controlTask(lane, job, action);
      if (owner !== account.epoch) return;
      revision++;
      if (action === "dismiss") {
        dismissals[lane].add(job.id);
        writePreference(
          "atlas-dismissed-tasks-" + lane,
          JSON.stringify([...dismissals[lane]]),
        );
      }
      showUpdated(lane, job.id, updated);
    } finally {
      finish(key, owner);
    }
  }

  function visibleLane<Job extends TaskJob>(
    lane: TaskLane,
    jobs: readonly Job[],
  ) {
    const active = jobs.filter(activeTask);
    return active.length
      ? active
      : jobs.filter((job) => !dismissals[lane].has(job.id)).slice(0, 1);
  }
  const resource = computed(() => {
    const job = snapshot.value.resource;
    if (!job || job.status === "cancelled") return null;
    if (activeTask(job)) return job;
    if (dismissals.resource.has(job.id)) return null;
    return job.status !== "completed" ||
      job.failures.length ||
      observed.has(job.id)
      ? job
      : null;
  });
  const checkJobs = computed(() => visibleLane("check", snapshot.value.check));
  const vocalJobs = computed(() => visibleLane("vocal", snapshot.value.vocal));
  const searchQueued = computed(() => activeTask(snapshot.value.resource));

  return {
    resource,
    checkJobs,
    vocalJobs,
    searchQueued,
    running,
    search,
    startSource,
    manual,
    check,
    vocal,
    control,
  };
}
