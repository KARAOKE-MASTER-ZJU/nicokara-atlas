import { computed, ref, shallowRef, watch } from "vue";
import type {
  ResourceReviews,
  ReviewChoice,
} from "../../domain/imports/resource-reviews.ts";
import { errorMessage } from "../../services/api/http.ts";
import {
  readResourceReviews,
  resolveResourceReview,
} from "../../services/api/imports-client.ts";
import {
  readPreference,
  writePreference,
} from "../../services/storage/preferences.ts";
import { useVisibleTaskRead } from "../tasks/use-visible-task-read.ts";

const collapseKey = "atlas-import-reviews-collapsed";
const pageSize = 30;
const pageCount = (total: number) => Math.max(1, Math.ceil(total / pageSize));

export function useResourceReviews(
  active: () => boolean,
  inReviews: () => boolean,
  libraryChanged: () => void,
) {
  const page = ref(1),
    state = shallowRef<ResourceReviews>({ items: [], total: 0 }),
    busy = shallowRef<ReadonlySet<string>>(new Set());
  const collapsed = ref(readPreference(collapseKey) === "true");
  const status = ref(""),
    loadError = ref("");
  const pages = computed(() => pageCount(state.value.total));
  let revision = 0;
  const refresh = useVisibleTaskRead(active, {
    live: inReviews,
    activeDelay: 5000,
    idleDelay: 30000,
    async read() {
      const requested = page.value,
        view = revision;
      try {
        return {
          requested,
          view,
          result: await readResourceReviews(requested),
        };
      } catch (error) {
        return { requested, view, error: errorMessage(error) };
      }
    },
    display({ requested, view, result, error }) {
      if (requested !== page.value || view !== revision || busy.value.size)
        return;
      loadError.value = error ? "核对列表暂时无法读取：" + error : "";
      if (!result) return;
      state.value = result;
      if (requested > pageCount(result.total))
        page.value = pageCount(result.total);
    },
  });

  watch([page, inReviews], () => {
    void refresh();
  });

  function toggle() {
    collapsed.value = !collapsed.value;
    writePreference(collapseKey, String(collapsed.value));
  }

  async function resolve(id: string, choice: ReviewChoice) {
    if (busy.value.has(id)) return;
    busy.value = new Set([...busy.value, id]);
    status.value = "正在保存核对结果…";
    try {
      const outcome = await resolveResourceReview(id, choice);
      revision++;
      state.value = {
        items: state.value.items.filter((item) => item.id !== id),
        total: Math.max(0, state.value.total - 1),
      };
      if (page.value > pages.value) page.value = pages.value;
      status.value = outcome.added
        ? "资源已加入所选歌曲，刷新页面查看。"
        : "核对记录已保存。";
      if (outcome.status === "resolved" && choice.action !== "ignore")
        libraryChanged();
    } catch (error) {
      status.value = errorMessage(error);
    } finally {
      busy.value = new Set([...busy.value].filter((key) => key !== id));
      void refresh();
    }
  }

  return {
    page,
    pages,
    state,
    busy,
    collapsed,
    status,
    loadError,
    toggle,
    resolve,
    refresh,
  };
}
