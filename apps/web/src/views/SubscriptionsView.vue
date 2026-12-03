<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import StatusMessage from "@/components/ui/StatusMessage.vue";
import { useNotice } from "@/composables/notice.ts";
import { errorMessage } from "@/services/api/http.ts";
import {
  createSubscription,
  deleteSubscription,
  listSubscriptions,
  runSubscription,
  updateSubscription,
} from "@/services/api/subscriptions-client.ts";
import type {
  Subscription,
  SubscriptionFields,
  SubscriptionKind,
} from "@/services/api/subscriptions-client.ts";
import { useCatalogStore } from "@/features/catalog/catalog-store.ts";

const catalog = useCatalogStore(),
  notify = useNotice();
const list = ref<Subscription[]>([]);
const loading = ref(true),
  error = ref(""),
  link = ref(""),
  name = ref(""),
  adding = ref(false),
  pending = ref("");
let timer: ReturnType<typeof setTimeout> | undefined;

const kindNames: Record<SubscriptionKind, string> = {
  uploader: "UP 主",
  season: "合集",
  series: "列表",
  favorite: "收藏夹",
  video: "视频分 P",
};
const intervals = [
  { value: 6, label: "每 6 小时" },
  { value: 12, label: "每 12 小时" },
  { value: 24, label: "每天" },
  { value: 72, label: "每 3 天" },
  { value: 168, label: "每周" },
];
const anyRunning = computed(() => list.value.some((item) => item.running));

async function load() {
  clearTimeout(timer);
  try {
    const before = new Set(
      list.value.filter((item) => item.running).map((item) => item.id),
    );
    list.value = await listSubscriptions();
    error.value = "";
    // 刚扫完的订阅可能收录了新资源，刷新曲库（审核角标随之更新）
    if (list.value.some((item) => before.has(item.id) && !item.running))
      void catalog.reload();
  } catch (cause) {
    error.value = errorMessage(cause);
  } finally {
    loading.value = false;
    // 有订阅在扫描时每几秒看一次结果
    if (anyRunning.value) timer = setTimeout(load, 4000);
  }
}
onMounted(load);
onBeforeUnmount(() => clearTimeout(timer));

async function add() {
  if (!link.value.trim() || adding.value) return;
  adding.value = true;
  try {
    const created = await createSubscription(link.value.trim(), {
      ...(name.value.trim() ? { name: name.value.trim() } : {}),
    });
    link.value = name.value = "";
    notify("已订阅「" + created.name + "」，开始第一次扫描");
    await runSubscription(created.id);
    await load();
  } catch (cause) {
    notify(errorMessage(cause));
  } finally {
    adding.value = false;
  }
}

async function change(item: Subscription, fields: SubscriptionFields) {
  pending.value = item.id;
  try {
    const updated = await updateSubscription(item.id, fields);
    list.value = list.value.map((entry) =>
      entry.id === updated.id ? updated : entry,
    );
  } catch (cause) {
    notify(errorMessage(cause));
  } finally {
    pending.value = "";
  }
}
async function run(item: Subscription) {
  pending.value = item.id;
  try {
    await runSubscription(item.id);
    notify("已开始扫描「" + item.name + "」");
    await load();
  } catch (cause) {
    notify(errorMessage(cause));
  } finally {
    pending.value = "";
  }
}
async function remove(item: Subscription) {
  if (
    !window.confirm("取消订阅「" + item.name + "」？已经收录的资源不受影响。")
  )
    return;
  pending.value = item.id;
  try {
    await deleteSubscription(item.id);
    list.value = list.value.filter((entry) => entry.id !== item.id);
    notify("已取消订阅");
  } catch (cause) {
    notify(errorMessage(cause));
  } finally {
    pending.value = "";
  }
}

/** 订阅来源在 B 站上的地址 */
function sourceLink(item: Subscription) {
  if (/^https?:\/\//.test(item.target)) return item.target;
  if (item.kind === "uploader" && /^\d+$/.test(item.target))
    return "https://space.bilibili.com/" + item.target;
  if (item.kind === "video")
    return "https://www.bilibili.com/video/" + item.target + "/";
  if (item.kind === "favorite" && /^\d+$/.test(item.target))
    return "https://www.bilibili.com/medialist/detail/ml" + item.target;
  return undefined;
}

function resultText(item: Subscription) {
  const result = item.lastResult;
  if (!result) return "";
  return [
    "新收录 " + result.created + (item.kind === "video" ? " 个分 P" : ""),
    "已在库 " + result.known + (item.kind === "video" ? " 个分 P" : ""),
    item.keywordFilter ? "非卡拉 OK 跳过 " + result.skipped : "",
    result.failed ? "失败 " + result.failed : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

function ago(value: string) {
  const minutes = Math.round((Date.now() - new Date(value).getTime()) / 60000);
  if (minutes < 1) return "刚刚";
  if (minutes < 60) return minutes + " 分钟前";
  const hours = Math.round(minutes / 60);
  if (hours < 48) return hours + " 小时前";
  return Math.round(hours / 24) + " 天前";
}
</script>

<template>
  <section class="subs-page" data-subscriptions-page>
    <div class="subs-panel">
      <form class="subs-add" @submit.prevent="add">
        <div class="add-fields">
          <input
            v-model="link"
            name="link"
            required
            aria-label="订阅链接"
            placeholder="UP 主空间、合集、列表、收藏夹或视频链接，或 UP 主 UID"
          />
          <input
            v-model="name"
            name="name"
            aria-label="名称（可选）"
            placeholder="名称（可选）"
          />
          <button type="submit" class="primary-button" :disabled="adding">
            {{ adding ? "添加中…" : "订阅" }}
          </button>
        </div>
        <p class="hint">
          定期扫描来源里的新视频，收录为未审核，在审核页处理。已在曲库里的（包括被拒绝的）不会重复收录。有些
          UP 主是在同一个视频里持续追加分
          P，这种直接订阅那个视频，会只收新出现的分 P。
        </p>
      </form>

      <StatusMessage :text="error" tone="error" />
      <p v-if="loading" class="empty">正在载入…</p>
      <p v-else-if="!list.length" class="empty">还没有订阅</p>
      <ul v-else class="subs-list">
        <li
          v-for="item in list"
          :key="item.id"
          class="sub"
          :class="{ disabled: !item.enabled }"
          :data-subscription="item.id"
        >
          <div class="sub-main">
            <div class="sub-title">
              <b>{{ item.name }}</b>
              <span class="kind">{{ kindNames[item.kind] }}</span>
              <a
                v-if="sourceLink(item)"
                class="source"
                :href="sourceLink(item)"
                target="_blank"
                rel="noreferrer"
                >{{ item.target }}</a
              >
              <span v-else class="source">{{ item.target }}</span>
            </div>
            <div class="sub-status">
              <span v-if="item.running" class="running">扫描中…</span>
              <template v-else-if="item.lastRunAt">
                <span>上次扫描 {{ ago(item.lastRunAt) }}</span>
                <span v-if="item.lastResult">{{ resultText(item) }}</span>
              </template>
              <span v-else>尚未扫描</span>
            </div>
            <p v-if="item.lastError && !item.running" class="sub-error">
              {{ item.lastError }}
            </p>
            <div class="sub-options">
              <label
                ><input
                  type="checkbox"
                  :checked="item.enabled"
                  :disabled="pending === item.id"
                  @change="
                    change(item, {
                      enabled: ($event.target as HTMLInputElement).checked,
                    })
                  "
                />启用</label
              >
              <label
                ><input
                  type="checkbox"
                  :checked="item.keywordFilter"
                  :disabled="pending === item.id"
                  @change="
                    change(item, {
                      keywordFilter: ($event.target as HTMLInputElement)
                        .checked,
                    })
                  "
                />只收标题含卡拉 OK 关键词的视频</label
              >
              <select
                aria-label="扫描间隔"
                :value="item.intervalHours"
                :disabled="pending === item.id"
                @change="
                  change(item, {
                    intervalHours: Number(
                      ($event.target as HTMLSelectElement).value,
                    ),
                  })
                "
              >
                <option
                  v-for="option in intervals"
                  :key="option.value"
                  :value="option.value"
                >
                  {{ option.label }}
                </option>
                <option
                  v-if="!intervals.some((o) => o.value === item.intervalHours)"
                  :value="item.intervalHours"
                >
                  每 {{ item.intervalHours }} 小时
                </option>
              </select>
            </div>
          </div>
          <div class="sub-actions">
            <button
              type="button"
              :data-run="item.id"
              :disabled="item.running || pending === item.id"
              @click="run(item)"
            >
              立即扫描
            </button>
            <button
              type="button"
              class="ghost"
              :data-remove="item.id"
              :disabled="pending === item.id"
              @click="remove(item)"
            >
              取消订阅
            </button>
          </div>
        </li>
      </ul>
    </div>
  </section>
</template>

<style scoped>
@layer components {
  .subs-page {
    max-inline-size: 980px;
    margin-inline: auto;
    padding: 16px var(--gutter, 16px) 32px;
  }
  .subs-panel {
    border: 1px solid var(--line);
    border-radius: var(--radius);
    background: var(--surface);
    overflow: hidden;
  }
  .subs-add {
    display: grid;
    gap: 8px;
    padding: 16px 20px;
    border-block-end: 1px solid var(--line);
    background: var(--subtle);
  }
  .add-fields {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 12rem auto;
    gap: 8px;
  }
  .hint {
    margin: 0;
    color: var(--muted);
    font-size: var(--text-small);
  }
  .empty {
    margin: 0;
    padding: 48px 0;
    text-align: center;
    color: var(--muted);
  }
  .subs-list {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .sub {
    display: flex;
    align-items: flex-start;
    gap: 16px;
    padding: 14px 20px;
  }
  .sub + .sub {
    border-block-start: 1px solid var(--line);
  }
  .sub.disabled .sub-title,
  .sub.disabled .sub-status {
    opacity: 0.55;
  }
  .sub-main {
    display: grid;
    flex: 1;
    min-inline-size: 0;
    gap: 6px;
  }
  .sub-title {
    display: flex;
    align-items: baseline;
    gap: 8px;
    min-inline-size: 0;
  }
  .sub-title b {
    flex: none;
    color: var(--ink);
  }
  .kind {
    flex: none;
    padding: 0 6px;
    border: 1px solid var(--line);
    border-radius: 4px;
    background: var(--subtle);
    color: var(--secondary);
    font-size: 0.75rem;
  }
  .source {
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
    color: var(--muted);
    font-size: var(--text-small);
    text-decoration: none;
  }
  a.source:hover {
    color: var(--accent);
  }
  .sub-status {
    display: flex;
    flex-wrap: wrap;
    gap: 4px 12px;
    color: var(--muted);
    font-size: var(--text-small);
  }
  .running {
    color: var(--accent);
  }
  .sub-error {
    margin: 0;
    color: var(--danger);
    font-size: var(--text-small);
  }
  .sub-options {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 16px;
    color: var(--secondary);
    font-size: var(--text-small);
  }
  .sub-options label {
    display: inline-flex;
    align-items: center;
    gap: 5px;
  }
  .sub-options select {
    inline-size: auto;
    min-block-size: 0;
    padding-block: 1px;
    font-size: var(--text-small);
  }
  .sub-actions {
    display: flex;
    flex: none;
    gap: 6px;
  }
  .ghost {
    border-color: transparent;
    background: transparent;
    color: var(--secondary);
  }
  .ghost:hover:not(:disabled) {
    color: var(--danger);
  }
  @media (max-width: 720px) {
    .add-fields {
      grid-template-columns: minmax(0, 1fr);
    }
    .sub {
      flex-wrap: wrap;
      padding-inline: 14px;
    }
    .sub-actions {
      inline-size: 100%;
      justify-content: flex-end;
    }
  }
}
</style>
