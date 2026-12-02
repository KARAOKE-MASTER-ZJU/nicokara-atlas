import { defineStore } from "pinia";
import { computed, onScopeDispose, ref, shallowRef } from "vue";
import type { CatalogPick } from "../../domain/catalog/selection.ts";
import type {
  KtvCandidate,
  KtvChoice,
  KtvRoom,
  KtvSongInput,
} from "../../domain/ktv/requests.ts";
import {
  isResourceCheckFailure,
  ktvEligible,
  ktvSongTitle,
  parseKtvName,
  parseRoomId,
} from "../../domain/ktv/requests.ts";
import { preferredResource } from "../../domain/catalog/resources.ts";
import type { Resource } from "../../domain/catalog/model.ts";
import { ApiError, errorMessage } from "../../services/api/http.ts";
import {
  confirmBatch,
  connectKtv,
  readBatch,
  submitBatch,
  submitKtvSong,
} from "../../services/api/ktv-client.ts";
import type { KtvProgress } from "../../services/api/ktv-client.ts";
import {
  persistKtvBatch,
  persistKtvPending,
  persistKtvRoom,
  restoreKtvBatch,
  restoreKtvPending,
  restoreKtvRoom,
} from "../../services/storage/ktv-cache.ts";
import type { SavedBatch } from "../../services/storage/ktv-cache.ts";

type AskToSkip = (code?: string) => Promise<boolean>;

export const useKtvStore = defineStore("ktv", () => {
  const enabled = ref(false);
  const room = shallowRef<KtvRoom | null>(null);
  const batch = shallowRef<SavedBatch | null>(null);
  const retry = shallowRef<SavedBatch | null>(null);
  const message = ref("");
  const activeVideo = ref("");
  const rejected = shallowRef<ReadonlySet<string>>(new Set());
  const completedPicks = shallowRef<readonly CatalogPick[]>([]);
  const runningBatch = computed(() => batch.value !== null);
  const canRetry = computed(
    () =>
      !runningBatch.value &&
      !!room.value &&
      retry.value?.items[0]?.uuid === room.value.uuid,
  );
  let pending = new Map<string, KtvSongInput>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let polling = false;
  let ask: AskToSkip = async () => false;
  let notify: (text: string) => void = () => {};
  const waiters = new Set<() => void>();
  const seenResults = new Set<number>();
  let serial = Promise.resolve<void>(undefined);
  const queued = new Map<string, Promise<void>>();
  onScopeDispose(() => clearTimeout(timer));

  function storeRoom(value: KtvRoom | null) {
    room.value = value;
    persistKtvRoom(value);
  }
  function storeBatch(value: SavedBatch | null) {
    batch.value = value;
    persistKtvBatch(value);
    if (!value) {
      seenResults.clear();
      for (const resolve of waiters) resolve();
      waiters.clear();
    }
  }
  function storeRetry(value: SavedBatch | null) {
    retry.value = value;
    persistKtvBatch(value, "retry");
  }

  function initialize(
    configured: boolean,
    prompt: AskToSkip,
    toast: (message: string) => void,
  ) {
    enabled.value = configured;
    ask = prompt;
    notify = toast;
    if (!configured) return;
    room.value = restoreKtvRoom();
    pending = restoreKtvPending();
    retry.value = restoreKtvBatch("retry");
    batch.value = restoreKtvBatch();
    if (batch.value) {
      message.value = "正在恢复服务器批量点歌进度…";
      void poll();
    } else if (canRetry.value)
      message.value = "上一批点歌有失败项，点击「重试失败项」继续";
  }

  async function connect(rawRoomId: string, rawName: string) {
    if (!enabled.value) throw new Error("当前为本地模式，请先配置云端服务");
    const id = parseRoomId(rawRoomId),
      username = parseKtvName(rawName);
    const connected = await connectKtv(id);
    storeRoom({ ...connected, username, connectionId: crypto.randomUUID() });
    rejected.value = new Set();
    message.value = "";
  }

  function disconnect() {
    storeRoom(null);
    rejected.value = new Set();
    message.value = "";
  }

  function pendingInput(candidate: KtvCandidate, connected: KtvRoom) {
    const key = connected.uuid + ":" + candidate.video.id;
    const saved = pending.get(key);
    const input: KtvSongInput = {
      roomId: connected.roomId,
      uuid: connected.uuid,
      connectionId: connected.connectionId,
      requestId: saved?.requestId ?? crypto.randomUUID(),
      skipResourceCheck: connected.skipResourceCheck === true,
      song: saved?.song ?? {
        id: crypto.randomUUID(),
        title: ktvSongTitle(candidate),
        url: candidate.video.url,
        addedBy: connected.username,
      },
    };
    pending.set(key, input);
    persistKtvPending(pending);
    return { key, input };
  }

  async function allowSkip(connectionId: string, code?: string) {
    const current = room.value;
    if (!current || current.connectionId !== connectionId) return false;
    if (current.skipResourceCheck) return true;
    if (current.resourceCheckPrompted) return false;
    const accepted = await ask(code);
    if (room.value?.connectionId !== connectionId) return false;
    storeRoom({
      ...room.value,
      resourceCheckPrompted: true,
      skipResourceCheck: accepted,
    });
    return accepted;
  }

  function enqueue(
    key: string,
    operation: () => Promise<void>,
    waitForBatch = true,
  ) {
    const existing = queued.get(key);
    if (existing) return existing;
    const task = serial
      .then(async () => {
        if (waitForBatch && runningBatch.value)
          await new Promise<void>((resolve) => waiters.add(resolve));
        await operation();
      })
      .catch((error) => {
        message.value = errorMessage(error);
      });
    queued.set(key, task);
    serial = task;
    void task.then(() => {
      if (queued.get(key) === task) queued.delete(key);
    });
    return task;
  }

  async function add(
    candidate: KtvCandidate,
    connected: KtvRoom,
    allowFallback: boolean,
  ) {
    if (!ktvEligible(candidate.video)) {
      message.value = "请选择有效的 B 站视频资源";
      return;
    }
    const prepared = pendingInput(candidate, connected);
    let input = prepared.input;
    activeVideo.value = candidate.video.id;
    message.value =
      "正在" +
      (input.skipResourceCheck ? "" : "检查资源并") +
      "加入房间 " +
      input.roomId +
      "…";
    try {
      let title: string;
      try {
        title = await submitKtvSong(input);
      } catch (error) {
        if (
          !(error instanceof ApiError) ||
          !isResourceCheckFailure(error.code) ||
          !(await allowSkip(input.connectionId, error.code))
        )
          throw error;
        input = { ...input, skipResourceCheck: true };
        pending.set(prepared.key, input);
        persistKtvPending(pending);
        message.value = "正在加入房间 " + input.roomId + "…";
        title = await submitKtvSong(input);
      }
      pending.delete(prepared.key);
      persistKtvPending(pending);
      message.value = "";
      notify("已加入房间 " + input.roomId + "：" + title);
    } catch (error) {
      message.value = errorMessage(error);
      if (
        error instanceof ApiError &&
        error.code === "KTV_ROOM_CHANGED" &&
        room.value?.connectionId === connected.connectionId
      ) {
        disconnect();
        message.value = error.message;
      }
      if (
        allowFallback &&
        error instanceof ApiError &&
        error.code === "KTV_RESOURCE_INVALID"
      )
        return "invalid";
    } finally {
      activeVideo.value = "";
    }
  }

  function addVideo(candidate: KtvCandidate) {
    const connected = room.value;
    if (!connected) return;
    return enqueue("video:" + candidate.video.id, async () => {
      if (room.value?.connectionId === connected.connectionId)
        await add(candidate, room.value, false);
    });
  }

  function addTrack(
    id: string,
    title: string,
    resources: readonly Resource[],
    preferredId?: string,
  ) {
    const connected = room.value;
    if (!connected) return;
    return enqueue("track:" + id, async () => {
      while (room.value?.connectionId === connected.connectionId) {
        const video = preferredResource(
          resources.filter(
            (item) => ktvEligible(item) && !rejected.value.has(item.id),
          ),
          preferredId,
        );
        if (!video) {
          message.value = "没有其他可用资源，请检查资源状态";
          return;
        }
        if (
          (await add({ video, trackTitle: title }, room.value, true)) !==
          "invalid"
        )
          return;
        rejected.value = new Set([...rejected.value, video.id]);
      }
    });
  }

  function updateProgress(state: SavedBatch, job: KtvProgress) {
    const picks: CatalogPick[] = [];
    for (const item of job.results) {
      const input = state.items[item.index],
        choice = state.choices[item.index];
      if (!item.success || !input || !choice || seenResults.has(item.index))
        continue;
      seenResults.add(item.index);
      picks.push(...choice.picks);
      const key = input.uuid + ":" + choice.videoId;
      if (pending.get(key)?.song.id === input.song.id) pending.delete(key);
    }
    if (picks.length) completedPicks.value = picks;
    persistKtvPending(pending);
    if (job.status !== "completed") {
      message.value =
        "服务器批量点歌 " +
        job.completed +
        "/" +
        job.total +
        " · 成功 " +
        job.succeeded +
        " · 失败 " +
        job.failed +
        " · 关闭网页后仍会继续";
      return;
    }
    const failed = job.results.filter(
      (item) => !item.success && item.code !== "KTV_ROOM_CHANGED",
    );
    const items = failed.flatMap((item) => state.items[item.index] ?? []);
    const choices = failed.flatMap((item) => state.choices[item.index] ?? []);
    storeRetry(
      items.length ? { ...state, items, choices, decision: undefined } : null,
    );
    if (
      job.results.some((item) => item.code === "KTV_ROOM_CHANGED") &&
      room.value?.uuid === state.items[0]?.uuid
    )
      disconnect();
    storeBatch(null);
    message.value =
      "批量点歌完成 · 成功 " +
      job.succeeded +
      " · 失败 " +
      job.failed +
      (items.length ? "，点击「重试失败项」重试" : "");
  }

  async function poll() {
    if (!batch.value || polling) return;
    polling = true;
    let state = batch.value;
    try {
      let progress = state.accepted
        ? await readBatch(state.id)
        : await submitBatch(state.id, state.items);
      if (!state.accepted) {
        state = { ...state, accepted: true };
        storeBatch(state);
      }
      if (progress.status === "awaiting_confirmation") {
        message.value = "批量点歌已暂停，正在等待资源检查确认…";
        const paused = progress.resourceError;
        const input = paused && state.items[paused.index];
        if (!input) throw new Error("服务器未返回待确认的点歌资源");
        const decision =
          state.decision ?? (await allowSkip(input.connectionId, paused.code));
        state = { ...state, decision };
        storeBatch(state);
        progress = await confirmBatch(state.id, decision);
      }
      if (
        state.decision !== undefined &&
        progress.status !== "awaiting_confirmation"
      ) {
        state = { ...state, decision: undefined };
        storeBatch(state);
      }
      updateProgress(state, progress);
    } catch (error) {
      if (
        error instanceof ApiError &&
        [400, 403, 404, 409].includes(error.status)
      ) {
        storeBatch(null);
        message.value = error.message;
      } else {
        message.value = state.accepted
          ? "暂时无法获取进度，服务器仍在处理；稍后自动重查"
          : "提交结果尚未确认，正在重试确认，请暂时保留网页";
      }
    } finally {
      polling = false;
      if (batch.value) timer = setTimeout(() => void poll(), 2500);
    }
  }

  async function beginBatch(
    items: readonly KtvSongInput[],
    choices: SavedBatch["choices"],
  ) {
    storeBatch({ id: crypto.randomUUID(), accepted: false, items, choices });
    storeRetry(null);
    message.value = "正在提交 " + items.length + " 首歌曲到服务器…";
    await poll();
  }

  function queueBatch(choices: readonly KtvChoice[]) {
    if (runningBatch.value) return;
    const connected = room.value;
    if (!connected) return;
    return enqueue(
      "batch",
      async () => {
        if (
          runningBatch.value ||
          room.value?.connectionId !== connected.connectionId
        )
          return;
        if (!choices.length) {
          message.value = "所选内容没有可点歌的 B 站资源";
          return;
        }
        if (choices.length > 1000) {
          message.value = "每次最多点 1,000 首歌曲，请分批选择";
          return;
        }
        const current = room.value;
        await beginBatch(
          choices.map((item) => pendingInput(item, current).input),
          choices.map((item) => ({
            videoId: item.video.id,
            picks: item.picks,
          })),
        );
      },
      false,
    );
  }

  function retryBatch() {
    if (!canRetry.value) return;
    const previous = retry.value;
    const connected = room.value;
    if (!previous || !connected) return;
    return enqueue(
      "batch",
      async () => {
        if (
          runningBatch.value ||
          room.value?.connectionId !== connected.connectionId
        )
          return;
        const items = previous.items.map((item) => ({
          ...item,
          connectionId: connected.connectionId,
          skipResourceCheck: connected.skipResourceCheck === true,
        }));
        await beginBatch(items, previous.choices);
      },
      false,
    );
  }

  return {
    room,
    message,
    activeVideo,
    runningBatch,
    canRetry,
    rejected,
    completedPicks,
    initialize,
    connect,
    disconnect,
    addVideo,
    addTrack,
    queueBatch,
    retryBatch,
  };
});
