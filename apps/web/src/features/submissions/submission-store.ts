import { defineStore } from "pinia";
import { shallowRef } from "vue";
import type { Resource, Song } from "@/domain/catalog/model.ts";

// 收录与报错弹窗的开关；弹窗挂在 App 上，任何地方都可以打开
export const useSubmissionStore = defineStore("submissions", () => {
  // song 存在时是「为这首歌找资源」
  const adding = shallowRef<{ song?: Song } | null>(null);
  const reporting = shallowRef<Resource | null>(null);
  return {
    adding,
    reporting,
    openAdd(song?: Song) {
      adding.value = song ? { song } : {};
    },
    openReport(resource: Resource) {
      reporting.value = resource;
    },
    close() {
      adding.value = null;
      reporting.value = null;
    },
  };
});
