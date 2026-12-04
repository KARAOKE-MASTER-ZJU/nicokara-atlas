<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref } from "vue";
import AtlasIcon from "@/components/ui/AtlasIcon.vue";
import { useNotice } from "@/composables/notice.ts";
import { ago } from "@/domain/status/format.ts";
import { errorMessage } from "@/services/api/http.ts";
import {
  applyCatalog,
  createKey,
  discardCatalog,
  listJobs,
  listKeys,
  listSources,
  listWorkers,
  readPreview,
  revokeKey,
  runSource,
  updateSource,
} from "@/services/api/import-client.ts";
import type {
  ApiKey,
  CatalogPreview,
  ImportSource,
  Worker,
  WorkerJob,
} from "@/services/api/import-client.ts";
import { readSiteStatus } from "@/services/api/status-client.ts";
import type { TaskRun } from "@/services/api/status-client.ts";

const notify = useNotice();
// 企划的显示顺序
const order = ["lovelive", "bandori", "imas"];
const workers = ref<Worker[]>([]);
const keys = ref<ApiKey[]>([]);
const sources = ref<ImportSource[]>([]);
const jobs = ref<WorkerJob[]>([]);
const runs = ref<TaskRun[]>([]);
const loading = ref(true);
const error = ref("");
const pending = ref("");
const now = ref(Date.now());

async function load() {
  clearTimeout(timer);
  try {
    const [w, k, s, j, status] = await Promise.all([
      listWorkers(),
      listKeys(),
      listSources(),
      listJobs(),
      readSiteStatus(),
    ]);
    workers.value = w;
    keys.value = k;
    sources.value = [...s].sort(
      (a, b) => order.indexOf(a.id) - order.indexOf(b.id),
    );
    jobs.value = j;
    runs.value = [...status.running];
    error.value = "";
  } catch (cause) {
    error.value = errorMessage(cause);
  } finally {
    loading.value = false;
    now.value = Date.now();
    schedule();
  }
}

// 有采集在跑时刷新快一些；页面不可见时不刷新
let timer: ReturnType<typeof setTimeout> | undefined;
let alive = true;
function schedule() {
  clearTimeout(timer);
  if (!alive || document.hidden) return;
  const busy = sources.value.some((source) => activeJob(source));
  timer = setTimeout(load, busy ? 4000 : 15000);
}
function onVisibility() {
  if (document.hidden) clearTimeout(timer);
  else void load();
}
onMounted(() => {
  void load();
  document.addEventListener("visibilitychange", onVisibility);
});
onBeforeUnmount(() => {
  alive = false;
  clearTimeout(timer);
  document.removeEventListener("visibilitychange", onVisibility);
});

async function act(
  id: string,
  operation: () => Promise<unknown>,
  done?: string,
) {
  if (pending.value) return;
  pending.value = id;
  try {
    await operation();
    if (done) notify(done);
    await load();
  } catch (cause) {
    notify(errorMessage(cause), "error");
  } finally {
    pending.value = "";
  }
}

// —— 导入程序与 API Key ——
const activeKeys = computed(() => keys.value.filter((key) => !key.revokedAt));
const keyName = ref("");
const createdToken = ref<{ name: string; token: string } | null>(null);
function addKey() {
  const name = keyName.value.trim();
  if (!name) return;
  void act("key", async () => {
    const key = await createKey(name);
    createdToken.value = { name: key.name, token: key.token };
    keyName.value = "";
  });
}
async function copyToken() {
  if (!createdToken.value) return;
  try {
    await navigator.clipboard.writeText(createdToken.value.token);
    notify("已复制 API Key");
  } catch {
    notify("复制失败，请手动选中复制", "error");
  }
}
function revoke(key: ApiKey) {
  if (
    !window.confirm(
      "吊销「" + key.name + "」？用它的导入程序会立即无法连接，不能恢复。",
    )
  )
    return;
  void act(key.id, () => revokeKey(key.id), "已吊销「" + key.name + "」");
}

// —— 企划 ——
const intervals = [
  { value: 24, label: "每天" },
  { value: 72, label: "每 3 天" },
  { value: 168, label: "每周" },
  { value: 336, label: "每 2 周" },
  { value: 720, label: "每月" },
];
function activeJob(source: ImportSource) {
  return jobs.value.find(
    (job) =>
      job.kind === "import:" + source.id &&
      (job.status === "queued" || job.status === "running"),
  );
}
function lastJob(source: ImportSource) {
  return jobs.value.find((job) => job.kind === "import:" + source.id);
}
function jobProgress(job: WorkerJob) {
  const run = runs.value.find((item) => item.id === job.runId);
  const total = run?.progress.total ?? 0;
  return total ? { done: run!.progress.done ?? 0, total } : null;
}
const canCollect = (source: ImportSource) =>
  workers.value.some(
    (worker) =>
      worker.online && worker.capabilities.includes("import:" + source.id),
  );
const statusNames = {
  pending: "待确认",
  imported: "已导入",
  discarded: "已放弃",
  superseded: "已被新目录取代",
} as const;
function statusText(latest: NonNullable<ImportSource["latest"]>) {
  const label = statusNames[latest.status];
  return latest.status === "imported" && latest.result
    ? label + " " + latest.result.created.toLocaleString() + " 首"
    : label;
}
function change(
  source: ImportSource,
  data: Partial<Pick<ImportSource, "enabled" | "intervalHours" | "autoImport">>,
) {
  void act(source.id, () => updateSource(source.id, data));
}
function collect(source: ImportSource) {
  void act(
    source.id,
    () => runSource(source.id),
    "已请求采集 " + source.name + "，导入程序领到后开始",
  );
}

// —— 预览 ——
type Tab = "songs" | "reviews" | "failures";
const previews = reactive(
  new Map<
    string,
    { loading: boolean; data: CatalogPreview | null; tab: Tab; query: string }
  >(),
);
async function togglePreview(source: ImportSource) {
  const id = source.latest?.id;
  if (!id) return;
  if (previews.has(source.id)) {
    previews.delete(source.id);
    return;
  }
  previews.set(source.id, {
    loading: true,
    data: null,
    tab: "songs",
    query: "",
  });
  try {
    const data = await readPreview(id);
    const entry = previews.get(source.id);
    if (entry) Object.assign(entry, { loading: false, data });
  } catch (cause) {
    previews.delete(source.id);
    notify(errorMessage(cause), "error");
  }
}
const PREVIEW_LIMIT = 200;
const fold = (value: string) => value.normalize("NFKC").toLowerCase();
function visibleSongs(sourceId: string) {
  const entry = previews.get(sourceId);
  const songs = entry?.data?.songs ?? [];
  const terms = fold(entry?.query ?? "")
    .split(/\s+/u)
    .filter(Boolean);
  const matched = terms.length
    ? songs.filter((song) => {
        const words = fold(
          [song.title, song.artist, ...song.aliases, song.ref].join(" "),
        );
        return terms.every((term) => words.includes(term));
      })
    : songs;
  return { matched: matched.length, list: matched.slice(0, PREVIEW_LIMIT) };
}
const reviewNames: Record<string, string> = {
  missing_artist: "没有演唱者",
  no_vocal_version: "没有带演唱者的版本",
  unknown_artist: "找不到演唱者",
  duplicate_entry: "来源里重复录入",
  duplicate_ref: "编号重复",
  unknown_category: "分类不明",
  type_conflict: "原创 / 翻唱判断不一致",
  ambiguous_match: "跨来源对上了多首",
};
function apply(source: ImportSource) {
  const latest = source.latest;
  if (!latest) return;
  if (
    !window.confirm(
      "导入 " +
        source.name +
        " 的 " +
        latest.newSongs.toLocaleString() +
        " 首新歌？导入的歌直接算已审核，之后不会再被这个企划的采集改动。",
    )
  )
    return;
  void act(source.id, async () => {
    const result = await applyCatalog(latest.id);
    previews.delete(source.id);
    notify(
      "已导入 " +
        (result.result?.created ?? 0).toLocaleString() +
        " 首" +
        (result.result?.existing
          ? "，" + result.result.existing + " 首已有"
          : ""),
    );
  });
}
function discard(source: ImportSource) {
  const latest = source.latest;
  if (!latest) return;
  void act(
    source.id,
    async () => {
      await discardCatalog(latest.id);
      previews.delete(source.id);
    },
    "已放弃这次的新歌，下次采集还会再列出来",
  );
}
const linkOf = (note: string) => (/^https?:\/\//.test(note) ? note : "");
</script>

<template>
  <section class="import-page" data-import-page>
    <div v-if="error && !loading" class="load-error" role="alert">
      <AtlasIcon name="alert" />
      <span>刷新失败：{{ error }}</span>
      <button type="button" class="text-button" @click="load">重试</button>
    </div>

    <div class="card" data-importer-card>
      <header class="card-head">
        <div>
          <h2 class="card-title">导入程序</h2>
          <p class="card-subtitle">
            采集外部歌曲数据库的独立进程，用 API Key 连接本站，本站不主动连它。
          </p>
        </div>
      </header>
      <p v-if="loading" class="empty">正在载入…</p>
      <template v-else>
        <ul v-if="workers.length" class="sub-list">
          <li
            v-for="worker in workers"
            :key="worker.name"
            class="worker-row"
            :data-worker="worker.name"
          >
            <span
              class="status-dot"
              :data-state="worker.online ? 'on' : 'off'"
            ></span>
            <span class="sub-name">{{ worker.name }}</span>
            <span class="kind-tag">{{ worker.online ? "在线" : "离线" }}</span>
            <span class="muted"
              >v{{ worker.version || "?" }} · 最近心跳
              {{ ago(worker.lastSeenAt, now) }}</span
            >
          </li>
        </ul>
        <div v-else class="worker-empty">
          还没有导入程序连接过。生成一个 API Key，在服务器上运行
          <code>ATLAS_URL=… ATLAS_API_KEY=… pnpm importer worker</code>。
        </div>

        <div class="keys">
          <div class="keys-head">
            <strong>API Key</strong>
            <span class="muted"
              >{{ activeKeys.length }} 个有效 · 权限等同管理员</span
            >
          </div>
          <ul v-if="activeKeys.length" class="key-list">
            <li v-for="key in activeKeys" :key="key.id" :data-key="key.id">
              <AtlasIcon name="server" />
              <span class="key-name">{{ key.name }}</span>
              <span class="muted"
                >{{ ago(key.createdAt, now) }}生成 ·
                {{
                  key.lastUsedAt
                    ? "最近使用 " + ago(key.lastUsedAt, now)
                    : "还没用过"
                }}</span
              >
              <button
                type="button"
                class="btn-icon-ghost"
                :aria-label="'吊销 ' + key.name"
                title="吊销"
                :disabled="pending === key.id"
                @click="revoke(key)"
              >
                <AtlasIcon name="trash" />
              </button>
            </li>
          </ul>
          <div v-if="createdToken" class="token-box" role="status">
            <p>
              「{{ createdToken.name }}」的 API Key
              只显示这一次，请现在复制保存：
            </p>
            <div class="token-row">
              <code data-new-token>{{ createdToken.token }}</code>
              <button type="button" class="btn-soft" @click="copyToken">
                <AtlasIcon name="copy" />复制
              </button>
              <button
                type="button"
                class="btn-icon-ghost"
                aria-label="关闭"
                @click="createdToken = null"
              >
                <AtlasIcon name="close" />
              </button>
            </div>
          </div>
          <form class="add-tray key-tray" @submit.prevent="addKey">
            <input
              v-model="keyName"
              class="soft-input"
              name="keyName"
              maxlength="40"
              aria-label="API Key 名称"
              placeholder="名称，如「服务器上的导入程序」"
            />
            <button
              type="submit"
              class="btn-primary"
              :disabled="!keyName.trim() || pending === 'key'"
            >
              <AtlasIcon name="plus" />生成 API Key
            </button>
          </form>
        </div>
      </template>
    </div>

    <div class="card" data-sources-card>
      <header class="card-head">
        <div>
          <h2 class="card-title">企划</h2>
          <p class="card-subtitle">
            按外部编号只导入还没导入过的歌，写成已审核；导入过的（含已排除的）以后不再改动。
          </p>
        </div>
      </header>
      <p v-if="loading" class="empty">正在载入…</p>
      <ul v-else class="sub-list">
        <li
          v-for="source in sources"
          :key="source.id"
          class="sub-item"
          :data-source="source.id"
        >
          <div class="sub-top">
            <div class="sub-identity">
              <span
                class="status-dot"
                :data-state="
                  activeJob(source)
                    ? 'busy'
                    : lastJob(source)?.status === 'failed'
                      ? 'error'
                      : source.enabled
                        ? 'on'
                        : 'off'
                "
              ></span>
              <span class="sub-name">{{ source.name }}</span>
              <span
                v-if="source.latest?.status === 'pending'"
                class="kind-tag is-pending"
                >有待确认的新歌</span
              >
            </div>
            <div class="sub-controls">
              <button
                type="button"
                class="toggle"
                role="switch"
                :aria-checked="source.enabled"
                :aria-label="source.enabled ? '停用定时采集' : '启用定时采集'"
                :disabled="pending === source.id"
                @click="change(source, { enabled: !source.enabled })"
              ></button>
              <span class="divider-v"></span>
              <button
                type="button"
                class="btn-soft"
                :data-collect="source.id"
                :disabled="!!activeJob(source) || pending === source.id"
                :title="
                  canCollect(source)
                    ? undefined
                    : '现在没有在线的导入程序能采集它；请求会排队，等导入程序上线后执行'
                "
                @click="collect(source)"
              >
                <AtlasIcon name="refresh" />{{
                  activeJob(source)
                    ? activeJob(source)!.status === "queued"
                      ? "排队中…"
                      : "采集中…"
                    : "立即采集"
                }}
              </button>
            </div>
          </div>

          <div
            v-if="activeJob(source) && jobProgress(activeJob(source)!)"
            class="bar"
            role="progressbar"
            :aria-label="source.name + '采集进度'"
            :aria-valuenow="
              Math.round(
                (jobProgress(activeJob(source)!)!.done /
                  jobProgress(activeJob(source)!)!.total) *
                  100,
              )
            "
            aria-valuemin="0"
            aria-valuemax="100"
          >
            <span
              :style="{
                inlineSize:
                  (jobProgress(activeJob(source)!)!.done /
                    jobProgress(activeJob(source)!)!.total) *
                    100 +
                  '%',
              }"
            ></span>
          </div>

          <div class="sub-foot">
            <div class="sub-foot-left" data-source-summary>
              <template v-if="activeJob(source)">
                <span v-if="jobProgress(activeJob(source)!)"
                  >已处理 {{ jobProgress(activeJob(source)!)!.done }} /
                  {{ jobProgress(activeJob(source)!)!.total }}</span
                >
                <span v-else>{{
                  activeJob(source)!.status === "queued"
                    ? "等导入程序领取"
                    : "正在采集"
                }}</span>
              </template>
              <template v-else-if="source.latest">
                <span
                  >上次采集
                  <strong>{{
                    ago(source.latest.receivedAt, now)
                  }}</strong></span
                >
                <span class="dot-sep">·</span>
                <span>目录 {{ source.latest.total.toLocaleString() }} 首</span>
                <span class="dot-sep">·</span>
                <span
                  >新歌
                  <strong>{{ source.latest.newSongs.toLocaleString() }}</strong>
                  首</span
                >
                <template v-if="source.latest.reviews">
                  <span class="dot-sep">·</span>
                  <span>需要人看 {{ source.latest.reviews }}</span>
                </template>
                <template v-if="source.latest.failures">
                  <span class="dot-sep">·</span>
                  <span class="sub-error"
                    >失败 {{ source.latest.failures }} 处</span
                  >
                </template>
                <span class="dot-sep">·</span>
                <span>{{ statusText(source.latest) }}</span>
              </template>
              <span v-else>还没有采集过</span>
              <span
                v-if="
                  !activeJob(source) && lastJob(source)?.status === 'failed'
                "
                class="sub-error"
                >上次采集失败：{{ lastJob(source)!.error }}</span
              >
            </div>
            <div class="sub-foot-right">
              <button
                type="button"
                class="chip-toggle"
                :aria-pressed="source.autoImport"
                :disabled="pending === source.id"
                title="采集没有失败时，新歌直接导入，不用等确认"
                @click="change(source, { autoImport: !source.autoImport })"
              >
                <span class="mini-check"><AtlasIcon name="check" /></span
                >自动导入
              </button>
              <select
                class="soft-select"
                aria-label="采集间隔"
                :value="source.intervalHours"
                :disabled="pending === source.id"
                @change="
                  change(source, {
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
                    !intervals.some((o) => o.value === source.intervalHours)
                  "
                  :value="source.intervalHours"
                >
                  每 {{ source.intervalHours }} 小时
                </option>
              </select>
            </div>
          </div>

          <div
            v-if="
              source.latest &&
              source.latest.status === 'pending' &&
              !activeJob(source)
            "
            class="decide"
          >
            <button
              type="button"
              class="btn-soft"
              :aria-expanded="previews.has(source.id)"
              :data-preview="source.id"
              @click="togglePreview(source)"
            >
              {{ previews.has(source.id) ? "收起预览" : "查看预览" }}
              <AtlasIcon
                name="chevron"
                :class="{ flipped: previews.has(source.id) }"
              />
            </button>
            <span class="decide-spacer"></span>
            <button
              type="button"
              class="btn-soft"
              :data-discard="source.id"
              :disabled="pending === source.id"
              @click="discard(source)"
            >
              放弃
            </button>
            <button
              type="button"
              class="btn-primary"
              :data-apply="source.id"
              :disabled="!source.latest.newSongs || pending === source.id"
              @click="apply(source)"
            >
              导入这 {{ source.latest.newSongs.toLocaleString() }} 首
            </button>
          </div>

          <div
            v-if="previews.get(source.id)"
            class="preview"
            :data-preview-panel="source.id"
          >
            <p v-if="previews.get(source.id)!.loading" class="muted">
              正在载入…
            </p>
            <template v-else-if="previews.get(source.id)!.data">
              <nav class="preview-tabs" aria-label="预览分类">
                <button
                  v-for="tab in [
                    {
                      id: 'songs',
                      label: '新歌',
                      count: previews.get(source.id)!.data!.songs.length,
                    },
                    {
                      id: 'reviews',
                      label: '需要人看',
                      count: previews.get(source.id)!.data!.reviews.length,
                    },
                    {
                      id: 'failures',
                      label: '失败',
                      count: previews.get(source.id)!.data!.failures.length,
                    },
                  ] as const"
                  :key="tab.id"
                  type="button"
                  :aria-current="
                    previews.get(source.id)!.tab === tab.id ? 'page' : undefined
                  "
                  :data-preview-tab="tab.id"
                  @click="previews.get(source.id)!.tab = tab.id"
                >
                  {{ tab.label }}<span class="tab-count">{{ tab.count }}</span>
                </button>
              </nav>

              <template v-if="previews.get(source.id)!.tab === 'songs'">
                <input
                  v-model="previews.get(source.id)!.query"
                  class="soft-input preview-search"
                  type="search"
                  aria-label="搜索新歌"
                  placeholder="搜索曲名、演唱者、别名或编号"
                />
                <ul class="preview-list">
                  <li
                    v-for="song in visibleSongs(source.id).list"
                    :key="song.ref"
                  >
                    <div class="song-main">
                      <a
                        v-if="linkOf(song.note)"
                        :href="linkOf(song.note)"
                        target="_blank"
                        rel="noreferrer"
                        class="song-title"
                        ><span>{{ song.title }}</span
                        ><AtlasIcon name="external"
                      /></a>
                      <span v-else class="song-title">{{ song.title }}</span>
                      <span class="song-artist">{{
                        song.artist || "未填写演唱者"
                      }}</span>
                    </div>
                    <span class="song-tags">
                      <span
                        v-for="tag in song.tags"
                        :key="tag.name"
                        class="tag"
                        >{{ tag.name }}</span
                      >
                    </span>
                  </li>
                </ul>
                <p
                  v-if="visibleSongs(source.id).matched > PREVIEW_LIMIT"
                  class="muted more"
                >
                  只显示前 {{ PREVIEW_LIMIT }} 首，共
                  {{ visibleSongs(source.id).matched }} 首；可以搜索查找。
                </p>
                <p
                  v-else-if="!visibleSongs(source.id).matched"
                  class="muted more"
                >
                  没有符合的新歌
                </p>
              </template>

              <ul
                v-else-if="previews.get(source.id)!.tab === 'reviews'"
                class="preview-list"
              >
                <li
                  v-for="(item, index) in previews.get(source.id)!.data!
                    .reviews"
                  :key="index"
                >
                  <div class="song-main">
                    <span class="song-title">{{ item.title || item.ref }}</span>
                    <span class="song-artist">{{ item.detail }}</span>
                  </div>
                  <span class="tag">{{
                    reviewNames[item.kind] ?? item.kind
                  }}</span>
                </li>
                <li
                  v-if="!previews.get(source.id)!.data!.reviews.length"
                  class="muted"
                >
                  没有需要人看的情况
                </li>
              </ul>

              <ul v-else class="preview-list">
                <li
                  v-for="(item, index) in previews.get(source.id)!.data!
                    .failures"
                  :key="index"
                >
                  <div class="song-main">
                    <span class="song-title">{{ item.url }}</span>
                    <span class="song-artist sub-error">{{ item.reason }}</span>
                  </div>
                </li>
                <li
                  v-if="!previews.get(source.id)!.data!.failures.length"
                  class="muted"
                >
                  这次采集没有失败
                </li>
              </ul>
            </template>
          </div>
        </li>
      </ul>
    </div>
  </section>
</template>

<style scoped>
/* 灰白分层：画布灰、白色卡片、浅灰托盘；主题色只用于主按钮、开关与少量文字 */
@layer components {
  .import-page {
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
  .import-page .empty-icon :deep(svg) {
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
  .import-page button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
  }
  .import-page button :deep(svg) {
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

  /* 订阅条目：上层身份与主操作，下层浅灰托盘放状态与选项 */
  .sub-list {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .sub-item {
    display: grid;
    gap: 11px;
    padding: 16px 22px;
  }
  .sub-item + .sub-item {
    border-block-start: 1px solid var(--line);
  }
  .sub-item.is-disabled .sub-identity,
  .sub-item.is-disabled .sub-foot-left {
    opacity: 0.52;
  }
  .sub-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
  }
  .sub-identity {
    display: flex;
    align-items: center;
    gap: 9px;
    min-inline-size: 0;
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
  .sub-name {
    color: var(--ink);
    font-weight: 600;
    white-space: nowrap;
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
    align-items: center;
    gap: 3px;
    min-inline-size: 0;
    color: var(--muted);
    font-size: var(--text-small);
    text-decoration: none;
  }
  .sub-link > span {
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
    padding: 8px 12px;
    border-radius: 8px;
    background: var(--subtle);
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
  .sub-error {
    color: var(--danger);
  }
  .sub-foot-right {
    display: flex;
    flex: none;
    align-items: center;
    gap: 8px;
  }
  .chip-toggle,
  .soft-select {
    min-block-size: 26px;
    border: 1px solid var(--line);
    border-radius: 6px;
    background: var(--surface);
    font-size: 0.75rem;
  }
  .chip-toggle {
    padding: 0 9px;
    color: var(--secondary);
  }
  .chip-toggle[aria-pressed="true"] {
    color: var(--ink);
  }
  .mini-check {
    display: inline-grid;
    place-items: center;
    inline-size: 13px;
    block-size: 13px;
    border: 1.5px solid var(--field-line, var(--line));
    border-radius: 3.5px;
    color: transparent;
  }
  .chip-toggle[aria-pressed="true"] .mini-check {
    border-color: var(--accent);
    background: var(--accent);
    color: var(--on-accent);
  }
  .import-page .mini-check :deep(svg) {
    inline-size: 10px;
    block-size: 10px;
  }
  .soft-select {
    inline-size: auto;
    padding: 0 22px 0 9px;
    color: var(--ink);
  }

  /* 导入程序与 API Key */
  .muted {
    margin: 0;
    color: var(--muted);
    font-size: var(--text-small);
  }
  .worker-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 9px;
    padding: 14px 22px;
    border-block-end: 1px solid var(--line);
  }
  .worker-empty {
    padding: 16px 22px;
    border-block-end: 1px solid var(--line);
    color: var(--muted);
    font-size: var(--text-small);
  }
  code {
    padding: 1px 5px;
    border-radius: 4px;
    background: var(--subtle);
    font-size: 0.78rem;
    overflow-wrap: anywhere;
  }
  .keys {
    display: grid;
    gap: 10px;
    padding: 16px 22px 18px;
  }
  .keys-head {
    display: flex;
    align-items: baseline;
    gap: 10px;
    font-size: var(--text-small);
  }
  .key-list {
    display: grid;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .key-list li {
    display: flex;
    align-items: center;
    gap: 8px;
    min-block-size: 36px;
    font-size: var(--text-small);
  }
  .key-list li + li {
    border-block-start: 1px solid var(--line);
  }
  .import-page .key-list li > :deep(svg) {
    color: var(--muted);
  }
  .key-name {
    color: var(--ink);
    font-weight: 500;
  }
  .key-list .btn-icon-ghost {
    margin-inline-start: auto;
  }
  .key-tray {
    grid-template-columns: minmax(0, 1fr) auto;
  }
  .token-box {
    display: grid;
    gap: 8px;
    padding: 10px 12px;
    border: 1px solid var(--line);
    border-radius: 9px;
    background: var(--subtle);
    font-size: var(--text-small);
  }
  .token-box p {
    margin: 0;
    color: var(--secondary);
  }
  .token-row {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .token-row code {
    flex: 1;
    min-inline-size: 0;
    padding: 6px 8px;
    background: var(--surface);
    font-size: 0.8rem;
    user-select: all;
  }

  /* 企划 */
  .kind-tag.is-pending {
    color: var(--accent);
  }
  .bar {
    block-size: 5px;
    border-radius: 999px;
    background: var(--line);
    overflow: hidden;
  }
  .bar > span {
    display: block;
    block-size: 100%;
    border-radius: inherit;
    background: var(--accent);
    transition: inline-size 400ms var(--ease-out);
  }
  .decide {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .decide-spacer {
    flex: 1;
  }
  .import-page .decide :deep(svg.flipped) {
    transform: rotate(180deg);
  }
  .preview {
    display: grid;
    gap: 10px;
    padding: 12px;
    border: 1px solid var(--line);
    border-radius: 10px;
    background: var(--subtle);
  }
  .preview-tabs {
    display: flex;
    gap: 4px;
  }
  .preview-tabs button {
    min-block-size: 28px;
    padding: 0 10px;
    border: 1px solid transparent;
    border-radius: 7px;
    background: none;
    color: var(--secondary);
    font-size: var(--text-small);
  }
  .preview-tabs button[aria-current="page"] {
    border-color: var(--line);
    background: var(--surface);
    color: var(--ink);
    font-weight: 600;
  }
  .tab-count {
    margin-inline-start: 4px;
    color: var(--muted);
    font-weight: 400;
  }
  .preview-search {
    border-color: var(--line);
  }
  .preview-list {
    display: grid;
    margin: 0;
    padding: 0 12px;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: var(--surface);
    list-style: none;
    max-block-size: 420px;
    overflow: auto;
  }
  .preview-list li {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 8px 0;
    font-size: var(--text-small);
  }
  .preview-list li + li {
    border-block-start: 1px solid var(--line);
  }
  .song-main {
    display: grid;
    gap: 1px;
    min-inline-size: 0;
  }
  .song-title {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    min-inline-size: 0;
    color: var(--ink);
    font-weight: 500;
    text-decoration: none;
    overflow-wrap: anywhere;
  }
  a.song-title:hover {
    color: var(--accent);
  }
  .import-page .song-title :deep(svg) {
    inline-size: 12px;
    block-size: 12px;
    color: var(--muted);
  }
  .song-artist {
    color: var(--muted);
    overflow-wrap: anywhere;
  }
  .song-tags {
    display: flex;
    flex: none;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: 4px;
  }
  .tag {
    flex: none;
    padding: 1px 7px;
    border: 1px solid var(--line);
    border-radius: 5px;
    background: var(--surface);
    color: var(--secondary);
    font-size: 0.72rem;
  }
  .more {
    text-align: center;
  }

  @media (max-width: 720px) {
    .sub-top,
    .sub-foot {
      flex-wrap: wrap;
    }
    .preview-list li {
      flex-direction: column;
      align-items: stretch;
    }
    .song-tags {
      justify-content: flex-start;
    }
  }
}
</style>
