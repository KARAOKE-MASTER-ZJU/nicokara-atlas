import { inject, onBeforeUnmount, provide, ref } from "vue";
import type { InjectionKey } from "vue";

export type NoticeTone = "default" | "error";
export type Notice = { text: string; tone: NoticeTone };
type Notify = (text: string, tone?: NoticeTone) => void;
const notifyKey: InjectionKey<Notify> = Symbol("notify");

// 提示停留时长（毫秒）；报错多留一会儿
const DURATION: Record<NoticeTone, number> = { default: 2500, error: 3500 };

/**
 * 全站底部提示：同一时间只显示一条，新的替换旧的；鼠标悬停时暂停倒计时
 */
export function provideNotice() {
  const notice = ref<Notice | null>(null);
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let remaining = 0;
  let startedAt = 0;
  const start = () => {
    clearTimeout(timeout);
    startedAt = Date.now();
    timeout = setTimeout(() => {
      notice.value = null;
    }, remaining);
  };
  const notify: Notify = (text, tone = "default") => {
    notice.value = { text, tone };
    remaining = DURATION[tone];
    start();
  };
  const pause = () => {
    if (!notice.value) return;
    clearTimeout(timeout);
    remaining = Math.max(remaining - (Date.now() - startedAt), 0);
  };
  const resume = () => {
    if (!notice.value) return;
    // 至少再留一秒，免得移开鼠标就立刻消失
    remaining = Math.max(remaining, 1000);
    start();
  };
  provide(notifyKey, notify);
  onBeforeUnmount(() => clearTimeout(timeout));
  return { notice, notify, pause, resume };
}

export function useNotice(): Notify {
  return inject(notifyKey) ?? (() => {});
}
