import { ref } from "vue";
import type { CatalogSnapshot } from "@/domain/catalog/model.ts";
import { reviewBadgeTotal, type ReviewReport } from "@/domain/review/queue.ts";
import { readSiteStatus } from "@/services/api/status-client.ts";

interface ReviewStatus {
  readonly catalog: { readonly reviewTotal: number };
}

/** 顶部导航栏「审核」角标：状态接口与审核队列共用这一份计数 */
export function createReviewBadge(
  readStatus: () => Promise<ReviewStatus> = readSiteStatus,
) {
  const count = ref(0);
  let generation = 0;

  /** 从状态接口读取；请求失败时保留已有数字，旧请求的结果不覆盖新状态 */
  async function refresh() {
    const ticket = ++generation;
    try {
      const status = await readStatus();
      if (ticket === generation) count.value = status.catalog.reviewTotal;
    } catch {
      // 保留已有数字，不清零
    }
  }

  /** 审核队列加载、审核、排除或处理报错后，用最新队列数据同步 */
  function sync(snapshot: CatalogSnapshot, reports: readonly ReviewReport[]) {
    generation++;
    count.value = reviewBadgeTotal(snapshot, reports);
  }

  /** 状态页已经读到最新状态，直接采用其中的角标数字 */
  function set(total: number) {
    generation++;
    count.value = total;
  }

  function reset() {
    generation++;
    count.value = 0;
  }

  return { count, refresh, sync, set, reset };
}

const badge = createReviewBadge();

export function useReviewBadge() {
  return badge;
}
