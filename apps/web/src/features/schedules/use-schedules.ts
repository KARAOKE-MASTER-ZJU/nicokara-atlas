import { computed, ref, shallowRef } from "vue";
import {
  defaultSubscriptionTiming,
  editableSchedule,
  maintenanceOrder,
  newSubscription,
  scheduleTitle,
  taskRunning,
} from "../../domain/schedules/model.ts";
import type {
  ScheduleAction,
  ScheduleDraft,
  ScheduledTask,
  Schedules,
} from "../../domain/schedules/model.ts";
import { saveSubscriptionSources } from "../../domain/schedules/save-subscriptions.ts";
import { errorMessage } from "../../services/api/http.ts";
import {
  controlSchedule,
  controlSubscriptions,
  readSchedules,
  saveSchedule,
} from "../../services/api/schedules-client.ts";
import { useVisibleTaskRead } from "../tasks/use-visible-task-read.ts";

export function useSchedules(active: () => boolean) {
  const data = shallowRef<Schedules>({
    tasks: [],
    subscriptionTiming: defaultSubscriptionTiming,
  });
  const loaded = ref(false),
    loadError = ref(""),
    notice = ref(""),
    busy = ref(false),
    expanded = ref(false);
  const form = shallowRef<{ key: number; initial: ScheduleDraft }>();
  const maintenance = computed(() =>
    data.value.tasks
      .filter((task) => task.kind !== "subscription")
      .sort((a, b) => maintenanceOrder(a) - maintenanceOrder(b)),
  );
  const subscriptions = computed(() =>
    data.value.tasks.filter((task) => task.kind === "subscription"),
  );
  const usable = computed(() =>
    subscriptions.value.filter((task) => !task.config.sourceUnavailable),
  );
  const enabled = computed(() => usable.value.some((task) => task.enabled));
  let revision = 0,
    nextForm = 0;
  const refresh = useVisibleTaskRead(active, {
    live: () =>
      data.value.tasks.some(
        (task) => taskRunning(task) || task.config.sourceInfoPending,
      ),
    async read() {
      const observed = revision;
      try {
        return { observed, result: await readSchedules() };
      } catch (error) {
        return { observed, error: errorMessage(error) };
      }
    },
    display({ observed, result, error }) {
      if (observed !== revision || busy.value) return;
      loadError.value = error ?? "";
      if (result) {
        data.value = result;
        loaded.value = true;
      }
    },
    activeDelay: 3000,
    idleDelay: 10000,
  });

  function open(initial: ScheduleDraft) {
    if (!busy.value) form.value = { key: ++nextForm, initial };
  }
  function close() {
    if (!busy.value) form.value = undefined;
  }
  function edit(task: ScheduledTask) {
    const draft = editableSchedule(task);
    if (draft) open(draft);
  }
  const add = () => open(newSubscription(data.value.subscriptionTiming));
  const settings = () =>
    open(newSubscription(data.value.subscriptionTiming, true));

  async function mutate<T>(operation: () => Promise<T>) {
    if (busy.value) return;
    busy.value = true;
    revision++;
    try {
      return await operation();
    } catch (error) {
      notice.value = errorMessage(error);
    } finally {
      busy.value = false;
      void refresh();
    }
  }

  function apply(draft: ScheduleDraft, inputs: readonly string[]) {
    return mutate(async () => {
      if (draft.kind === "subscription" && !draft.sharedTiming) {
        if (!inputs.some((input) => input.trim())) {
          notice.value = "请填写收藏集链接或 UP 主 UID。";
          return;
        }
        const result = await saveSubscriptionSources(inputs, (input) =>
          saveSchedule({ ...draft, config: { ...draft.config, input } }),
        );
        if (result.pending.length) {
          notice.value =
            "已保存 " +
            result.saved +
            " 个，" +
            result.pending.length +
            " 个未保存，请检查后重试。 " +
            result.problems.join("；");
          return result.pending;
        }
        notice.value =
          "已加入 " + result.saved + " 个订阅，来源信息将在后台读取。";
      } else {
        await saveSchedule(draft);
        notice.value = "定时任务已保存。";
      }
      form.value = undefined;
    });
  }

  function control(task: ScheduledTask, action: ScheduleAction) {
    if (busy.value) return;
    if (
      action === "delete" &&
      !window.confirm(
        "删除订阅「" + scheduleTitle(task) + "」？已导入的歌曲和资源会保留。",
      )
    )
      return;
    return mutate(async () => {
      await controlSchedule(task.id, action);
      notice.value =
        action === "run"
          ? "已请求执行，进度将自动更新。"
          : action === "delete"
            ? "订阅已删除，已导入的歌曲和资源已保留。"
            : "定时任务已更新。";
    });
  }
  function controlAll(action: Exclude<ScheduleAction, "delete">) {
    return mutate(async () => {
      await controlSubscriptions(action);
      notice.value =
        action === "run" ? "已请求更新全部订阅。" : "全部订阅状态已更新。";
    });
  }
  return {
    data,
    loaded,
    loadError,
    notice,
    busy,
    form,
    expanded,
    maintenance,
    subscriptions,
    usable,
    enabled,
    edit,
    add,
    settings,
    close,
    apply,
    control,
    controlAll,
  };
}
