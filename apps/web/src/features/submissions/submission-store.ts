import { defineStore } from "pinia";
import { shallowRef } from "vue";
import type { Resource, Song } from "@/domain/catalog/model.ts";

export interface CreateSongPrefill {
  readonly sourceName: string;
  readonly kindLabel: string;
  readonly ref: string;
  readonly title: string;
  readonly artists: readonly string[];
  readonly aliases: readonly string[];
  readonly categories: readonly (readonly string[])[];
  readonly note: string;
  readonly needArtists: boolean;
  readonly onCreated?: () => void | Promise<void>;
}

// 收录与报错弹窗的开关；弹窗挂在 App 上，任何地方都可以打开
export const useSubmissionStore = defineStore("submissions", () => {
  // song 存在时是「为这首歌找资源」，prefill 存在时是从企划核对项预填新建歌曲
  const adding = shallowRef<{
    song?: Song;
    prefill?: CreateSongPrefill;
  } | null>(null);
  const reporting = shallowRef<Resource | null>(null);
  return {
    adding,
    reporting,
    openAdd(song?: Song) {
      adding.value = song ? { song } : {};
    },
    openCreateSong(prefill: CreateSongPrefill) {
      adding.value = { prefill };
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
