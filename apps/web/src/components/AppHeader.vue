<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";
import AtlasIcon from "@/components/ui/AtlasIcon.vue";

defineProps<{
  skin: "pink" | "blue";
  viewerName: string;
  viewerAdmin?: boolean;
  view:
    | "library"
    | "favorites"
    | "status"
    | "review"
    | "subscriptions"
    | "import"
    | "users";
  // 登录后才有审核页；数字为待入库、待审核与被报错的资源数
  reviewCount?: number | null;
  // 连着服务端时才有状态页
  showStatus?: boolean;
  room?: string;
  editing: boolean;
  editBusy: boolean;
  canAdd?: boolean;
}>();
const emit = defineEmits<{
  setSkin: [value: "pink" | "blue"];
  navigate: [
    view:
      | "library"
      | "favorites"
      | "status"
      | "review"
      | "subscriptions"
      | "import"
      | "users",
  ];
  account: [];
  ktv: [];
  edit: [];
  add: [];
}>();

// 窄屏：账号与皮肤收进右上角的菜单；宽屏菜单按钮不显示，两者照常排在工具栏里
const menuOpen = ref(false);
const closeMenu = () => (menuOpen.value = false);
const onKey = (event: KeyboardEvent) => event.key === "Escape" && closeMenu();
onMounted(() => {
  document.addEventListener("click", closeMenu);
  document.addEventListener("keydown", onKey);
});
onBeforeUnmount(() => {
  document.removeEventListener("click", closeMenu);
  document.removeEventListener("keydown", onKey);
});
</script>

<template>
  <header class="topbar">
    <div class="topbar-inner atlas-frame">
      <button
        type="button"
        class="brand"
        data-page="library"
        @click="emit('navigate', 'library')"
      >
        <span class="brand-mark" aria-hidden="true">N</span
        ><strong>NICOKARA ATLAS</strong>
      </button>
      <nav class="primary-nav" aria-label="主要导航">
        <button
          type="button"
          data-page="library"
          :aria-current="view === 'library' ? 'page' : undefined"
          @click="emit('navigate', 'library')"
        >
          曲库
        </button>
        <button
          type="button"
          data-page="favorites"
          :aria-current="view === 'favorites' ? 'page' : undefined"
          @click="emit('navigate', 'favorites')"
        >
          收藏
        </button>
        <button
          v-if="showStatus"
          type="button"
          data-page="status"
          :aria-current="view === 'status' ? 'page' : undefined"
          @click="emit('navigate', 'status')"
        >
          状态
        </button>
        <button
          v-if="reviewCount != null"
          type="button"
          data-page="review"
          :aria-current="view === 'review' ? 'page' : undefined"
          @click="emit('navigate', 'review')"
        >
          审核<span v-if="reviewCount" class="nav-count">{{
            reviewCount
          }}</span>
        </button>
        <button
          v-if="reviewCount != null && viewerAdmin"
          type="button"
          data-page="subscriptions"
          :aria-current="view === 'subscriptions' ? 'page' : undefined"
          @click="emit('navigate', 'subscriptions')"
        >
          订阅
        </button>
        <button
          v-if="reviewCount != null && viewerAdmin"
          type="button"
          data-page="import"
          :aria-current="view === 'import' ? 'page' : undefined"
          @click="emit('navigate', 'import')"
        >
          导入
        </button>
        <button
          v-if="reviewCount != null && viewerAdmin"
          type="button"
          data-page="users"
          :aria-current="view === 'users' ? 'page' : undefined"
          @click="emit('navigate', 'users')"
        >
          用户
        </button>
      </nav>
      <div class="topbar-tools">
        <button
          v-if="canAdd && !editing"
          type="button"
          data-add-resources
          title="添加资源或新建歌曲"
          @click="emit('add')"
        >
          <AtlasIcon name="plus" class="tool-icon" /><span class="tool-text"
            >添加</span
          >
        </button>
        <button
          type="button"
          data-edit-mode
          :aria-pressed="editing"
          :disabled="editBusy"
          :title="editing ? '退出编辑' : '编辑'"
          @click="emit('edit')"
        >
          <AtlasIcon name="edit" class="tool-icon" /><span class="tool-text">{{
            editing ? "退出编辑" : "编辑"
          }}</span>
        </button>
        <button
          type="button"
          class="ktv-control"
          data-ktv-room
          :aria-label="room ? '已连接 KTV 房间 ' + room : '连接 KTV 房间'"
          :title="room ? 'KTV 房间 ' + room : '连接 KTV 房间'"
          @click="emit('ktv')"
        >
          <span
            class="ktv-dot"
            :class="{ online: room }"
            aria-hidden="true"
          ></span
          ><span
            >KTV<span v-if="room" class="ktv-room"> {{ room }}</span></span
          >
        </button>
        <button
          type="button"
          class="menu-toggle"
          data-header-menu
          aria-label="账号与皮肤"
          :aria-expanded="menuOpen"
          @click.stop="menuOpen = !menuOpen"
        >
          <AtlasIcon name="menu" />
        </button>
        <div class="menu-panel" :data-open="menuOpen || undefined" @click.stop>
          <button
            type="button"
            class="account-button"
            data-account
            :title="viewerName || '登录'"
            :data-role="viewerName ? (viewerAdmin ? 'admin' : 'user') : 'guest'"
            @click="
              closeMenu();
              emit('account');
            "
          >
            <!-- 窄屏菜单里是一整行：头像、用户名与说明、右箭头；宽屏只显示用户名 -->
            <span class="avatar" aria-hidden="true"
              ><AtlasIcon :name="viewerName ? 'user' : 'log-in'"
            /></span>
            <span class="account-text">
              <span class="account-name"
                >{{ viewerName || "登录"
                }}<span v-if="!viewerName" class="menu-only">账号</span></span
              >
              <span class="account-sub menu-only">{{
                viewerName
                  ? viewerAdmin
                    ? "管理员 · 账号管理"
                    : "账号设置"
                  : "同步收藏与偏好"
              }}</span>
            </span>
            <AtlasIcon name="chevron-right" class="chev" />
          </button>
          <div class="skin-section">
            <span class="skin-label menu-only">外观皮肤</span>
            <div class="skin-switch" role="group" aria-label="皮肤">
              <button
                type="button"
                data-set-skin="pink"
                :aria-pressed="skin === 'pink'"
                @click="emit('setSkin', 'pink')"
              >
                <span class="skin-dot" data-skin="pink"></span>樱粉
              </button>
              <button
                type="button"
                data-set-skin="blue"
                :aria-pressed="skin === 'blue'"
                @click="emit('setSkin', 'blue')"
              >
                <span class="skin-dot" data-skin="blue"></span>蔚蓝
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  </header>
</template>

<style scoped>
.nav-count {
  margin-inline-start: 5px;
  padding: 0 6px;
  border-radius: 999px;
  background: var(--accent);
  color: var(--on-accent);
  font-size: 0.75rem;
  line-height: 1.5;
}
@layer components {
  .topbar {
    position: sticky;
    inset-block-start: 0;
    z-index: 10;
    border-block-end: 1px solid var(--line);
    background: color-mix(in srgb, var(--surface) 95%, transparent);
    backdrop-filter: blur(10px);
  }
  .topbar-inner {
    min-block-size: var(--topbar-height);
    display: flex;
    align-items: center;
    gap: 16px;
  }
  .brand {
    display: inline-flex;
    align-items: center;
    flex: none;
    gap: 10px;
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--ink);
    white-space: nowrap;
    font-size: 1rem;
    font-weight: 700;
    letter-spacing: -0.02em;
  }
  .brand:hover:not(:disabled) {
    background: transparent;
  }
  .brand-mark {
    display: grid;
    place-items: center;
    inline-size: 24px;
    block-size: 24px;
    border-radius: var(--control-radius);
    background: var(--accent);
    color: var(--on-accent);
    font-size: var(--text-small);
    font-weight: 800;
  }
  .primary-nav {
    display: flex;
    align-items: stretch;
    gap: 4px;
    min-block-size: var(--topbar-height);
    margin-inline-start: 12px;
  }
  .primary-nav > button {
    display: block;
    position: relative;
    flex: none;
    white-space: nowrap;
    border: 0;
    background: transparent;
    border-radius: 0;
    padding-inline: 14px;
  }
  .primary-nav > button:focus-visible {
    outline-offset: -3px;
  }
  .primary-nav > button {
    font-size: var(--text-body);
  }
  .primary-nav > button:hover {
    background: transparent;
  }
  .primary-nav > button[aria-current="page"] {
    color: var(--accent);
    font-weight: 600;
  }
  .primary-nav > button[aria-current="page"]::after {
    content: "";
    position: absolute;
    inset: auto 12px 0;
    block-size: 2px;
    border-radius: 2px 2px 0 0;
    background: currentColor;
  }

  .topbar-tools {
    display: flex;
    justify-content: end;
    gap: 8px;
    min-inline-size: 0;
    margin-inline-start: auto;
  }
  .topbar-tools {
    position: relative;
    align-items: center;
  }
  .tool-icon,
  .menu-toggle {
    display: none;
  }
  .menu-panel {
    display: contents;
  }
  .skin-section {
    display: contents;
  }
  .skin-section > .skin-switch {
    margin-inline-start: 8px;
  }
  .menu-only,
  .avatar,
  .account-sub,
  .chev,
  .skin-dot {
    display: none;
  }
  .topbar-tools > button,
  .menu-panel > .account-button {
    padding-inline: 12px;
    border-radius: 8px;
    white-space: nowrap;
  }
  .topbar-tools > button:hover:not(:disabled),
  .menu-panel > .account-button:hover:not(:disabled) {
    border-color: var(--field-line);
    background: var(--subtle);
  }
  .topbar-tools .account-button {
    max-inline-size: 110px;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .topbar-tools > [aria-pressed="true"] {
    border-color: var(--accent-border);
    background: var(--accent-soft);
    color: var(--accent);
    font-weight: 600;
  }
  .topbar-tools .ktv-control {
    display: flex;
    align-items: center;
    gap: 5px;
    max-inline-size: 140px;
  }
  .topbar-tools .ktv-control > span:last-child {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .ktv-dot {
    inline-size: 7px;
    block-size: 7px;
    flex: none;
    border-radius: 50%;
    background: var(--muted);
  }
  .ktv-dot.online {
    background: var(--success);
  }
  .skin-switch {
    display: inline-flex;
    flex: none;
    gap: 2px;
    padding: 3px;
    border: 1px solid var(--line);
    border-radius: var(--control-radius);
    background: var(--subtle);
  }
  .skin-switch > button {
    min-block-size: 28px;
    padding-block: 3px;
    border-color: transparent;
    background: transparent;
    white-space: nowrap;
  }
  .skin-switch {
    border-radius: 8px;
    gap: 0;
  }
  .skin-switch > button {
    padding: 4px 10px;
  }
  .skin-switch > button[aria-pressed="true"] {
    background: var(--surface);
    color: var(--ink);
    font-weight: 600;
    box-shadow: 0 1px 2px rgb(16 24 40 / 0.08);
  }

  /* 窄屏两行：第一行品牌与图标工具（添加、编辑、KTV、菜单），第二行主导航独占整行 */
  @media (max-width: 960px) {
    .topbar-inner {
      display: grid;
      grid-template-columns: auto minmax(0, 1fr);
      grid-template-rows: 43px 40px;
      gap: 0 8px;
      padding-inline: 14px;
    }
    .brand {
      grid-column: 1;
      grid-row: 1;
      font-size: var(--text-title);
    }
    .topbar-inner::after {
      content: "";
      grid-row: 2;
      grid-column: 1 / -1;
      align-self: start;
      border-block-start: 1px solid var(--line);
      pointer-events: none;
    }
    .primary-nav {
      grid-column: 1 / -1;
      grid-row: 2;
      align-self: stretch;
      min-block-size: 0;
      margin-inline-start: 0;
      gap: 0;
      overflow-x: auto;
      scrollbar-width: none;
    }
    .primary-nav > button {
      flex: 1 0 auto;
      padding-inline: 8px;
    }
    .primary-nav > button[aria-current="page"]::after {
      inset-inline: 8px;
    }
    .topbar-tools {
      grid-column: 2;
      grid-row: 1;
      gap: 6px;
      margin: 0;
    }
    .topbar-tools > button {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 5px;
      min-inline-size: 32px;
      min-block-size: 32px;
      padding-inline: 8px;
    }
    .tool-icon,
    .menu-toggle {
      display: inline-flex;
    }
    .tool-icon {
      inline-size: 16px;
      block-size: 16px;
    }
    .tool-text,
    .ktv-room {
      position: absolute;
      inline-size: 1px;
      block-size: 1px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
    }
    .menu-toggle :deep(svg) {
      inline-size: 17px;
      block-size: 17px;
    }
    .menu-panel {
      display: none;
    }
    /* 菜单：上面一整行账号（头像、名字与说明、右箭头），细线下面是皮肤切换 */
    .menu-panel[data-open] {
      position: absolute;
      inset-block-start: calc(100% + 6px);
      inset-inline-end: 0;
      z-index: 20;
      display: block;
      inline-size: 208px;
      overflow: hidden;
      border: 1px solid var(--line);
      border-radius: 12px;
      background: var(--surface);
      box-shadow:
        0 14px 36px rgb(16 24 40 / 0.14),
        0 2px 6px rgb(16 24 40 / 0.05);
    }
    .menu-panel > .account-button {
      display: flex;
      align-items: center;
      gap: 10px;
      inline-size: calc(100% - 12px);
      max-inline-size: none;
      margin: 6px;
      padding: 8px 9px;
      border: 0;
      border-radius: 8px;
      background: transparent;
      text-align: start;
    }
    .menu-panel > .account-button:hover:not(:disabled) {
      border: 0;
      background: var(--subtle);
    }
    .menu-panel .menu-only {
      display: inline;
    }
    .avatar {
      display: inline-grid;
      flex: none;
      place-items: center;
      inline-size: 30px;
      block-size: 30px;
      border-radius: 50%;
      background: var(--subtle);
      color: var(--secondary);
    }
    .account-button[data-role="admin"] .avatar {
      color: var(--accent);
    }
    .account-button[data-role="guest"] .avatar {
      border: 1px dashed var(--line);
      background: transparent;
    }
    .avatar :deep(svg) {
      inline-size: 15px;
      block-size: 15px;
    }
    .account-text {
      display: grid;
      flex: 1;
      gap: 1px;
      min-inline-size: 0;
    }
    .account-name {
      overflow: hidden;
      color: var(--ink);
      font-weight: 600;
      line-height: 1.3;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .menu-panel .account-sub {
      display: block;
      color: var(--muted);
      font-size: 0.72rem;
      line-height: 1.25;
    }
    .chev {
      display: inline-flex;
      flex: none;
      inline-size: 15px;
      block-size: 15px;
      color: var(--muted);
    }
    .skin-section {
      display: grid;
      gap: 7px;
      padding: 10px 12px 12px;
      border-block-start: 1px solid var(--line);
    }
    .skin-label {
      padding-inline-start: 2px;
      color: var(--muted);
      font-size: 0.72rem;
      font-weight: 500;
    }
    .skin-section > .skin-switch {
      display: grid;
      grid-template-columns: 1fr 1fr;
      margin: 0;
    }
    .skin-section > .skin-switch > button {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
    }
    /* 色点固定是两套皮肤各自的主题色，不随当前皮肤变 */
    .skin-dot {
      display: inline-block;
      inline-size: 7px;
      block-size: 7px;
      border-radius: 50%;
      background: #cc2b67;
    }
    .skin-dot[data-skin="blue"] {
      background: #1b6cb5;
    }
    .menu-toggle[aria-expanded="true"] {
      background: var(--subtle);
    }
  }
  @media (forced-colors: active) {
    .skin-switch > button[aria-pressed="true"] {
      border-color: Highlight;
    }
  }
}
</style>
