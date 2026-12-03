<script setup lang="ts">
import { computed, ref, useId } from "vue";
import { candidates, resolve } from "@atlas/shared/rules/import-review";
import AppDialog from "@/components/ui/AppDialog.vue";
import StatusMessage from "@/components/ui/StatusMessage.vue";
import { performerCredits } from "@/domain/catalog/credits.ts";
import type { Song } from "@/domain/catalog/model.ts";
import { draftFrom } from "@/domain/library/document.ts";
import { saveVersion } from "@/services/storage/catalog-history.ts";
import { errorMessage } from "@/services/api/http.ts";
import { useAccountStore } from "@/features/account/account-store.ts";
import { useFavoritesStore } from "@/features/favorites/favorites-store.ts";
import { useCatalogStore } from "@/features/catalog/catalog-store.ts";
import { useEditingStore } from "@/features/editing/editing-store.ts";

const account = useAccountStore(),
  favorites = useFavoritesStore(),
  catalog = useCatalogStore(),
  edit = useEditingStore();
const open = ref(false),
  busy = ref(false),
  error = ref("");
const rootId = useId();
const pending = computed(() =>
  catalog.saved.tracks.filter(
    (song) => song.importReview?.status === "pending",
  ),
);
const cards = computed(() =>
  pending.value.map((song) => ({
    song,
    choices: candidates(catalog.saved, song),
  })),
);
function describe(song: Song) {
  const versions = catalog.index.versionsBySong.get(song.id) ?? [],
    tags = catalog.index.tags;
  const credits = performerCredits(song, versions, tags);
  const projects = song.tagIds
    .flatMap((id) =>
      tags.get(id)?.category === "企划" ? [tags.get(id)?.name] : [],
    )
    .join(" / ");
  const resources = versions.reduce(
    (sum, version) =>
      sum + (catalog.index.resourcesByVersion.get(version.id)?.length ?? 0),
    0,
  );
  return [projects, credits.full || "演唱者未添加", resources + " 个资源"]
    .filter(Boolean)
    .join(" · ");
}

function show() {
  if (!account.profile || edit.active) return;
  error.value = "";
  open.value = true;
}

async function review(id: string, target?: string) {
  const owner = account.profile?.username;
  if (!owner || busy.value || edit.active) return;
  busy.value = true;
  error.value = "";
  try {
    const previousFavorites = await favorites.favoritesForSnapshot(owner);
    const previous = catalog.saved,
      next = draftFrom(previous);
    const result = resolve(next, id, target);
    const ids = [
      ...new Set(
        previousFavorites.map((favorite) =>
          target && favorite === id ? result.id : favorite,
        ),
      ),
    ];
    const moved =
      ids.length !== previousFavorites.length ||
      ids.some((favorite, i) => previousFavorites[i] !== favorite);
    await saveVersion("同名歌曲核对前备份", previous, previousFavorites, owner);
    if (account.profile?.username !== owner)
      throw new Error("账号已更换，请重新核对");
    const replacement = moved ? { owner, ids } : undefined;
    await catalog.saveLocal(next, replacement, previous);
    if (replacement) favorites.installLocalFavorites(replacement);
  } catch (failure) {
    error.value = errorMessage(failure);
  } finally {
    busy.value = false;
  }
}
defineExpose({ show });
</script>

<template>
  <AppDialog
    v-if="open"
    v-model="open"
    wide
    :pending="busy"
    :title="
      pending.length
        ? '同名歌曲核对 · ' + pending.length.toLocaleString('zh-CN') + ' 首'
        : '同名歌曲核对'
    "
  >
    <template v-if="pending.length">
      <p>
        新导入的歌曲与曲库已有曲目重名，请确认是否为同一首歌。合并会保留双方原唱与全部资源。
      </p>
      <article
        v-for="({ song, choices }, index) in cards"
        :key="song.id"
        class="import-review-item"
        :aria-labelledby="rootId + '-' + index"
      >
        <header class="import-review-source">
          <span class="import-review-origin">新导入</span>
          <div class="import-review-song">
            <h3 :id="rootId + '-' + index">{{ song.title }}</h3>
            <p class="import-review-meta">{{ describe(song) }}</p>
          </div>
        </header>
        <section class="import-review-candidates">
          <h4>曲库已有同名歌曲</h4>
          <ul
            v-if="choices.length"
            class="import-review-candidate-list"
            role="list"
          >
            <li
              v-for="(choice, i) in choices"
              :key="choice.id"
              class="import-review-candidate"
            >
              <div
                :id="rootId + '-' + index + '-choice-' + i"
                class="import-review-song"
              >
                <strong>{{ choice.title }}</strong>
                <p class="import-review-meta">{{ describe(choice) }}</p>
              </div>
              <button
                type="button"
                class="primary-button"
                :aria-describedby="rootId + '-' + index + '-choice-' + i"
                :disabled="busy || choice.importReview?.status === 'pending'"
                :data-review-source="song.id"
                :data-review-target="choice.id"
                @click="review(song.id, choice.id)"
              >
                {{
                  choice.importReview?.status === "pending"
                    ? "待先独立保留"
                    : "合并到这首"
                }}
              </button>
            </li>
          </ul>
          <p v-else class="dialog-hint">没有可合并的同名曲目。</p>
        </section>
        <footer class="import-review-actions">
          <p class="dialog-hint">不是同一首歌？</p>
          <button
            type="button"
            :disabled="busy"
            :data-review-source="song.id"
            @click="review(song.id)"
          >
            保留为独立歌曲
          </button>
        </footer>
      </article>
    </template>
    <p v-else>全部同名歌曲已处理。</p>
    <StatusMessage :text="error" tone="error" />
    <template #actions="{ dismiss }"
      ><button
        type="button"
        data-review-close
        :disabled="busy"
        @click="dismiss"
      >
        关闭
      </button></template
    >
  </AppDialog>
</template>

<style scoped>
@layer components {
  .import-review-item {
    container: import-review / inline-size;
    border: 1px solid var(--line);
    border-radius: 8px;
    overflow: hidden;
  }
  :is(
    .import-review-source,
    .import-review-candidates,
    .import-review-actions
  ) {
    padding: 12px 14px;
  }
  .import-review-source {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    align-items: start;
    gap: 10px;
    background: var(--subtle);
    border-block-end: 1px solid var(--line);
  }
  .import-review-origin {
    padding: 2px 7px;
    border-radius: 4px;
    background: var(--accent-soft);
    color: var(--accent);
    font-size: var(--text-small);
    font-weight: 600;
  }
  .import-review-song {
    min-inline-size: 0;
  }
  .import-review-song :is(h3, strong) {
    font-size: var(--text-title);
    font-weight: 600;
  }
  .import-review-item .import-review-meta {
    margin-block-start: 2px;
    color: var(--muted);
    font-size: var(--text-small);
  }
  .import-review-candidates h4 {
    margin: 0 0 8px;
    color: var(--secondary);
    font-size: var(--text-small);
    font-weight: 600;
  }
  .import-review-candidate-list {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .import-review-candidate {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    gap: 8px 14px;
  }
  .import-review-candidate + .import-review-candidate {
    margin-block-start: 10px;
    padding-block-start: 10px;
    border-block-start: 1px solid var(--line);
  }
  .import-review-candidate .primary-button:disabled {
    border-color: var(--line);
    background: var(--subtle);
    color: var(--muted);
    opacity: 1;
  }
  .import-review-actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 14px;
    border-block-start: 1px solid var(--line);
  }
  .import-review-actions button {
    margin-inline-start: auto;
  }
  @container import-review (max-width: 21rem) {
    .import-review-candidate {
      grid-template-columns: minmax(0, 1fr);
    }
    .import-review-candidate button {
      justify-self: end;
    }
  }
}
</style>
