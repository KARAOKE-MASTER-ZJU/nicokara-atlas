import { inject, onBeforeUnmount, provide, ref } from "vue";
import type { InjectionKey } from "vue";

type Notify = (text: string) => void;
const notifyKey: InjectionKey<Notify> = Symbol("notify");

export function provideNotice() {
  const text = ref("");
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const notify: Notify = (message) => {
    text.value = message;
    clearTimeout(timeout);
    timeout = setTimeout(() => {
      text.value = "";
    }, 1800);
  };
  provide(notifyKey, notify);
  onBeforeUnmount(() => clearTimeout(timeout));
  return { text, notify };
}

export function useNotice(): Notify {
  return inject(notifyKey) ?? (() => {});
}
