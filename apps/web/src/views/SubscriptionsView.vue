<script setup lang="ts">
import {
  computed,
  nextTick,
  onActivated,
  onBeforeUnmount,
  onDeactivated,
  ref,
  useTemplateRef,
} from "vue";
import AtlasIcon from "@/components/ui/AtlasIcon.vue";
import { useNotice } from "@/composables/notice.ts";
import { errorMessage } from "@/services/api/http.ts";
import {
  createSubscription,
  deleteSubscription,
  listSubscriptions,
  readMaintenance,
  runSubscription,
  startAvailabilityCheck,
  stopSubscription,
  updateMaintenance,
  updateSubscription,
} from "@/services/api/subscriptions-client.ts";
import type {
  AvailabilityStatus,
  MaintenanceSettings,
  Subscription,
  SubscriptionFields,
  SubscriptionKind,
} from "@/services/api/subscriptions-client.ts";
import { useCatalogStore } from "@/features/catalog/catalog-store.ts";
import { acquiredCounts } from "@/domain/status/format.ts";

const catalog = useCatalogStore(),
  notify = useNotice();
const list = ref<Subscription[]>([]);
const loaded = ref(false),
  loading = ref(true),
  error = ref(""),
  link = ref(""),
  name = ref(""),
  adding = ref(false),
  pending = ref("");
const subList = useTemplateRef<HTMLUListElement>("subList");
const editingId = ref(""),
  draftName = ref(""),
  savingName = ref(false),
  editError = ref("");
const rowBusy = (id: string) =>
  pending.value === id || (savingName.value && editingId.value === id);
let timer: ReturnType<typeof setTimeout> | undefined;
// 维护设置：表单里的值与服务器上的值分开，改了才显示保存
const settings = ref<MaintenanceSettings | null>(null);
const form = ref<MaintenanceSettings>({
  fullScanEvery: 5,
  recheckHours: 168,
  checkIntervalHours: 24,
});
const status = ref<AvailabilityStatus | null>(null);
const savingSettings = ref(false);
const settingsDirty = computed(
  () =>
    !!settings.value &&
    (Object.keys(form.value) as (keyof MaintenanceSettings)[]).some(
      (key) => form.value[key] !== settings.value![key],
    ),
);
// 复查间隔应长于订阅完整扫描的周期，否则被订阅覆盖的资源也会被单独复查
const coverage = computed(() => {
  const longest = Math.max(
    24,
    ...list.value
      .filter((item) => item.enabled)
      .map((item) => item.intervalHours),
  );
  return longest * form.value.fullScanEvery;
});
const checking = computed(() => !!status.value?.runningSince);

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
const anyRunning = computed(
  () =>
    list.value.some((item) => item.running || item.queuePosition !== null) ||
    checking.value,
);

let active = false;
let request = 0;

async function load() {
  const ticket = ++request;
  clearTimeout(timer);
  if (!loaded.value) loading.value = true;
  try {
    const before = new Set(
      list.value.filter((item) => item.running).map((item) => item.id),
    );
    const [subscriptions, maintenance] = await Promise.all([
      listSubscriptions(),
      readMaintenance(),
    ]);
    if (ticket !== request) return;
    list.value = subscriptions;
    if (
      editingId.value &&
      !savingName.value &&
      !list.value.some((entry) => entry.id === editingId.value)
    )
      cancelEdit();
    status.value = maintenance.status;
    if (!settings.value || !settingsDirty.value)
      form.value = { ...maintenance.settings };
    settings.value = maintenance.settings;
    loaded.value = true;
    error.value = "";
    // 刚扫完的订阅可能收录了新资源，刷新曲库（审核角标随之更新）
    if (list.value.some((item) => before.has(item.id) && !item.running))
      void catalog.reload();
  } catch (cause) {
    if (ticket === request) error.value = errorMessage(cause);
  } finally {
    if (ticket === request) {
      loading.value = false;
      // 有订阅在扫描时每几秒看一次结果；切走后停止轮询
      if (active && anyRunning.value) timer = setTimeout(load, 4000);
    }
  }
}
function stopPolling() {
  active = false;
  request++;
  clearTimeout(timer);
  if (!savingName.value) cancelEdit();
}
onActivated(() => {
  active = true;
  void load();
});
onDeactivated(stopPolling);
onBeforeUnmount(stopPolling);

async function add() {
  if (!link.value.trim() || adding.value) return;
  adding.value = true;
  try {
    const created = await createSubscription(link.value.trim(), {
      ...(name.value.trim() ? { name: name.value.trim() } : {}),
    });
    link.value = name.value = "";
    notify(
      created.queuePosition !== null
        ? "已订阅「" + created.name + "」，排队中"
        : "已订阅「" + created.name + "」，开始第一次扫描",
    );
    await load();
  } catch (cause) {
    notify(errorMessage(cause), "error");
  } finally {
    adding.value = false;
  }
}

async function change(item: Subscription, fields: SubscriptionFields) {
  const wasActive = item.running || item.queuePosition !== null;
  pending.value = item.id;
  try {
    const updated = await updateSubscription(item.id, fields);
    list.value = list.value.map((entry) =>
      entry.id === updated.id ? updated : entry,
    );
    if (fields.enabled === false && wasActive) await load();
  } catch (cause) {
    notify(errorMessage(cause), "error");
  } finally {
    pending.value = "";
  }
}
async function run(item: Subscription) {
  pending.value = item.id;
  try {
    const updated = await runSubscription(item.id);
    notify(
      updated.queuePosition !== null
        ? "「" + item.name + "」已加入扫描队列"
        : "已开始扫描「" + item.name + "」",
    );
    await load();
  } catch (cause) {
    notify(errorMessage(cause), "error");
  } finally {
    pending.value = "";
  }
}
async function stop(item: Subscription) {
  pending.value = item.id;
  try {
    const updated = await stopSubscription(item.id);
    list.value = list.value.map((entry) =>
      entry.id === updated.id ? updated : entry,
    );
    notify("已停止扫描");
    await load();
  } catch (cause) {
    notify(errorMessage(cause), "error");
  } finally {
    pending.value = "";
  }
}
async function cancelQueue(item: Subscription) {
  pending.value = item.id;
  try {
    const updated = await stopSubscription(item.id);
    list.value = list.value.map((entry) =>
      entry.id === updated.id ? updated : entry,
    );
    notify("已取消排队");
    await load();
  } catch (cause) {
    notify(errorMessage(cause), "error");
  } finally {
    pending.value = "";
  }
}
async function remove(item: Subscription) {
  if (
    !window.confirm("取消订阅「" + item.name + "」？已经收录的资源不受影响。")
  )
    return;
  const wasActive = item.running || item.queuePosition !== null;
  pending.value = item.id;
  try {
    await deleteSubscription(item.id);
    if (editingId.value === item.id) cancelEdit();
    list.value = list.value.filter((entry) => entry.id !== item.id);
    notify("已取消订阅");
    if (wasActive) await load();
  } catch (cause) {
    notify(errorMessage(cause), "error");
  } finally {
    pending.value = "";
  }
}

function focusEditControl(selector: string, select = false) {
  void nextTick(() => {
    const el = subList.value?.querySelector<HTMLElement>(selector);
    if (!el) return;
    el.focus();
    if (select && el instanceof HTMLInputElement) el.select();
  });
}
function startEdit(item: Subscription) {
  if (savingName.value || pending.value === item.id) return;
  editingId.value = item.id;
  draftName.value = item.name;
  editError.value = "";
  focusEditControl(`[data-edit-name-input="${CSS.escape(item.id)}"]`, true);
}
function cancelEdit(restoreFocus = false) {
  if (savingName.value) return;
  const prev = editingId.value;
  editingId.value = "";
  draftName.value = "";
  editError.value = "";
  if (restoreFocus && prev)
    focusEditControl(`[data-edit-name="${CSS.escape(prev)}"]`);
}
async function saveName(item: Subscription) {
  if (savingName.value) return;
  const next = draftName.value.trim();
  if (!next) return;
  if (next === item.name) {
    cancelEdit(true);
    return;
  }
  savingName.value = true;
  editError.value = "";
  try {
    const updated = await updateSubscription(item.id, { name: next });
    list.value = list.value.map((entry) =>
      entry.id === updated.id ? updated : entry,
    );
    editingId.value = "";
    draftName.value = "";
    notify("已更名为「" + updated.name + "」");
    focusEditControl(`[data-edit-name="${CSS.escape(item.id)}"]`);
  } catch (cause) {
    editError.value = errorMessage(cause);
    focusEditControl(`[data-edit-name-input="${CSS.escape(item.id)}"]`);
  } finally {
    savingName.value = false;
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

// 三个数字都要是范围内的整数，否则「保存」不可点（不用浏览器自带的范围提示）
const within = (value: unknown, max: number) =>
  Number.isInteger(value) && (value as number) >= 1 && (value as number) <= max;
const settingsValid = computed(
  () =>
    within(form.value.fullScanEvery, 100) &&
    within(form.value.recheckHours, 8760) &&
    within(form.value.checkIntervalHours, 720),
);
async function saveSettings() {
  if (!settingsValid.value) return;
  savingSettings.value = true;
  try {
    const result = await updateMaintenance(form.value);
    settings.value = result.settings;
    form.value = { ...result.settings };
    status.value = result.status;
    notify("设置已保存");
  } catch (cause) {
    notify(errorMessage(cause), "error");
  } finally {
    savingSettings.value = false;
  }
}
async function checkNow() {
  try {
    const { started } = await startAvailabilityCheck();
    notify(started ? "已开始失效检查" : "失效检查已经在进行");
    await load();
  } catch (cause) {
    notify(errorMessage(cause), "error");
  }
}
const days = (hours: number) =>
  hours % 24 === 0 ? "（" + hours / 24 + " 天）" : "";
const statusText = computed(() => {
  const value = status.value;
  if (!value) return "";
  const counts = (prefix: string) =>
    prefix +
    "查了 " +
    value.checked +
    " 条，" +
    value.changed +
    " 条状态变化" +
    (value.unknown ? "，" + value.unknown + " 个视频查不清" : "");
  if (value.pausedUntil && Date.parse(value.pausedUntil) > Date.now())
    return counts(
      "连续查不清（可能被 B 站限流），暂停到 " +
        new Date(value.pausedUntil).toLocaleTimeString("zh-CN", {
          hour: "2-digit",
          minute: "2-digit",
        }) +
        " 再继续；已",
    );
  if (value.runningSince) return counts("正在检查，已");
  if (value.lastFinishedAt)
    return counts("上次检查 " + ago(value.lastFinishedAt) + "完成，");
  return "还没有检查过";
});

function resultText(item: Subscription) {
  const result = item.lastResult;
  if (!result) return "";
  const unit = item.kind === "video" ? " 个分 P" : "";
  return [
    ...acquiredCounts(result.created, result.reviewing, unit),
    "已在库 " + result.known + unit,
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

const enabledCount = computed(
  () => list.value.filter((item) => item.enabled).length,
);

type SubscriptionEntry =
  | { kind: "single"; key: string; item: Subscription }
  | {
      kind: "group";
      key: string;
      name: string;
      items: Subscription[];
      dot: "scanning" | "error" | "on" | "off";
      enabledCount: number;
      scanning: number;
      queued: number;
      errors: number;
      allOff: boolean;
      kindSummary: string;
      latestRunAt: string | null;
    };

function kindBreakdown(items: Subscription[]) {
  const counts = new Map<SubscriptionKind, number>();
  for (const item of items) {
    counts.set(item.kind, (counts.get(item.kind) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([kind, count]) => {
      const label = kindNames[kind];
      return counts.size === 1
        ? count + " 个" + (/^[A-Za-z]/.test(label) ? " " + label : label)
        : label + " " + count;
    })
    .join("、");
}

function latestGroupRun(items: Subscription[]) {
  let best: string | null = null;
  let bestTime = -Infinity;
  for (const item of items) {
    if (!item.lastRunAt) continue;
    const ms = Date.parse(item.lastRunAt);
    if (Number.isFinite(ms) && ms > bestTime) {
      bestTime = ms;
      best = item.lastRunAt;
    }
  }
  return best;
}

const expandedGroups = ref<Set<string>>(new Set());

function toggleGroup(key: string) {
  const next = new Set(expandedGroups.value);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  expandedGroups.value = next;
  if (editingId.value && !savingName.value && !next.has(key)) {
    const entry = entries.value.find(
      (item) => item.kind === "group" && item.key === key,
    );
    if (
      entry?.kind === "group" &&
      entry.items.some((item) => item.id === editingId.value)
    )
      cancelEdit();
  }
}

const entries = computed<SubscriptionEntry[]>(() => {
  const buckets = new Map<number, Subscription[]>();
  const order: number[] = [];
  const unknown: Subscription[] = [];
  for (const item of list.value) {
    const mid = item.ownerMid ?? null;
    if (mid === null) {
      unknown.push(item);
      continue;
    }
    let group = buckets.get(mid);
    if (!group) {
      group = [];
      buckets.set(mid, group);
      order.push(mid);
    }
    group.push(item);
  }
  const buildGroup = (
    key: string,
    groupName: string,
    items: Subscription[],
  ): SubscriptionEntry => {
    const scanning = items.filter((i) => i.running).length;
    const queued = items.filter(
      (i) => !i.running && i.queuePosition !== null,
    ).length;
    const errors = items.filter(
      (i) => i.enabled && i.lastError && !i.running,
    ).length;
    const enabledItems = items.filter((i) => i.enabled);
    const allOff = enabledItems.length === 0;
    const dot = scanning
      ? "scanning"
      : errors
        ? "error"
        : allOff
          ? "off"
          : "on";
    return {
      kind: "group",
      key,
      name: groupName,
      items,
      dot,
      enabledCount: enabledItems.length,
      scanning,
      queued,
      errors,
      allOff,
      kindSummary: kindBreakdown(enabledItems),
      latestRunAt: latestGroupRun(items),
    };
  };
  const out: SubscriptionEntry[] = [];
  for (const mid of order) {
    const items = buckets.get(mid)!;
    if (items.length === 1) {
      out.push({ kind: "single", key: items[0]!.id, item: items[0]! });
    } else {
      const groupName =
        items.find((i) => i.ownerName)?.ownerName || "UP 主 " + mid;
      out.push(buildGroup("uploader:" + mid, groupName, items));
    }
  }
  if (unknown.length === 1) {
    out.push({ kind: "single", key: unknown[0]!.id, item: unknown[0]! });
  } else if (unknown.length > 1) {
    out.push(buildGroup("other", "其他", unknown));
  }
  return out;
});
/** 来源的简短显示：去掉协议，过长的省略交给样式 */
function sourceLabel(item: Subscription) {
  if (item.kind === "favorite" && /^\d+$/.test(item.target))
    return "ml" + item.target;
  return item.target.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "");
}
/** 未归组的合集、列表、收藏夹、视频且已知 UP 主名时，用 UP 主名替代长地址 */
function ownerLabel(item: Subscription, grouped: boolean) {
  if (grouped || item.kind === "uploader") return "";
  return item.ownerName?.trim() ?? "";
}
/** 约几天，用于小时数旁边的提示 */
const equiv = (hours: number) =>
  hours >= 24 && Number.isFinite(hours)
    ? "约 " + +(hours / 24).toFixed(1) + " 天"
    : "";
const recheckWarn = computed(() => form.value.recheckHours <= coverage.value);
function resetSettings() {
  if (settings.value) form.value = { ...settings.value };
}
const statusTone = computed(() => {
  const value = status.value;
  if (value?.pausedUntil && Date.parse(value.pausedUntil) > Date.now())
    return "warn";
  if (value?.runningSince) return "busy";
  return value?.lastFinishedAt ? "ok" : "idle";
});
</script>

<template>
  <section class="subs-page" data-subscriptions-page>
    <div class="card">
      <header class="card-head">
        <h2 class="card-title">订阅来源</h2>
        <span
          v-if="loading && !loaded"
          class="sk sk-soft"
          style="inline-size: 92px; block-size: 13px"
          aria-hidden="true"
        ></span>
        <span v-else class="card-count"
          >共 {{ list.length }} 个 · {{ enabledCount }} 个启用</span
        >
      </header>

      <form class="add-wrap" @submit.prevent="add">
        <div class="add-tray">
          <input
            v-model="link"
            class="soft-input"
            name="link"
            aria-label="订阅链接"
            placeholder="粘贴 UP 主空间、合集、列表、收藏夹或分 P 视频链接，或输入 UID"
          />
          <input
            v-model="name"
            class="soft-input"
            name="name"
            aria-label="自定义名称（可选）"
            placeholder="自定义名称（可选）"
          />
          <button
            type="submit"
            class="btn-primary"
            :disabled="adding || !link.trim()"
          >
            <AtlasIcon name="plus" />{{ adding ? "添加中…" : "订阅" }}
          </button>
        </div>
        <p class="add-hint">
          定期扫描来源中的新视频与追加分
          P，收录后进入审核页处理；已在曲库或已排除的不会重复收录。
        </p>
      </form>

      <div v-if="error && loaded" class="load-error" role="alert">
        <AtlasIcon name="alert" />
        <span>刷新失败，当前显示上次载入的内容：{{ error }}</span>
        <button type="button" class="text-button" @click="load">重试</button>
      </div>
      <ul
        v-if="loading && !loaded"
        class="sub-list sub-skeleton"
        data-skeleton
        aria-busy="true"
        aria-label="订阅列表正在载入"
      >
        <li
          v-for="[w1, w2, w3] in [
            ['140px', '52%', '68%'],
            ['116px', '46%', '58%'],
            ['162px', '40%', '62%'],
          ]"
          :key="w1"
          class="sk-sub-row"
        >
          <div class="sk-sub-main">
            <div class="sk-sub-top">
              <span
                class="sk"
                :style="{ inlineSize: w1, blockSize: '15px' }"
              ></span>
              <span class="sk sk-tag" style="inline-size: 46px"></span>
            </div>
            <span
              class="sk sk-soft"
              :style="{ inlineSize: w2, blockSize: '12px' }"
            ></span>
            <span
              class="sk sk-soft"
              :style="{ inlineSize: w3, blockSize: '12px' }"
            ></span>
          </div>
          <div class="sk-sub-ops">
            <span class="sk sk-btn" style="inline-size: 62px"></span>
            <span class="sk sk-btn" style="inline-size: 48px"></span>
            <span class="sk sk-btn" style="inline-size: 30px"></span>
          </div>
        </li>
      </ul>
      <div v-else-if="error && !loaded" class="empty-state" role="alert">
        <span class="empty-icon is-error"><AtlasIcon name="alert" /></span>
        <strong>订阅列表载入失败</strong>
        <p>{{ error }}</p>
        <button type="button" class="btn-soft" @click="load">
          <AtlasIcon name="refresh" />重试
        </button>
      </div>
      <div v-else-if="!list.length" class="empty-state">
        <span class="empty-icon"><AtlasIcon name="rss" /></span>
        <strong>还没有订阅</strong>
        <p>在上面粘贴链接，来源里的新投稿会定期收录到审核页。</p>
      </div>
      <ul v-else ref="subList" class="sub-list">
        <li
          v-for="entry in entries"
          :key="entry.key"
          class="sub-entry"
          :class="{
            'sub-group': entry.kind === 'group',
            'is-open': entry.kind === 'group' && expandedGroups.has(entry.key),
          }"
          :data-subscription-group="
            entry.kind === 'group' ? entry.key : undefined
          "
        >
          <div v-if="entry.kind === 'group'" class="sub-group-head">
            <div class="sub-group-top">
              <div class="sub-group-main" @click="toggleGroup(entry.key)">
                <span class="status-dot" :data-state="entry.dot"></span>
                <div class="sub-group-text">
                  <span class="sub-group-title-line">
                    <span class="sub-group-name" :title="entry.name">{{
                      entry.name
                    }}</span>
                    <span
                      class="sub-group-count"
                      :title="
                        '已启用 ' +
                        entry.enabledCount +
                        ' / 共 ' +
                        entry.items.length +
                        ' 个订阅'
                      "
                      >已启用 {{ entry.enabledCount }}/{{
                        entry.items.length
                      }}</span
                    >
                  </span>
                </div>
              </div>
              <button
                type="button"
                class="group-toggle"
                :aria-expanded="expandedGroups.has(entry.key)"
                :data-toggle-sub-group="entry.key"
                @click="toggleGroup(entry.key)"
              >
                {{ expandedGroups.has(entry.key) ? "收起" : "展开"
                }}<AtlasIcon name="chevron" />
              </button>
            </div>
            <div
              v-if="!expandedGroups.has(entry.key)"
              class="sub-group-foot"
              @click="toggleGroup(entry.key)"
            >
              <template v-if="entry.scanning"
                ><span class="scan-state is-scanning"
                  ><AtlasIcon name="refresh" class="scan-spin" />{{
                    entry.scanning > 1
                      ? "正在扫描 " + entry.scanning
                      : "正在扫描"
                  }}</span
                ></template
              >
              <template v-if="entry.queued"
                ><span v-if="entry.scanning" class="dot-sep">·</span
                ><span class="scan-state is-queued"
                  ><AtlasIcon name="clock" />排队中 {{ entry.queued }}</span
                ></template
              >
              <template v-if="entry.errors"
                ><span v-if="entry.scanning || entry.queued" class="dot-sep"
                  >·</span
                ><span class="group-err"
                  ><AtlasIcon name="alert" />{{ entry.errors }} 个出错</span
                ></template
              >
              <template
                v-else-if="!entry.scanning && !entry.queued && entry.allOff"
                ><span class="group-off">已全部停用</span></template
              >
              <template v-if="entry.kindSummary"
                ><span
                  v-if="
                    entry.scanning ||
                    entry.queued ||
                    entry.errors ||
                    entry.allOff
                  "
                  class="dot-sep"
                  >·</span
                ><span>{{ entry.kindSummary }}</span></template
              >
              <template v-if="entry.latestRunAt"
                ><span class="dot-sep">·</span
                ><span
                  >最近扫描 <strong>{{ ago(entry.latestRunAt) }}</strong></span
                ></template
              >
              <template v-else-if="!entry.scanning && !entry.queued"
                ><span class="dot-sep">·</span><span>尚未扫描</span></template
              >
            </div>
          </div>
          <ul
            v-if="entry.kind === 'single' || expandedGroups.has(entry.key)"
            :class="
              entry.kind === 'group' ? 'sub-group-items' : 'sub-single-wrap'
            "
          >
            <li
              v-for="item in entry.kind === 'group'
                ? entry.items
                : [entry.item]"
              :key="item.id"
              class="sub-item"
              :class="{
                'is-grouped': entry.kind === 'group',
                'is-disabled': !item.enabled,
                'is-editing': editingId === item.id,
              }"
              :data-subscription="item.id"
            >
              <div class="sub-top">
                <div class="sub-identity">
                  <span
                    class="status-dot"
                    :data-state="
                      !item.enabled
                        ? 'off'
                        : item.running
                          ? 'scanning'
                          : item.lastError
                            ? 'error'
                            : 'on'
                    "
                  ></span>
                  <form
                    v-if="editingId === item.id"
                    class="sub-name-edit"
                    :data-edit-name-form="item.id"
                    @submit.prevent="saveName(item)"
                  >
                    <input
                      v-model="draftName"
                      class="sub-name-input"
                      :class="{ 'is-error': !!editError }"
                      type="text"
                      name="subscriptionName"
                      maxlength="100"
                      aria-label="订阅名称"
                      :data-edit-name-input="item.id"
                      :disabled="savingName"
                      @input="editError = ''"
                      @keydown.escape.prevent="cancelEdit(true)"
                    />
                    <button
                      type="submit"
                      class="btn-inline-save"
                      :data-edit-name-save="item.id"
                      :disabled="savingName || !draftName.trim()"
                    >
                      {{ savingName ? "保存中…" : "保存" }}
                    </button>
                    <button
                      type="button"
                      class="btn-inline-cancel"
                      :data-edit-name-cancel="item.id"
                      :disabled="savingName"
                      @click="cancelEdit(true)"
                    >
                      取消
                    </button>
                  </form>
                  <button
                    v-else
                    type="button"
                    class="sub-name-btn"
                    :aria-label="'编辑订阅名称：' + item.name"
                    :data-edit-name="item.id"
                    :disabled="savingName || pending === item.id"
                    @click="startEdit(item)"
                  >
                    <span class="sub-name-text">{{ item.name }}</span
                    ><AtlasIcon name="edit" class="sub-name-pencil" />
                  </button>
                  <span class="kind-tag">{{ kindNames[item.kind] }}</span>
                  <a
                    v-if="sourceLink(item)"
                    class="sub-link"
                    :class="{
                      'is-owner': !!ownerLabel(item, entry.kind === 'group'),
                    }"
                    :href="sourceLink(item)"
                    target="_blank"
                    rel="noreferrer"
                    :title="sourceLabel(item)"
                    :aria-label="
                      ownerLabel(item, entry.kind === 'group')
                        ? '在 B 站打开' +
                          item.name +
                          '（' +
                          ownerLabel(item, entry.kind === 'group') +
                          '）'
                        : undefined
                    "
                    ><AtlasIcon
                      v-if="ownerLabel(item, entry.kind === 'group')"
                      name="user"
                      class="owner-ico" /><span>{{
                      ownerLabel(item, entry.kind === "group") ||
                      sourceLabel(item)
                    }}</span
                    ><AtlasIcon name="external"
                  /></a>
                  <span v-else class="sub-link" :title="sourceLabel(item)">{{
                    sourceLabel(item)
                  }}</span>
                  <p
                    v-if="editingId === item.id && editError"
                    class="sub-edit-error"
                    role="alert"
                    data-edit-name-error
                  >
                    <AtlasIcon name="alert" /><span>{{ editError }}</span>
                  </p>
                </div>
                <div class="sub-controls">
                  <button
                    type="button"
                    class="toggle"
                    role="switch"
                    :aria-checked="item.enabled"
                    :aria-label="item.enabled ? '停用订阅' : '启用订阅'"
                    :disabled="rowBusy(item.id)"
                    @click="change(item, { enabled: !item.enabled })"
                  ></button>
                  <span class="divider-v"></span>
                  <button
                    v-if="item.running"
                    type="button"
                    class="btn-soft is-stop"
                    :data-stop="item.id"
                    :disabled="rowBusy(item.id)"
                    @click="stop(item)"
                  >
                    <AtlasIcon name="stop" />停止扫描
                  </button>
                  <button
                    v-else-if="item.queuePosition !== null"
                    type="button"
                    class="btn-soft is-cancel-queue"
                    :data-cancel-queue="item.id"
                    :disabled="rowBusy(item.id)"
                    @click="cancelQueue(item)"
                  >
                    <AtlasIcon name="close" />取消排队
                  </button>
                  <button
                    v-else
                    type="button"
                    class="btn-soft"
                    :data-run="item.id"
                    :disabled="rowBusy(item.id)"
                    @click="run(item)"
                  >
                    <AtlasIcon name="refresh" />立即扫描
                  </button>
                  <button
                    type="button"
                    class="btn-icon-ghost"
                    :data-remove="item.id"
                    aria-label="取消订阅"
                    title="取消订阅"
                    :disabled="rowBusy(item.id)"
                    @click="remove(item)"
                  >
                    <AtlasIcon name="trash" />
                  </button>
                </div>
              </div>

              <div class="sub-foot">
                <div class="sub-foot-left">
                  <template v-if="item.running"
                    ><span class="scan-state is-scanning"
                      ><AtlasIcon
                        name="refresh"
                        class="scan-spin"
                      />正在扫描…</span
                    ></template
                  >
                  <template v-else-if="item.queuePosition !== null"
                    ><span class="scan-state is-queued"
                      ><AtlasIcon name="clock" />{{
                        item.queuedFull ? "排队中 · 完整扫描" : "排队中"
                      }}</span
                    ></template
                  >
                  <template v-else>
                    <template v-if="!item.enabled"
                      ><span>已暂停定时扫描</span
                      ><span class="dot-sep">·</span></template
                    >
                    <template v-if="item.lastRunAt">
                      <span
                        >上次扫描
                        <strong>{{ ago(item.lastRunAt) }}</strong></span
                      >
                      <template v-if="item.lastStopped">
                        <span class="dot-sep">·</span>
                        <span>已停止</span>
                      </template>
                      <template v-if="item.lastResult && item.enabled">
                        <span class="dot-sep">·</span>
                        <span>{{ resultText(item) }}</span>
                      </template>
                    </template>
                    <span v-else>尚未扫描</span>
                  </template>
                  <span
                    v-if="item.lastError && !item.running"
                    class="sub-error"
                    >{{ item.lastError }}</span
                  >
                </div>
                <div class="sub-foot-right">
                  <select
                    class="soft-select"
                    aria-label="扫描间隔"
                    :value="item.intervalHours"
                    :disabled="rowBusy(item.id)"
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
                      v-if="
                        !intervals.some((o) => o.value === item.intervalHours)
                      "
                      :value="item.intervalHours"
                    >
                      每 {{ item.intervalHours }} 小时
                    </option>
                  </select>
                </div>
              </div>
            </li>
          </ul>
        </li>
      </ul>
    </div>

    <section
      v-if="loading && !loaded && !settings"
      class="card"
      data-skeleton
      aria-busy="true"
      aria-label="扫描策略正在载入"
    >
      <header class="card-head">
        <h2 class="card-title">扫描策略与失效检查</h2>
      </header>
      <div class="sk-policy">
        <div
          v-for="[w1, w2, bw] in [
            ['128px', '65%', '76px'],
            ['144px', '58%', '76px'],
            ['118px', '52%', '88px'],
          ]"
          :key="w1"
          class="sk-policy-row"
        >
          <div class="sk-policy-left">
            <span
              class="sk"
              :style="{ inlineSize: w1, blockSize: '14px' }"
            ></span>
            <span
              class="sk sk-soft"
              :style="{ inlineSize: w2, blockSize: '12px' }"
            ></span>
          </div>
          <span class="sk sk-btn" :style="{ inlineSize: bw }"></span>
        </div>
      </div>
    </section>

    <form
      v-if="settings"
      class="card"
      data-maintenance
      @submit.prevent="saveSettings"
    >
      <header class="card-head">
        <div>
          <h2 class="card-title">扫描策略与失效检查</h2>
          <p class="card-subtitle">
            订阅列表里出现的视频自动视为有效；其余资源超过复查间隔后由失效检查按风控节奏复核
          </p>
        </div>
        <button
          type="button"
          class="btn-soft"
          data-check-now
          :disabled="checking"
          @click="checkNow"
        >
          <AtlasIcon name="check-circle" />{{
            checking ? "检查中…" : "立即检查"
          }}
        </button>
      </header>

      <div class="setting-row">
        <div class="setting-info">
          <span class="setting-label">完整扫描频率</span>
          <span class="setting-desc"
            >常规扫描只读最新几页，每满这么多次完整读取一遍来源列表，覆盖早期投稿</span
          >
        </div>
        <div class="setting-control">
          <label class="unit-input"
            ><input
              v-model.number="form.fullScanEvery"
              type="number"
              name="fullScanEvery"
              aria-label="完整扫描频率（次）"
            /><span class="unit-suffix">次</span></label
          >
        </div>
      </div>

      <div class="setting-row">
        <div class="setting-info">
          <span class="setting-label">失效复查间隔</span>
          <span class="setting-desc"
            >资源超过这么久没被确认就算到期，建议大于当前最长的完整扫描周期（{{
              coverage
            }}
            小时）</span
          >
          <span v-if="recheckWarn" class="setting-warn"
            ><AtlasIcon name="alert" />当前设置不长于
            {{ coverage }} 小时，订阅覆盖的资源也会被单独复查</span
          >
        </div>
        <div class="setting-control">
          <span class="unit-equiv">{{ equiv(form.recheckHours) }}</span>
          <label class="unit-input" :class="{ 'is-warn': recheckWarn }"
            ><input
              v-model.number="form.recheckHours"
              type="number"
              name="recheckHours"
              aria-label="失效复查间隔（小时）"
            /><span class="unit-suffix">小时</span></label
          >
        </div>
      </div>

      <div class="setting-row">
        <div class="setting-info">
          <span class="setting-label">失效检查周期</span>
          <span class="setting-desc"
            >定时发起一轮检查并查完所有到期资源，遇到 B 站限流会自动暂停 10
            分钟后继续</span
          >
        </div>
        <div class="setting-control">
          <span class="unit-equiv">{{ equiv(form.checkIntervalHours) }}</span>
          <label class="unit-input"
            ><input
              v-model.number="form.checkIntervalHours"
              type="number"
              name="checkIntervalHours"
              aria-label="失效检查周期（小时）"
            /><span class="unit-suffix">小时</span></label
          >
        </div>
      </div>

      <footer class="card-foot">
        <span class="foot-status" data-check-status
          ><span class="status-dot" :data-state="statusTone"></span
          >{{ statusText }}</span
        >
        <div class="foot-actions">
          <button
            v-if="settingsDirty"
            type="button"
            class="btn-reset"
            @click="resetSettings"
          >
            还原
          </button>
          <button
            type="submit"
            class="btn-save"
            :disabled="!settingsDirty || savingSettings || !settingsValid"
          >
            保存设置
          </button>
        </div>
      </footer>
    </form>
  </section>
</template>

<style scoped>
/* 灰白分层：画布灰、白色卡片、浅灰托盘；主题色只用于主按钮、开关与少量文字 */
@layer components {
  .subs-page {
    display: grid;
    gap: 20px;
    max-inline-size: 920px;
    margin-inline: auto;
    padding: 24px var(--gutter, 16px) 36px;
  }
  .card {
    border: 1px solid var(--line);
    border-radius: var(--radius);
    background: var(--surface);
    box-shadow: 0 1px 3px rgb(20 23 31 / 0.03);
    overflow: hidden;
  }
  .card-head {
    display: flex;
    align-items: center;
    gap: 8px 16px;
    padding: 16px 22px;
    border-block-end: 1px solid var(--line);
  }
  .card-head > div {
    flex: 1;
    min-inline-size: 0;
  }
  .card-title {
    margin: 0;
    color: var(--ink);
    font-size: var(--text-body);
    font-weight: 600;
  }
  .card-count {
    color: var(--muted);
    font-size: var(--text-small);
  }
  .card-subtitle {
    margin: 2px 0 0;
    color: var(--muted);
    font-size: var(--text-small);
  }
  .empty {
    margin: 0;
    padding: 40px 0;
    text-align: center;
    color: var(--muted);
  }
  .empty-state {
    display: grid;
    justify-items: center;
    gap: 6px;
    padding: 36px 24px 40px;
    text-align: center;
  }
  .empty-state strong {
    margin-block-start: 4px;
    font-size: var(--text-body);
    font-weight: 600;
  }
  .empty-state p {
    margin: 0;
    max-inline-size: 36em;
    color: var(--muted);
    font-size: var(--text-small);
    overflow-wrap: anywhere;
  }
  .empty-state .btn-soft {
    margin-block-start: 10px;
  }
  .empty-icon {
    display: grid;
    place-items: center;
    inline-size: 40px;
    block-size: 40px;
    border-radius: 50%;
    color: var(--muted);
    background: var(--subtle);
  }
  .empty-icon.is-error {
    color: var(--danger);
  }
  .subs-page .empty-icon :deep(svg) {
    inline-size: 20px;
    block-size: 20px;
  }
  .load-error {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: 12px 22px 0;
    padding: 8px 12px;
    border-radius: 8px;
    color: var(--secondary);
    background: var(--subtle);
    font-size: var(--text-small);
  }
  .load-error > svg {
    flex: none;
    color: var(--danger);
  }
  .load-error span {
    flex: 1;
    min-inline-size: 0;
  }
  .subs-page button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
  }
  .subs-page button :deep(svg) {
    inline-size: 14px;
    block-size: 14px;
    flex: none;
  }

  /* 添加订阅：白卡里一条浅灰内凹托盘 */
  .add-wrap {
    display: grid;
    gap: 10px;
    padding: 16px 22px 18px;
    border-block-end: 1px solid var(--line);
  }
  .add-tray {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 11.5rem auto;
    gap: 6px;
    padding: 5px;
    border: 1px solid var(--line);
    border-radius: 11px;
    background: var(--subtle);
  }
  .soft-input {
    min-block-size: 36px;
    padding: 0 12px;
    border: 1px solid transparent;
    border-radius: 7px;
    background: var(--surface);
    box-shadow: 0 1px 2px rgb(20 23 31 / 0.03);
  }
  .soft-input:focus {
    border-color: var(--field-line, var(--line));
  }
  .btn-primary {
    min-block-size: 36px;
    padding: 0 16px;
    border: 0;
    border-radius: 7px;
    background: var(--accent);
    color: var(--on-accent);
    font-weight: 600;
    white-space: nowrap;
  }
  .btn-primary:hover:not(:disabled) {
    background: var(--accent-hover);
  }
  .add-hint {
    margin: 0;
    padding-inline-start: 2px;
    color: var(--muted);
    font-size: var(--text-small);
  }

  /* 订阅条目：单条与收起组统一为白底双行（主行 + 浅灰副行），不套灰框 */
  .sub-list,
  .sub-single-wrap {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .sub-entry + .sub-entry {
    border-block-start: 1px solid var(--line);
  }
  .sub-group-head {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 6px;
    padding: 14px 22px;
    background: var(--surface);
    transition: background-color 120ms var(--ease-out);
  }
  .sub-group-head:hover {
    background: color-mix(in srgb, var(--subtle) 65%, var(--surface));
  }
  .sub-group.is-open .sub-group-head {
    padding-block-end: 8px;
  }
  .sub-group.is-open .sub-group-head .status-dot {
    border: 1.5px solid var(--field-line);
    background: var(--surface);
    box-shadow: none;
    animation: none;
  }
  .sub-group-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 14px;
    min-inline-size: 0;
  }
  .sub-group-foot {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 10px;
    min-block-size: 26px;
    padding-inline-start: 16px;
    color: var(--muted);
    font-size: var(--text-small);
    cursor: pointer;
  }
  .sub-group-foot strong {
    color: var(--secondary);
    font-weight: 500;
  }
  .sub-group-main {
    display: flex;
    flex: 1 1 auto;
    align-items: center;
    gap: 9px;
    min-inline-size: 0;
    cursor: pointer;
  }
  .sub-group-text {
    display: flex;
    flex: 1 1 auto;
    align-items: baseline;
    gap: 0;
    min-inline-size: 0;
  }
  .sub-group-title-line {
    display: flex;
    flex: 0 1 auto;
    align-items: baseline;
    min-inline-size: 0;
    max-inline-size: 100%;
  }
  .sub-group-name {
    flex: 0 1 auto;
    min-inline-size: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--ink);
    font-size: var(--text-body);
    font-weight: 600;
    line-height: 1.35;
  }
  .sub-group-count {
    flex: none;
    margin-inline-start: 8px;
    color: var(--muted);
    font-size: var(--text-small);
    white-space: nowrap;
  }

  .group-err {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    color: var(--danger);
    font-weight: 500;
  }
  .subs-page .group-err :deep(svg) {
    inline-size: 13.5px;
    block-size: 13.5px;
    flex: none;
  }
  .group-off {
    color: var(--muted);
  }
  .group-toggle {
    display: inline-flex;
    flex: none;
    align-items: center;
    gap: 4px;
    min-block-size: 30px;
    padding: 0 10px;
    border: 1px solid var(--line);
    border-radius: 7px;
    background: var(--surface);
    color: var(--secondary);
    font-size: var(--text-small);
    white-space: nowrap;
  }
  .group-toggle:hover {
    background: var(--hover);
    color: var(--ink);
  }
  .subs-page .group-toggle :deep(svg) {
    inline-size: 14px;
    block-size: 14px;
    transition: transform 150ms var(--ease-out);
  }
  .group-toggle[aria-expanded="true"] :deep(svg) {
    transform: rotate(180deg);
  }
  .sub-group-items {
    position: relative;
    list-style: none;
    margin: 0;
    padding: 0 22px 0 42px;
  }
  .sub-group-items::before {
    content: "";
    position: absolute;
    inset-block: 0 14px;
    inset-inline-start: 25px;
    inline-size: 2px;
    border-radius: 999px;
    background: var(--line);
    pointer-events: none;
  }
  .sub-item {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 6px;
    padding: 14px 22px;
  }
  .sub-item.is-grouped {
    gap: 5px;
    padding: 11px 0;
    border-block-start: 1px solid var(--line);
  }
  .sub-group-items > .sub-item.is-grouped:first-child {
    border-block-start: 0;
    padding-block-start: 4px;
  }
  .sub-item.is-disabled:not(.is-editing) .sub-identity,
  .sub-item.is-disabled .sub-foot-left {
    opacity: 0.52;
  }
  .sub-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
  }
  .sub-item.is-editing .sub-top {
    align-items: flex-start;
  }
  .sub-identity {
    display: flex;
    flex: 1 1 auto;
    align-items: center;
    gap: 9px;
    min-inline-size: 0;
  }
  .sub-item.is-editing .sub-identity {
    flex-wrap: wrap;
    row-gap: 6px;
  }
  .status-dot {
    flex: none;
    inline-size: 7px;
    block-size: 7px;
    border-radius: 50%;
    background: var(--line);
  }
  .status-dot[data-state="on"],
  .status-dot[data-state="ok"] {
    background: var(--success);
  }
  .status-dot[data-state="error"] {
    background: var(--danger);
  }
  .status-dot[data-state="warn"],
  .status-dot[data-state="busy"] {
    background: var(--warning);
  }
  .status-dot[data-state="scanning"] {
    background: var(--accent);
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 20%, transparent);
    animation: dot-pulse 1.8s ease-in-out infinite;
  }
  @keyframes dot-pulse {
    0%,
    100% {
      box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent) 22%, transparent);
    }
    50% {
      box-shadow: 0 0 0 5px color-mix(in srgb, var(--accent) 8%, transparent);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .status-dot[data-state="scanning"],
    .scan-spin {
      animation: none;
    }
  }
  .sub-name-btn {
    flex: 0 1 auto;
    min-inline-size: 0;
    min-block-size: 28px;
    max-inline-size: 100%;
    margin-inline: -6px -4px;
    padding: 2px 6px;
    border: 1px solid transparent;
    border-radius: 6px;
    background: transparent;
    color: var(--ink);
    font-size: var(--text-body);
    font-weight: 600;
    line-height: 1.35;
  }
  .sub-name-btn:hover:not(:disabled) {
    background: var(--hover);
    color: var(--ink);
  }
  .sub-name-text {
    min-inline-size: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .subs-page .sub-name-btn :deep(.sub-name-pencil) {
    inline-size: 13px;
    block-size: 13px;
    color: var(--muted);
    opacity: 0.55;
    transition:
      opacity 120ms var(--ease-out),
      color 120ms var(--ease-out);
  }
  .sub-name-btn:hover:not(:disabled) :deep(.sub-name-pencil),
  .sub-name-btn:focus-visible :deep(.sub-name-pencil) {
    color: var(--accent);
    opacity: 1;
  }
  .sub-name-edit {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-inline-size: 0;
    max-inline-size: 100%;
  }
  .sub-name-input {
    inline-size: clamp(148px, 24ch, 240px);
    min-block-size: 30px;
    block-size: 30px;
    padding: 0 9px;
    border: 1px solid var(--accent);
    border-radius: 7px;
    background: var(--surface);
    color: var(--ink);
    font-size: var(--text-body);
    font-weight: 600;
    box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent) 14%, transparent);
  }
  .sub-name-input.is-error {
    border-color: var(--danger);
    box-shadow: 0 0 0 2px color-mix(in srgb, var(--danger) 14%, transparent);
  }
  .sub-name-input:disabled {
    opacity: 0.6;
    background: var(--subtle);
  }
  .btn-inline-save,
  .btn-inline-cancel {
    min-block-size: 30px;
    padding: 0 11px;
    border-radius: 7px;
    font-size: var(--text-small);
    white-space: nowrap;
  }
  .btn-inline-save {
    border: 0;
    background: var(--accent);
    color: var(--on-accent);
    font-weight: 600;
  }
  .btn-inline-save:hover:not(:disabled) {
    background: var(--accent-hover);
    color: var(--on-accent);
  }
  .btn-inline-save:disabled {
    opacity: 1;
    background: var(--hover);
    color: var(--muted);
  }
  .btn-inline-cancel {
    border: 1px solid var(--line);
    background: var(--surface);
    color: var(--secondary);
  }
  .sub-edit-error {
    display: flex;
    flex: 1 0 100%;
    align-items: center;
    gap: 6px;
    margin: 0;
    padding-inline-start: 16px;
    color: var(--danger);
    font-size: var(--text-small);
  }
  .sub-edit-error :deep(svg) {
    inline-size: 14px;
    block-size: 14px;
    flex: none;
  }
  .kind-tag {
    flex: none;
    padding: 2px 7px;
    border-radius: 6px;
    background: var(--hover);
    color: var(--secondary);
    font-size: 0.75rem;
    line-height: 1.3;
  }
  .sub-link {
    display: inline-flex;
    flex: 0 999999 auto;
    align-items: center;
    gap: 3px;
    min-inline-size: 0;
    color: var(--muted);
    font-size: var(--text-small);
    text-decoration: none;
  }
  a.sub-link {
    min-inline-size: 15px;
  }
  span.sub-link {
    display: block;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .sub-link > span {
    min-inline-size: 0;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .sub-link :deep(svg) {
    inline-size: 12px;
    block-size: 12px;
    flex: none;
  }
  a.sub-link:hover {
    color: var(--accent);
  }
  .sub-link.is-owner {
    display: inline-flex;
    flex: 0 3 auto;
    gap: 4px;
    min-inline-size: min(104px, 32%);
    color: var(--secondary);
    font-weight: 500;
  }
  .subs-page .sub-link.is-owner :deep(.owner-ico) {
    inline-size: 12.5px;
    block-size: 12.5px;
    color: var(--muted);
  }
  .subs-page .sub-link.is-owner :deep(svg:last-child) {
    color: var(--muted);
  }
  a.sub-link.is-owner:hover,
  a.sub-link.is-owner:hover :deep(svg) {
    color: var(--accent);
  }
  .sub-controls {
    display: flex;
    flex: none;
    align-items: center;
    gap: 8px;
  }
  .toggle {
    position: relative;
    flex: none;
    inline-size: 34px;
    block-size: 20px;
    min-block-size: 0;
    padding: 0;
    border: 0;
    border-radius: 999px;
    background: var(--field-line, var(--line));
  }
  .toggle[aria-checked="true"] {
    background: var(--accent);
  }
  .toggle::after {
    content: "";
    position: absolute;
    inset-block-start: 2px;
    inset-inline-start: 2px;
    inline-size: 16px;
    block-size: 16px;
    border-radius: 50%;
    background: #fff;
    box-shadow: 0 1px 2px rgb(20 23 31 / 0.18);
    transition: inset-inline-start 150ms var(--ease-out, ease);
  }
  .toggle[aria-checked="true"]::after {
    inset-inline-start: 16px;
  }
  .divider-v {
    inline-size: 1px;
    block-size: 16px;
    margin-inline: 2px;
    background: var(--line);
  }
  .btn-soft {
    min-block-size: 30px;
    padding: 0 11px;
    border: 1px solid var(--line);
    border-radius: 7px;
    background: var(--surface);
    color: var(--secondary);
    font-size: var(--text-small);
    white-space: nowrap;
  }
  .btn-soft:hover:not(:disabled) {
    background: var(--hover);
    color: var(--ink);
  }
  .btn-soft.is-stop {
    border-color: var(--field-line);
    color: var(--ink);
    font-weight: 500;
  }
  .subs-page .btn-soft.is-stop :deep(svg) {
    inline-size: 11px;
    block-size: 11px;
    fill: currentColor;
    color: var(--accent);
  }
  .btn-soft.is-stop:hover:not(:disabled) {
    border-color: color-mix(in srgb, var(--danger) 35%, var(--line));
    background: var(--danger-soft);
    color: var(--danger);
  }
  .subs-page .btn-soft.is-stop:hover:not(:disabled) :deep(svg) {
    color: var(--danger);
  }
  .btn-soft.is-cancel-queue {
    border-color: transparent;
    background: transparent;
    color: var(--muted);
  }
  .btn-soft.is-cancel-queue:hover:not(:disabled) {
    background: var(--hover);
    color: var(--ink);
  }
  .btn-icon-ghost {
    inline-size: 30px;
    min-block-size: 30px;
    padding: 0;
    border: 0;
    border-radius: 7px;
    background: transparent;
    color: var(--muted);
  }
  .btn-icon-ghost:hover:not(:disabled) {
    background: var(--hover);
    color: var(--danger);
  }
  .sub-foot {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    min-block-size: 26px;
    padding: 0 0 0 16px;
    font-size: var(--text-small);
  }
  .sub-foot-left {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 10px;
    min-inline-size: 0;
    color: var(--muted);
  }
  .sub-foot-left strong {
    color: var(--secondary);
    font-weight: 500;
  }
  .dot-sep {
    color: var(--line);
  }
  .scan-state {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .subs-page .scan-state :deep(svg) {
    inline-size: 13.5px;
    block-size: 13.5px;
    flex: none;
  }
  .scan-state.is-scanning {
    color: var(--accent);
    font-weight: 500;
  }
  .scan-state.is-queued {
    color: var(--secondary);
  }
  .subs-page .scan-state.is-queued :deep(svg) {
    color: var(--muted);
  }
  .scan-spin {
    animation: scan-spin 1.2s linear infinite;
  }
  @keyframes scan-spin {
    to {
      transform: rotate(360deg);
    }
  }
  .sub-error {
    min-inline-size: 0;
    color: var(--danger);
    overflow-wrap: anywhere;
  }
  .sub-foot-right {
    display: flex;
    flex: none;
    align-items: center;
    gap: 8px;
  }
  .soft-select {
    min-block-size: 26px;
    border: 1px solid var(--line);
    border-radius: 6px;
    background: var(--surface);
    font-size: 0.75rem;
    inline-size: auto;
    padding: 0 22px 0 9px;
    color: var(--ink);
  }

  /* 设置行：左侧标题与说明，右侧对齐的带单位数字框 */
  .setting-row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    gap: 24px;
    padding: 15px 22px;
  }
  .setting-row + .setting-row {
    border-block-start: 1px solid var(--line);
  }
  .setting-info {
    display: grid;
    gap: 2px;
    min-inline-size: 0;
  }
  .setting-label {
    color: var(--ink);
    font-weight: 600;
  }
  .setting-desc {
    color: var(--muted);
    font-size: var(--text-small);
  }
  .setting-warn {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    margin-block-start: 5px;
    color: var(--warning);
    font-size: var(--text-small);
  }
  .setting-warn :deep(svg) {
    inline-size: 14px;
    block-size: 14px;
    flex: none;
  }
  .setting-control {
    display: flex;
    flex: none;
    align-items: center;
    gap: 10px;
  }
  .unit-equiv {
    color: var(--muted);
    font-size: var(--text-small);
    white-space: nowrap;
  }
  .unit-input {
    display: inline-flex;
    align-items: stretch;
    inline-size: 120px;
    block-size: 34px;
    border: 1px solid var(--field-line, var(--line));
    border-radius: 8px;
    background: var(--subtle);
    overflow: hidden;
  }
  .unit-input:focus-within {
    background: var(--surface);
  }
  .unit-input.is-warn {
    border-color: var(--warning);
    background: var(--surface);
  }
  .unit-input input {
    inline-size: 100%;
    min-inline-size: 0;
    min-block-size: 0;
    padding: 0 8px 0 12px;
    border: 0;
    outline: 0;
    background: transparent;
    color: var(--ink);
    font-weight: 600;
    text-align: end;
    appearance: textfield;
  }
  .unit-input input::-webkit-inner-spin-button,
  .unit-input input::-webkit-outer-spin-button {
    appearance: none;
    margin: 0;
  }
  .unit-suffix {
    display: inline-flex;
    align-items: center;
    min-inline-size: 38px;
    padding: 0 10px 0 4px;
    color: var(--muted);
    font-size: var(--text-small);
    white-space: nowrap;
    user-select: none;
  }
  .card-foot {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 12px 22px;
    border-block-start: 1px solid var(--line);
    background: var(--subtle);
  }
  .foot-status {
    display: flex;
    align-items: center;
    gap: 8px;
    color: var(--muted);
    font-size: var(--text-small);
  }
  .foot-actions {
    display: flex;
    flex: none;
    gap: 8px;
  }
  .btn-save,
  .btn-reset {
    min-block-size: 32px;
    padding: 0 14px;
    border-radius: 7px;
    font-size: var(--text-small);
  }
  .btn-save {
    border: 0;
    background: var(--accent);
    color: var(--on-accent);
    font-weight: 600;
  }
  .btn-save:disabled {
    background: var(--hover);
    color: var(--muted);
  }
  .btn-reset {
    border: 1px solid var(--line);
    background: var(--surface);
    color: var(--secondary);
  }

  .sk-sub-row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    gap: 10px 14px;
    padding: 14px 20px;
    border-block-end: 1px solid var(--line);
  }
  .sk-sub-row:last-child {
    border-block-end: 0;
  }
  .sk-sub-main {
    display: grid;
    gap: 6px;
    min-inline-size: 0;
  }
  .sk-sub-top,
  .sk-sub-ops {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .sk-policy {
    display: grid;
    gap: 14px;
    padding: 16px 20px;
  }
  .sk-policy-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }
  .sk-policy-left {
    display: grid;
    gap: 5px;
    flex: 1;
  }
  @media (max-width: 720px) {
    .sk-sub-row {
      grid-template-columns: minmax(0, 1fr);
      padding: 12px 14px;
    }
    .sk-sub-ops {
      justify-content: flex-end;
    }
    .sk-policy {
      padding: 14px;
    }
    .add-tray {
      grid-template-columns: minmax(0, 1fr);
    }
    .sub-group-head {
      padding: 13px 14px;
    }
    .sub-group-top {
      flex-wrap: wrap;
      row-gap: 8px;
    }
    .sub-foot,
    .sub-group-foot {
      padding-inline-start: 0;
    }
    .sub-group-main {
      flex: 1 1 0;
      align-items: flex-start;
    }
    .sub-group-main .status-dot {
      margin-block-start: 6px;
    }
    .sub-group-text {
      flex-wrap: wrap;
      row-gap: 3px;
    }
    .sub-group-title-line {
      flex-basis: 100%;
    }

    .sub-group-items {
      padding: 0 14px 0 28px;
    }
    .sub-group-items::before {
      inset-inline-start: 17px;
    }
    .sub-item {
      padding: 14px;
    }
    .sub-item.is-grouped {
      padding: 11px 0;
    }
    .sub-top,
    .sub-foot,
    .sub-foot-right {
      flex-wrap: wrap;
    }
    .sub-identity {
      flex: 1 1 100%;
      flex-wrap: wrap;
      row-gap: 4px;
      column-gap: 8px;
    }
    .sub-name-btn {
      max-inline-size: calc(100% - 78px);
    }
    .sub-link,
    .sub-link.is-owner {
      flex: 0 1 100%;
      min-inline-size: 0;
      padding-inline-start: 16px;
    }
    .sub-controls {
      margin-inline-start: auto;
    }
    .sub-name-edit {
      flex: 1 1 calc(100% - 20px);
    }
    .sub-name-input {
      flex: 1 1 120px;
      inline-size: auto;
    }
    .sub-edit-error {
      padding-inline-start: 0;
    }
    .setting-row {
      grid-template-columns: minmax(0, 1fr);
      gap: 10px;
    }
    .card-foot {
      flex-wrap: wrap;
    }
  }
}
</style>
