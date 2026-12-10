// 全站样式先于组件载入，样式层的先后才和正式页面一致
import "../../src/styles/index.css";
import { createApp, h } from "vue";
import { createPinia } from "pinia";
import { provideNotice } from "../../src/composables/notice.ts";
import { useCatalogStore } from "../../src/features/catalog/catalog-store.ts";
import AddResourcesDialog from "../../src/features/submissions/AddResourcesDialog.vue";
import { useSubmissionStore } from "../../src/features/submissions/submission-store.ts";

createApp({
  setup() {
    const { notice } = provideNotice();
    const catalog = useCatalogStore(),
      submissions = useSubmissionStore();
    // 示例曲库：「其他歌曲」在已加载的曲库里搜
    void catalog.initialize(false);
    return () =>
      h("main", [
        h("button", { onClick: () => submissions.openAdd() }, "打开添加"),
        h("output", notice.value?.text ?? ""),
        submissions.adding ? h(AddResourcesDialog) : null,
      ]);
  },
})
  .use(createPinia())
  .mount("#root");
