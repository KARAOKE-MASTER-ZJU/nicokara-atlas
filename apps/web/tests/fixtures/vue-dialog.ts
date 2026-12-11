import { createApp, h, ref } from "vue";
import AppDialog from "../../src/components/ui/AppDialog.vue";
import ConfirmDialog from "../../src/components/ui/ConfirmDialog.vue";
import "../../src/styles/index.css";

createApp({
  setup() {
    const open = ref(false),
      confirm = ref(false),
      dirty = ref(false),
      pending = ref(false);
    const decision = ref("");
    return () =>
      h("main", [
        h(
          "button",
          {
            onClick: () => {
              open.value = true;
            },
          },
          "打开普通弹窗",
        ),
        h(
          "button",
          {
            onClick: () => {
              confirm.value = true;
            },
          },
          "打开删除确认",
        ),
        h("output", decision.value),
        h(
          AppDialog,
          {
            modelValue: open.value,
            "onUpdate:modelValue": (value) => {
              open.value = value;
            },
            title: "编辑面板",
            dirty: dirty.value,
            pending: pending.value,
          },
          {
            default: () => [
              h("label", [
                "草稿",
                h("input", {
                  onInput: (event: Event) => {
                    dirty.value = Boolean(
                      (event.target as HTMLInputElement).value,
                    );
                  },
                }),
              ]),
              h(
                "button",
                {
                  onClick: () => {
                    pending.value = !pending.value;
                  },
                },
                pending.value ? "结束提交" : "开始提交",
              ),
            ],
          },
        ),
        h(ConfirmDialog, {
          modelValue: confirm.value,
          "onUpdate:modelValue": (value) => {
            confirm.value = value;
          },
          title: "删除确认",
          message: "是否删除所选内容？",
          cancelText: "取消",
          confirmText: "删除",
          onDecision: (value) => {
            decision.value = value ? "已删除" : "已取消";
            confirm.value = false;
          },
        }),
      ]);
  },
}).mount("#root");
