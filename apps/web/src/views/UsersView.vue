<script setup lang="ts">
import {
  computed,
  nextTick,
  onActivated,
  onBeforeUnmount,
  onDeactivated,
  ref,
  watch,
} from "vue";
import AtlasIcon from "@/components/ui/AtlasIcon.vue";
import AtlasPager from "@/components/ui/AtlasPager.vue";
import ConfirmDialog from "@/components/ui/ConfirmDialog.vue";
import { useNotice } from "@/composables/notice.ts";
import { errorMessage } from "@/services/api/http.ts";
import { setUserDisabled } from "@/services/api/status-client.ts";
import { listUsers, setUserRole } from "@/services/api/users-client.ts";
import type {
  ManagedUser,
  UserFilter,
  UserPage,
  UserSort,
} from "@/services/api/users-client.ts";

// 用户管理（管理员）：找账号、看他长期补了多少东西，设置角色或停用账号（docs/redesign.md §7）
const notify = useNotice();
const filters: readonly { id: UserFilter; label: string }[] = [
  { id: "all", label: "全部" },
  { id: "trusted", label: "受信任" },
  { id: "user", label: "普通" },
  { id: "admin", label: "管理员" },
  { id: "disabled", label: "已停用" },
];
const sorts: readonly { id: UserSort; label: string }[] = [
  { id: "changes", label: "累计修改最多" },
  { id: "excluded", label: "被排除最多" },
  { id: "oldest", label: "注册最早" },
  { id: "newest", label: "最新注册" },
];
const filter = ref<UserFilter>("all");
const sort = ref<UserSort>("changes");
const query = ref("");
const page = ref(1);
const result = ref<UserPage | null>(null);
const loading = ref(true);
const refreshing = ref(false);
const showRefreshing = ref(false);
const error = ref("");
const busy = ref("");

let active = false;
let request = 0;
let spinTimer: ReturnType<typeof setTimeout> | undefined;
async function load() {
  const ticket = ++request;
  clearTimeout(spinTimer);
  if (!result.value) loading.value = true;
  else {
    refreshing.value = true;
    spinTimer = setTimeout(() => {
      if (ticket === request && refreshing.value) showRefreshing.value = true;
    }, 400);
  }
  try {
    const next = await listUsers({
      q: query.value.trim(),
      filter: filter.value,
      sort: sort.value,
      page: page.value,
    });
    if (ticket !== request) return;
    result.value = next;
    error.value = "";
    // 删减筛选后当前页超出范围时回到最后一页
    const last = Math.max(1, Math.ceil(next.total / next.pageSize));
    if (page.value > last) page.value = last;
  } catch (cause) {
    if (ticket === request) error.value = errorMessage(cause);
  } finally {
    if (ticket === request) {
      clearTimeout(spinTimer);
      loading.value = false;
      refreshing.value = false;
      showRefreshing.value = false;
    }
  }
}
watch([filter, sort], () => {
  if (!active) return;
  page.value = 1;
  void load();
});
watch(page, () => {
  if (!active) return;
  void load();
});
// 输入用户名时稍等一下再查，免得每个字都发一次请求
let typing: ReturnType<typeof setTimeout> | undefined;
watch(query, () => {
  if (!active) return;
  clearTimeout(typing);
  typing = setTimeout(() => {
    page.value = 1;
    void load();
  }, 250);
});

const users = computed(() => result.value?.users ?? []);
const pageCount = computed(() =>
  result.value
    ? Math.max(1, Math.ceil(result.value.total / result.value.pageSize))
    : 1,
);
const range = computed(() => {
  const value = result.value;
  if (!value?.total) return "";
  const start = (value.page - 1) * value.pageSize + 1;
  return " · 第 " + start + "–" + (start + value.users.length - 1) + " 条";
});
const number = (value: number) => value.toLocaleString("zh-CN");
const registered = (at: string) => at.slice(0, 10) + " 注册";
// 加的资源里被排除得多（至少 3 个且占两成以上）时标红
const manyExcluded = (user: ManagedUser) =>
  user.excluded >= 3 && user.excluded >= user.videos * 0.2;

// 行尾 ⋯ 菜单：一次只开一个，点外面或按 Esc 关上
const menuFor = ref("");
async function toggleMenu(id: string) {
  menuFor.value = menuFor.value === id ? "" : id;
  if (!menuFor.value) return;
  await nextTick();
  document.querySelector<HTMLElement>("[data-row-menu] button")?.focus();
}
function closeMenu(focusButton = false) {
  const id = menuFor.value;
  menuFor.value = "";
  if (focusButton && id)
    document
      .querySelector<HTMLElement>(`[data-user-menu="${CSS.escape(id)}"]`)
      ?.focus();
}
function pressedOutside(event: PointerEvent) {
  if (!menuFor.value || !(event.target instanceof Element)) return;
  if (event.target.closest("[data-row-menu], [data-user-menu]")) return;
  closeMenu();
}
function leave() {
  active = false;
  request++;
  clearTimeout(typing);
  clearTimeout(spinTimer);
  refreshing.value = false;
  showRefreshing.value = false;
  document.removeEventListener("pointerdown", pressedOutside);
  closeMenu();
  confirmation.value = null;
}
onActivated(() => {
  active = true;
  document.addEventListener("pointerdown", pressedOutside);
  void load();
});
onDeactivated(leave);
onBeforeUnmount(leave);

async function run(
  user: ManagedUser,
  operation: () => Promise<unknown>,
  done: string,
) {
  closeMenu();
  busy.value = user.id;
  try {
    await operation();
    notify(done);
    await load();
  } catch (cause) {
    notify(errorMessage(cause), "error");
  } finally {
    busy.value = "";
  }
}
const toggleTrusted = (user: ManagedUser) =>
  run(
    user,
    () => setUserRole(user.id, user.role === "trusted" ? "user" : "trusted"),
    (user.role === "trusted"
      ? "已取消「" + user.username + "」的受信任"
      : "已将「" + user.username + "」设为受信任") + "，对方刷新页面后生效",
  );
const restore = (user: ManagedUser) =>
  run(
    user,
    () => setUserDisabled(user.id, false),
    "已恢复「" + user.username + "」",
  );

type ConfirmAction = "disable" | "promote";
const confirmation = ref<{ user: ManagedUser; action: ConfirmAction } | null>(
  null,
);
const confirmMessage = computed(() => {
  if (!confirmation.value) return "";
  const { user, action } = confirmation.value;
  if (action === "promote")
    return `确认将 ${user.username} 设为管理员？对方将拥有全部管理权限，且无法在网页上取消，需通过服务端命令撤销。`;
  if (user.bilibiliMid || user.bilibiliHistoryMids.length)
    return (
      "确认停用 " +
      user.username +
      "？停用后无法登录，绑定过的 B 站账号也不能再绑定其他账号，恢复后一并解除。"
    );
  return (
    "确认停用 " +
    user.username +
    "？停用后该账号将无法登录，已登录的会话也会立即失效，之后可随时恢复。"
  );
});
function askConfirmation(user: ManagedUser, action: ConfirmAction) {
  closeMenu(true);
  confirmation.value = { user, action };
}
async function decide(confirmed: boolean) {
  const target = confirmation.value;
  if (!confirmed || !target) {
    confirmation.value = null;
    return;
  }
  const { user, action } = target;
  if (busy.value === user.id) return;
  await run(
    user,
    async () => {
      if (action === "promote") await setUserRole(user.id, "admin");
      else await setUserDisabled(user.id, true);
      if (confirmation.value === target) confirmation.value = null;
    },
    action === "promote"
      ? `已将「${user.username}」设为管理员，对方刷新页面后生效`
      : "已停用「" + user.username + "」",
  );
}
</script>

<template>
  <section class="users-page" data-users-page>
    <div class="card">
      <header class="card-head">
        <h2 class="card-title">用户</h2>
        <nav class="role-tabs" aria-label="按分级筛选">
          <button
            v-for="item in filters"
            :key="item.id"
            type="button"
            class="role-tab"
            :aria-current="filter === item.id ? 'true' : undefined"
            :data-user-filter="item.id"
            @click="filter = item.id"
          >
            {{ item.label
            }}<span v-if="result" class="tab-count">{{
              number(result.counts[item.id])
            }}</span>
          </button>
        </nav>
        <button
          type="button"
          class="refresh"
          :class="{ 'is-spinning': showRefreshing }"
          aria-label="刷新"
          title="刷新"
          :disabled="loading || refreshing"
          @click="load"
        >
          <AtlasIcon name="refresh" />
        </button>
      </header>

      <div class="toolbar">
        <label class="search"
          ><AtlasIcon name="search" /><input
            v-model="query"
            type="text"
            name="userQuery"
            autocomplete="off"
            placeholder="按用户名或 B 站 UID 搜索…"
            aria-label="按用户名或 B 站 UID 搜索"
        /></label>
        <label class="sort"
          ><span>排序</span
          ><select v-model="sort" name="userSort">
            <option v-for="item in sorts" :key="item.id" :value="item.id">
              {{ item.label }}
            </option>
          </select></label
        >
      </div>

      <div v-if="error && result" class="load-error" role="alert">
        <AtlasIcon name="alert" />
        <span>刷新失败，当前显示上次载入的内容：{{ error }}</span>
        <button type="button" class="text-button" @click="load">重试</button>
      </div>
      <div class="list-head" aria-hidden="true">
        <span>账号</span><span>贡献</span>
      </div>
      <ul
        v-if="loading && !result"
        class="user-list"
        data-skeleton
        aria-busy="true"
        aria-label="用户列表正在载入"
      >
        <li
          v-for="[nw, tag, bili, cw] in [
            ['82px', true, true, '86px'],
            ['96px', false, true, '74px'],
            ['72px', true, false, '92px'],
            ['108px', false, true, '64px'],
            ['88px', false, false, '56px'],
          ] as const"
          :key="nw"
          class="user-row sk-user-row"
        >
          <div class="account">
            <div class="name-line">
              <span
                class="sk"
                :style="{ inlineSize: nw, blockSize: '15px' }"
              ></span>
              <span
                v-if="tag"
                class="sk sk-tag"
                style="inline-size: 44px"
              ></span>
            </div>
            <div v-if="bili" class="bili-line">
              <span
                class="sk sk-soft"
                style="inline-size: 142px; block-size: 12px"
              ></span>
            </div>
            <span class="joined"
              ><span
                class="sk sk-soft"
                style="inline-size: 94px; block-size: 12px"
              ></span
            ></span>
          </div>
          <div class="contribution">
            <span
              class="sk"
              :style="{ inlineSize: cw, blockSize: '14px' }"
            ></span>
            <span
              class="sk sk-soft sk-user-made"
              style="inline-size: 74%; block-size: 12px"
            ></span>
          </div>
          <div class="more">
            <span
              class="sk sk-soft"
              style="inline-size: 22px; block-size: 22px; border-radius: 6px"
            ></span>
          </div>
        </li>
      </ul>
      <div v-else-if="error && !result" class="empty-error" role="alert">
        <AtlasIcon name="alert" />
        <span>用户列表载入失败：{{ error }}</span>
        <button type="button" class="text-button" @click="load">重试</button>
      </div>
      <p v-else-if="!users.length" class="empty">
        {{ query.trim() ? "没有找到匹配的账号" : "没有账号" }}
      </p>
      <ul v-else class="user-list">
        <li
          v-for="user in users"
          :key="user.id"
          class="user-row"
          :class="{ off: user.disabled }"
          :data-user="user.username"
        >
          <div class="account">
            <div class="name-line">
              <strong class="name">{{ user.username }}</strong>
              <span v-if="user.role === 'trusted'" class="tag trusted"
                >受信任</span
              >
              <span v-else-if="user.role === 'admin'" class="tag">管理员</span>
              <span v-if="user.disabled" class="tag danger">已停用</span>
              <span
                v-if="user.throttled"
                class="throttled"
                title="近 24 小时被按账号限流过"
                >曾限流</span
              >
            </div>
            <div
              v-if="user.bilibiliMid || user.bilibiliHistoryMids.length"
              class="bili-line"
              data-user-bilibili
            >
              <template v-if="user.bilibiliMid">
                <span>B 站</span>
                <a
                  :href="'https://space.bilibili.com/' + user.bilibiliMid"
                  target="_blank"
                  rel="noreferrer"
                  >{{
                    user.bilibiliName
                      ? user.bilibiliName + "（" + user.bilibiliMid + "）"
                      : user.bilibiliMid
                  }}</a
                >
                <span v-if="user.bilibiliHistoryMids.length" class="bili-past">
                  · 曾绑
                  <template
                    v-for="(mid, index) in user.bilibiliHistoryMids"
                    :key="mid"
                    ><template v-if="index">、</template
                    ><a
                      :href="'https://space.bilibili.com/' + mid"
                      target="_blank"
                      rel="noreferrer"
                      >{{ mid }}</a
                    ></template
                  >
                </span>
              </template>
              <span v-else class="bili-past">
                曾绑 B 站
                <template
                  v-for="(mid, index) in user.bilibiliHistoryMids"
                  :key="mid"
                  ><template v-if="index">、</template
                  ><a
                    :href="'https://space.bilibili.com/' + mid"
                    target="_blank"
                    rel="noreferrer"
                    >{{ mid }}</a
                  ></template
                >
              </span>
            </div>
            <span class="joined">{{ registered(user.createdAt) }}</span>
          </div>
          <div class="contribution">
            <template v-if="user.changes">
              <span class="changes">{{ number(user.changes) }} 条修改</span>
              <span class="made"
                >新建 {{ number(user.songs) }} 歌 · 加
                {{ number(user.videos) }} 资源 ·
                <span :class="{ bad: manyExcluded(user) }"
                  >被排除 {{ number(user.excluded) }}</span
                ></span
              >
            </template>
            <span v-else class="none">暂无修改</span>
          </div>
          <div class="more">
            <template v-if="user.role !== 'admin'">
              <button
                type="button"
                class="more-button"
                :aria-label="'操作：' + user.username"
                aria-haspopup="menu"
                :aria-expanded="menuFor === user.id"
                :data-user-menu="user.id"
                :disabled="busy === user.id"
                @click="toggleMenu(user.id)"
              >
                <AtlasIcon name="more" />
              </button>
              <div
                v-if="menuFor === user.id"
                class="row-menu"
                role="menu"
                data-row-menu
                @keydown.esc.prevent="closeMenu(true)"
              >
                <template v-if="user.disabled">
                  <button
                    type="button"
                    role="menuitem"
                    data-restore-user
                    @click="restore(user)"
                  >
                    恢复账号
                  </button>
                </template>
                <template v-else>
                  <button
                    type="button"
                    role="menuitem"
                    data-trust-user
                    @click="toggleTrusted(user)"
                  >
                    {{ user.role === "trusted" ? "取消受信任" : "设为受信任" }}
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    @click="askConfirmation(user, 'promote')"
                  >
                    设为管理员
                  </button>
                  <hr />
                  <button
                    type="button"
                    role="menuitem"
                    class="danger"
                    data-disable-user
                    @click="askConfirmation(user, 'disable')"
                  >
                    停用账号
                  </button>
                </template>
              </div>
            </template>
          </div>
        </li>
      </ul>

      <footer class="card-foot">
        <span v-if="result"
          >共 {{ number(result.total) }} 个账号{{ range }}</span
        >
        <span
          v-else-if="loading"
          class="sk sk-soft"
          style="inline-size: 96px; block-size: 12px"
        ></span>
        <AtlasPager
          :page="page"
          :page-count="pageCount"
          label="用户分页"
          @navigate="page = $event"
        />
      </footer>
    </div>

    <ConfirmDialog
      :model-value="confirmation !== null"
      :title="confirmation?.action === 'promote' ? '设为管理员' : '停用账号'"
      :message="confirmMessage"
      :confirm-text="
        confirmation?.action === 'promote' ? '设为管理员' : '确认停用'
      "
      :pending="busy === confirmation?.user.id"
      @decision="decide"
    />
  </section>
</template>

<style scoped>
/* 和订阅页、状态页同一套灰白分层：画布灰、白色卡片、浅灰工具条；主题色只用于当前筛选和受信任标记 */
@layer components {
  .users-page {
    display: grid;
    gap: 20px;
    max-inline-size: 920px;
    margin-inline: auto;
    padding: 24px var(--gutter, 16px) 36px;
    font-variant-numeric: tabular-nums;
  }
  .card {
    border: 1px solid var(--line);
    border-radius: var(--radius);
    background: var(--surface);
    box-shadow: 0 1px 3px rgb(20 23 31 / 0.03);
  }
  .card-head {
    display: flex;
    align-items: stretch;
    gap: 16px;
    min-block-size: 50px;
    padding-inline: 22px;
    border-block-end: 1px solid var(--line);
  }
  .card-title {
    align-self: center;
    margin: 0;
    color: var(--ink);
    font-size: var(--text-body);
    font-weight: 600;
    white-space: nowrap;
  }
  /* 分级筛选：和顶栏一样，当前项底下一道主题色细线 */
  .role-tabs {
    display: flex;
    gap: 2px;
    min-inline-size: 0;
    overflow-x: auto;
    scrollbar-width: none;
  }
  .role-tab {
    position: relative;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    min-block-size: 0;
    padding: 0 10px;
    border: 0;
    border-radius: 0;
    background: transparent;
    color: var(--muted);
    font-size: var(--text-small);
    font-weight: 500;
    white-space: nowrap;
  }
  .role-tab:hover {
    color: var(--ink);
  }
  .role-tab[aria-current] {
    color: var(--ink);
    font-weight: 600;
  }
  .role-tab[aria-current]::after {
    content: "";
    position: absolute;
    inset-inline: 10px;
    inset-block-end: -1px;
    block-size: 2px;
    border-radius: 2px 2px 0 0;
    background: var(--accent);
  }
  .tab-count {
    color: color-mix(in srgb, var(--muted) 70%, var(--surface));
    font-size: 12px;
    font-weight: 400;
  }
  .role-tab[aria-current] .tab-count {
    color: var(--muted);
  }
  .refresh {
    align-self: center;
    flex: none;
    display: inline-grid;
    place-items: center;
    inline-size: 28px;
    block-size: 28px;
    min-block-size: 0;
    margin-inline-start: auto;
    padding: 0;
    color: var(--secondary);
  }
  .refresh svg {
    inline-size: 15px;
    block-size: 15px;
  }
  .refresh.is-spinning svg {
    animation: users-spin 1.1s linear infinite;
  }
  @keyframes users-spin {
    to {
      transform: rotate(360deg);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .refresh.is-spinning svg {
      animation: none;
    }
  }
  .toolbar {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 11px 22px;
    border-block-end: 1px solid var(--line);
    background: var(--subtle);
  }
  .search {
    position: relative;
    display: flex;
    align-items: center;
    flex: 1;
    max-inline-size: 300px;
  }
  .search svg {
    position: absolute;
    inset-inline-start: 10px;
    inline-size: 14px;
    block-size: 14px;
    color: color-mix(in srgb, var(--muted) 65%, var(--surface));
    pointer-events: none;
  }
  .search input {
    inline-size: 100%;
    padding-inline-start: 32px;
  }
  .sort {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    margin-inline-start: auto;
    color: var(--muted);
    font-size: var(--text-small);
    white-space: nowrap;
  }
  .sort select {
    color: var(--ink);
  }
  .list-head,
  .user-row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) 48px;
    gap: 14px;
    padding-inline: 22px 14px;
  }
  .list-head {
    padding-block: 8px;
    border-block-end: 1px solid var(--line);
    color: var(--muted);
    font-size: 12px;
    font-weight: 500;
  }
  .user-list {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .user-row {
    align-items: center;
    padding-block: 12px;
    border-block-end: 1px solid var(--line);
  }
  .user-row:last-child {
    border-block-end: 0;
  }
  .user-row.off .account,
  .user-row.off .contribution {
    opacity: 0.56;
  }
  .account,
  .contribution {
    display: grid;
    gap: 2px;
    min-inline-size: 0;
  }
  .name-line {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 8px;
    min-inline-size: 0;
  }
  .name {
    overflow: hidden;
    color: var(--ink);
    font-size: var(--text-body);
    font-weight: 600;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .tag {
    display: inline-flex;
    align-items: center;
    block-size: 19px;
    padding: 0 6px;
    border: 1px solid var(--line);
    border-radius: 4px;
    background: var(--subtle);
    color: var(--secondary);
    font-size: 11px;
    font-weight: 500;
    white-space: nowrap;
  }
  .tag.trusted {
    border-color: var(--accent-border);
    background: var(--accent-soft);
    color: var(--accent);
  }
  .tag.danger {
    border-color: color-mix(in srgb, var(--danger) 25%, var(--surface));
    background: var(--danger-soft);
    color: var(--danger);
  }
  .throttled {
    color: var(--warning);
    font-size: 12px;
    font-weight: 500;
  }
  .bili-line {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 2px 6px;
    color: var(--secondary);
    font-size: 12px;
    min-inline-size: 0;
  }
  .bili-line a {
    color: var(--secondary);
    font-weight: 500;
    text-decoration: none;
  }
  .bili-line a:hover {
    color: var(--accent);
    text-decoration: underline;
  }
  .bili-past {
    color: var(--muted);
  }
  .bili-past a {
    color: var(--muted);
    font-weight: 400;
  }
  .bili-past a:hover {
    color: var(--accent);
  }
  .joined,
  .made {
    color: var(--muted);
    font-size: 12px;
  }
  .changes {
    color: var(--ink);
    font-size: var(--text-small);
    font-weight: 500;
  }
  .made .bad {
    color: var(--danger);
    font-weight: 500;
  }
  .none {
    color: color-mix(in srgb, var(--muted) 70%, var(--surface));
    font-size: var(--text-small);
  }
  .more {
    position: relative;
    justify-self: end;
  }
  .more-button {
    display: inline-grid;
    place-items: center;
    inline-size: 30px;
    block-size: 30px;
    min-block-size: 0;
    padding: 0;
    border-color: transparent;
    background: transparent;
    color: var(--muted);
  }
  .more-button:hover,
  .more-button[aria-expanded="true"] {
    border-color: var(--line);
    background: var(--hover);
    color: var(--ink);
  }
  .row-menu {
    position: absolute;
    inset-block-start: calc(100% + 6px);
    inset-inline-end: 0;
    z-index: 20;
    display: grid;
    inline-size: 160px;
    padding: 5px;
    border: 1px solid var(--line);
    border-radius: 10px;
    background: var(--surface);
    box-shadow:
      0 12px 32px rgb(16 24 40 / 0.14),
      0 2px 6px rgb(16 24 40 / 0.06);
  }
  .row-menu button {
    justify-content: flex-start;
    min-block-size: 32px;
    padding: 0 10px;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--ink);
    font-size: var(--text-small);
    font-weight: 400;
    text-align: start;
  }
  .row-menu button:hover,
  .row-menu button:focus-visible {
    background: var(--subtle);
    outline: none;
  }
  .row-menu button.danger {
    color: var(--danger);
  }
  .row-menu button.danger:hover,
  .row-menu button.danger:focus-visible {
    background: var(--danger-soft);
  }
  .row-menu hr {
    margin: 4px 6px;
    border: 0;
    border-block-start: 1px solid var(--line);
  }
  .load-error,
  .empty-error {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: 12px 22px 0;
    padding: 8px 12px;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: var(--surface);
    color: var(--secondary);
    font-size: var(--text-small);
  }
  .empty-error {
    margin-block-end: 14px;
  }
  .load-error > :deep(svg),
  .empty-error > :deep(svg) {
    flex: none;
    color: var(--danger);
  }
  .load-error span,
  .empty-error span {
    flex: 1;
  }
  .empty {
    margin: 0;
    padding: 28px 22px;
    color: var(--muted);
    text-align: center;
  }
  .card-foot {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px 12px;
    padding: 11px 22px;
    border-block-start: 1px solid var(--line);
    border-radius: 0 0 var(--radius) var(--radius);
    background: var(--subtle);
    color: var(--muted);
    font-size: var(--text-small);
  }
  .card-foot :deep(.song-pagination) {
    padding: 0;
    border: 0;
  }
  /* 窄屏：每个账号一块，贡献接在名字下面，⋯ 仍在右边 */
  @media (max-width: 640px) {
    .card-head {
      flex-wrap: wrap;
      gap: 0 12px;
      padding-inline: 14px;
    }
    .card-title {
      display: none;
    }
    .role-tabs {
      flex: 1;
      min-block-size: 44px;
    }
    .role-tab {
      padding-inline: 8px;
    }
    .toolbar {
      padding: 8px 12px;
    }
    .search {
      max-inline-size: none;
    }
    .sort > span {
      display: none;
    }
    .list-head {
      display: none;
    }
    .user-row {
      grid-template-columns: minmax(0, 1fr) 36px;
      gap: 3px 10px;
      padding-inline: 14px 10px;
    }
    /* 名字、贡献、注册日期各一行 */
    .account {
      display: contents;
    }
    .name-line {
      grid-row: 1;
    }
    .bili-line {
      grid-row: 2;
    }
    .contribution {
      display: block;
      grid-row: 3;
      color: var(--muted);
      font-size: 12px;
    }
    .changes {
      color: inherit;
      font-size: inherit;
      font-weight: 400;
    }
    .made::before {
      content: " · ";
    }
    .joined {
      grid-row: 4;
    }
    .user-row.off .name-line,
    .user-row.off .bili-line,
    .user-row.off .joined {
      opacity: 0.56;
    }
    .more {
      grid-column: 2;
      grid-row: 1 / span 4;
    }
    .sk-user-made {
      display: none;
    }
    .card-foot {
      padding-inline: 14px;
    }
  }
}
</style>
