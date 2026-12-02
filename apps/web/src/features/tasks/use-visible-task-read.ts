import { onBeforeUnmount, onMounted, watch } from "vue";
import { createTaskPoller } from "../../services/tasks/task-poller.ts";
import type { TaskPollerOptions } from "../../services/tasks/task-poller.ts";

export function useVisibleTaskRead<S>(
  active: () => boolean,
  options: TaskPollerOptions<S>,
) {
  const poller = createTaskPoller(options);
  const syncVisibility = () =>
    poller.setVisible(active() && document.visibilityState === "visible");
  watch(active, syncVisibility);
  onMounted(() => {
    document.addEventListener("visibilitychange", syncVisibility);
    syncVisibility();
  });
  onBeforeUnmount(() => {
    document.removeEventListener("visibilitychange", syncVisibility);
    poller.stop();
  });
  return poller.refresh;
}
