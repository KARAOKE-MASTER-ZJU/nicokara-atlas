<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from "vue";
import AppDialog from "@/components/ui/AppDialog.vue";
import AtlasIcon from "@/components/ui/AtlasIcon.vue";
import FormField from "@/components/ui/FormField.vue";
import StatusMessage from "@/components/ui/StatusMessage.vue";
import { useNotice } from "@/composables/notice.ts";
import {
  requestBilibiliChallenge,
  verifyBilibiliBinding,
} from "@/services/api/account-client.ts";
import { ApiError, errorMessage } from "@/services/api/http.ts";
import { useAccountStore } from "./account-store.ts";

export interface BindDialogOptions {
  rebind?: boolean;
  hint?: string;
  continueLabel?: string;
  onDone?: () => void;
}

type Step = "input" | "verify" | "level" | "expired" | "success";

const MAX_BIGINT = 9223372036854775807n;
const BILIBILI_SPACE_URL = "https://space.bilibili.com/";
const BILIBILI_SIGN_URL = "https://account.bilibili.com/account/setting";

// 接受纯数字 UID 或个人空间链接（space.bilibili.com/数字、m.bilibili.com/space/数字）
function parseBilibiliMid(raw: string): string | null {
  const text = raw.trim();
  if (!text) return null;
  let mid: string | null = null;
  if (/^[1-9]\d{0,18}$/.test(text)) mid = text;
  else {
    const match = text.match(
      /^(?:https?:\/\/)?(?:www\.)?(?:space\.bilibili\.com\/|m\.bilibili\.com\/space\/)([1-9]\d{0,18})(?:[/?#].*)?$/i,
    );
    if (match) mid = match[1] ?? null;
  }
  if (!mid || BigInt(mid) > MAX_BIGINT) return null;
  return mid;
}

const account = useAccountStore();
const notify = useNotice();

const open = ref(false);
const step = ref<Step>("input");
const options = ref<BindDialogOptions>({});
const inputText = ref("");
const targetMid = ref("");
const code = ref("");
const bound = ref<{ mid: string; name: string | null } | null>(null);
const busy = ref(false);
const errorText = ref("");
const copied = ref(false);
let copyTimer: ReturnType<typeof setTimeout> | undefined;

onBeforeUnmount(() => clearTimeout(copyTimer));

const title = computed(() =>
  options.value.rebind ? "换绑 B 站" : "绑定 B 站",
);
const formAction = computed(() =>
  step.value === "input" || step.value === "verify"
    ? "/api/users/bilibili"
    : undefined,
);
const dirty = computed(
  () =>
    step.value === "verify" ||
    (step.value === "input" && inputText.value.trim().length > 0),
);
const blank = computed(() => !inputText.value.trim());

function clearCopy() {
  clearTimeout(copyTimer);
  copied.value = false;
}

function show(next: BindDialogOptions = {}) {
  // 弹窗已打开时不重置用户正在进行的验证码，仅更新后续回调（如有）
  if (open.value) {
    if (next.onDone && !options.value.onDone)
      options.value = { ...options.value, ...next };
    return;
  }
  options.value = next;
  step.value = "input";
  inputText.value = "";
  targetMid.value = "";
  code.value = "";
  bound.value = null;
  busy.value = false;
  errorText.value = "";
  clearCopy();
  open.value = true;
}

function close() {
  clearCopy();
  open.value = false;
  busy.value = false;
  errorText.value = "";
}

function backToInput() {
  if (busy.value) return;
  clearCopy();
  inputText.value = targetMid.value || inputText.value;
  errorText.value = "";
  step.value = "input";
}

async function fetchChallenge(mid: string) {
  if (busy.value) return;
  busy.value = true;
  errorText.value = "";
  clearCopy();
  try {
    const result = await requestBilibiliChallenge(mid);
    targetMid.value = mid;
    code.value = result.code;
    step.value = "verify";
  } catch (error) {
    errorText.value = errorMessage(error);
    if (
      error instanceof ApiError &&
      (error.code === "BILIBILI_TAKEN" || error.code === "BILIBILI_BLOCKED")
    ) {
      inputText.value = mid;
      step.value = "input";
    }
  } finally {
    busy.value = false;
  }
}

async function verify() {
  if (busy.value) return;
  busy.value = true;
  errorText.value = "";
  try {
    const result = await verifyBilibiliBinding();
    const mid = result.bilibiliMid ?? targetMid.value;
    account.applyBilibiliBinding(mid, result.bilibiliName);
    bound.value = { mid, name: result.bilibiliName };
    step.value = "success";
    const label = result.bilibiliName
      ? `${result.bilibiliName}（UID ${mid}）`
      : `UID ${mid}`;
    notify((options.value.rebind ? "已换绑 B 站：" : "已绑定 B 站：") + label);
  } catch (error) {
    errorText.value = errorMessage(error);
    if (error instanceof ApiError) {
      if (error.code === "BILIBILI_LEVEL") {
        step.value = "level";
      } else if (error.code === "BILIBILI_NO_CHALLENGE") {
        step.value = "expired";
      } else if (
        error.code === "BILIBILI_TAKEN" ||
        error.code === "BILIBILI_BLOCKED" ||
        error.code === "BILIBILI_UID_NOT_FOUND"
      ) {
        inputText.value = targetMid.value;
        step.value = "input";
      }
    }
  } finally {
    busy.value = false;
  }
}

async function submit() {
  if (busy.value) return;
  if (step.value === "input") {
    const mid = parseBilibiliMid(inputText.value);
    if (!mid) {
      errorText.value = "请输入有效的 B 站 UID 或个人空间链接";
      return;
    }
    await fetchChallenge(mid);
  } else if (step.value === "verify") {
    await verify();
  }
}

async function copyCode() {
  if (!code.value) return;
  try {
    await navigator.clipboard.writeText(code.value);
    copied.value = true;
    clearTimeout(copyTimer);
    copyTimer = setTimeout(() => {
      copied.value = false;
    }, 1600);
  } catch {
    notify("复制失败，请手动复制", "error");
  }
}

function finish() {
  const after = options.value.onDone;
  close();
  after?.();
}

defineExpose({ open: show, close });
</script>

<template>
  <AppDialog
    v-if="open"
    v-model="open"
    :title="title"
    :form-action="formAction"
    :focus="step === 'input' ? 'body' : undefined"
    :pending="busy"
    :dirty="dirty"
    data-bilibili-bind-dialog
    @submit="submit"
    @dismiss="close"
  >
    <template v-if="step === 'input'">
      <p v-if="options.hint" class="dialog-hint" data-bind-hint>
        {{ options.hint }}
      </p>
      <div class="uid-field">
        <FormField
          v-model="inputText"
          label="B 站 UID"
          name="bilibiliMid"
          placeholder="UID 或个人空间链接"
          autocomplete="off"
          spellcheck="false"
          autocorrect="off"
          autocapitalize="none"
          autofocus
        />
        <p class="dialog-hint">
          <a
            class="bind-link"
            :href="BILIBILI_SPACE_URL"
            target="_blank"
            rel="noopener noreferrer"
            data-bind-space-link
            >打开我的 B 站空间<AtlasIcon name="external"
          /></a>
        </p>
      </div>
    </template>

    <template v-else-if="step === 'verify'">
      <div class="uid-summary">
        <span
          >B 站 UID：<strong>{{ targetMid }}</strong></span
        >
        <button
          type="button"
          class="text-button"
          data-bind-change-uid
          :disabled="busy"
          @click="backToInput"
        >
          更换
        </button>
      </div>
      <div class="code-box">
        <span class="code-value" data-bind-code>{{ code }}</span>
        <button type="button" data-bind-copy :disabled="busy" @click="copyCode">
          {{ copied ? "已复制" : "复制" }}
        </button>
      </div>
      <p class="dialog-hint">
        将验证码加入
        <a
          class="bind-link"
          :href="BILIBILI_SIGN_URL"
          target="_blank"
          rel="noopener noreferrer"
          data-bind-sign-link
          >B 站个人签名<AtlasIcon name="external" /></a
        >，保存后点击验证（15 分钟内有效）
      </p>
    </template>

    <template v-else-if="step === 'level'">
      <div class="uid-summary">
        <span
          >B 站 UID：<strong>{{ targetMid }}</strong></span
        >
      </div>
    </template>

    <template v-else-if="step === 'expired'">
      <div class="uid-summary">
        <span
          >B 站 UID：<strong>{{ targetMid }}</strong></span
        >
        <button
          type="button"
          class="text-button"
          data-bind-change-uid
          :disabled="busy"
          @click="backToInput"
        >
          更换
        </button>
      </div>
      <div class="code-box expired">
        <span class="code-value" data-bind-code>{{ code }}</span>
        <span class="expired-tag">已失效</span>
      </div>
    </template>

    <template v-else-if="step === 'success' && bound">
      <div class="success-card" data-bind-success>
        <span class="success-icon" aria-hidden="true">
          <AtlasIcon name="check" />
        </span>
        <div class="success-info">
          <span class="success-name">{{
            bound.name || "UID " + bound.mid
          }}</span>
          <span class="success-meta">UID {{ bound.mid }} · 已绑定</span>
        </div>
      </div>
      <p class="dialog-hint">
        现在可恢复原有
        <a
          class="bind-link"
          :href="BILIBILI_SIGN_URL"
          target="_blank"
          rel="noopener noreferrer"
          data-bind-sign-link
          >B 站签名<AtlasIcon name="external"
        /></a>
      </p>
    </template>

    <StatusMessage
      :text="errorText || (busy ? '正在处理…' : '')"
      :tone="errorText ? 'error' : 'muted'"
    />

    <template #actions>
      <button
        v-if="step === 'input'"
        type="submit"
        data-bind-challenge
        :disabled="busy || blank"
      >
        获取验证码
      </button>
      <button
        v-else-if="step === 'verify'"
        type="submit"
        data-bind-verify
        :disabled="busy"
      >
        验证
      </button>
      <button
        v-else-if="step === 'level'"
        type="button"
        class="primary-button"
        data-bind-change-uid
        :disabled="busy"
        @click="backToInput"
      >
        换个 UID
      </button>
      <button
        v-else-if="step === 'expired'"
        type="button"
        class="primary-button"
        data-bind-retry-challenge
        :disabled="busy"
        @click="fetchChallenge(targetMid)"
      >
        重新获取验证码
      </button>
      <button
        v-else-if="step === 'success'"
        type="button"
        class="primary-button"
        data-bind-done
        @click="finish"
      >
        {{ options.continueLabel || "完成" }}
      </button>
    </template>
  </AppDialog>
</template>

<style scoped>
@layer components {
  .uid-field {
    display: grid;
    gap: 8px;
  }
  .bind-link {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    color: var(--accent);
    text-decoration: underline;
    text-underline-offset: 2px;
    text-decoration-color: color-mix(in srgb, var(--accent) 45%, transparent);
    vertical-align: baseline;
  }
  .bind-link:hover {
    color: var(--accent-hover);
    text-decoration-color: currentColor;
  }
  .bind-link :deep(svg) {
    inline-size: 13px;
    block-size: 13px;
    flex: none;
  }
  @media (prefers-reduced-motion: no-preference) {
    .bind-link {
      transition:
        color 150ms var(--ease-out),
        text-decoration-color 150ms var(--ease-out);
    }
  }
  .uid-summary {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    font-size: var(--text-small);
    color: var(--secondary);
  }
  .uid-summary strong {
    color: var(--ink);
    font-weight: 600;
  }
  .uid-summary .text-button {
    min-block-size: 28px;
    padding-inline: 4px;
  }
  .code-box {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 12px 14px;
    border: 1px solid var(--line);
    border-radius: var(--control-radius);
    background: var(--subtle);
  }
  .code-value {
    font-family:
      ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 1.125rem;
    font-weight: 700;
    letter-spacing: 0.04em;
    color: var(--ink);
    user-select: all;
  }
  .code-box.expired .code-value {
    color: var(--muted);
    text-decoration: line-through;
  }
  .expired-tag {
    font-size: 12px;
    color: var(--muted);
    white-space: nowrap;
  }
  .success-card {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 12px 14px;
    border: 1px solid color-mix(in srgb, var(--success) 25%, var(--surface));
    border-radius: var(--control-radius);
    background: color-mix(in srgb, var(--success) 8%, var(--surface));
  }
  .success-icon {
    display: grid;
    place-items: center;
    flex: none;
    inline-size: 28px;
    block-size: 28px;
    border-radius: 50%;
    background: var(--success);
    color: var(--on-accent);
  }
  .success-info {
    display: grid;
    gap: 2px;
    min-inline-size: 0;
  }
  .success-name {
    font-weight: 600;
    color: var(--ink);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .success-meta {
    font-size: var(--text-small);
    color: var(--success);
  }
}
</style>
