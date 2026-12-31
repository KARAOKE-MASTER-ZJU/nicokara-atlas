import { defineStore } from "pinia";
import { computed, ref, shallowRef } from "vue";
import type { CatalogPick } from "@/domain/catalog/selection.ts";
import type {
  KtvCandidate,
  KtvChoice,
  KtvRoom,
  KtvSongInput,
} from "@/domain/ktv/requests.ts";
import {
  isResourceCheckFailure,
  ktvEligible,
  ktvSongTitle,
  parseKtvName,
  parseRoomId,
} from "@/domain/ktv/requests.ts";
import { preferredResource } from "@/domain/catalog/resources.ts";
import type { Resource } from "@/domain/catalog/model.ts";
import { ApiError, errorMessage } from "@/services/api/http.ts";
import {
  connectKtv,
  submitKtvSong,
  submitKtvSongs,
} from "@/services/api/ktv-client.ts";
import { MAX_BATCH_SONGS, newBatch, sendBatch } from "@/domain/ktv/batch.ts";
import {
  persistKtvBatch,
  persistKtvName,
  persistKtvPending,
  persistKtvRoom,
  restoreKtvBatch,
  restoreKtvPending,
  restoreKtvRoom,
} from "@/services/storage/ktv-cache.ts";
import type { SavedBatch } from "@/services/storage/ktv-cache.ts";

type AskToSkip = (code?: string) => Promise<boolean>;
/** 打开连接窗口请用户确认房间；连接成功返回 true，关掉或断开返回 false */
type AskForRoom = (reason: string) => Promise<boolean>;

export const useKtvStore = defineStore("ktv", () => {
  const enabled = ref(false);
  const room = shallowRef<KtvRoom | null>(null);
  // 正在提交的批量点歌；中断后等用户「继续点歌」的放在 leftover
  const batch = shallowRef<SavedBatch | null>(null);
  const leftover = shallowRef<SavedBatch | null>(null);
  const message = ref("");
  const activeVideo = ref("");
  const rejected = shallowRef<ReadonlySet<string>>(new Set());
  const completedPicks = shallowRef<readonly CatalogPick[]>([]);
  const runningBatch = computed(() => batch.value !== null);
  const canResume = computed(
    () =>
      !runningBatch.value &&
      !!room.value &&
      leftover.value?.uuid === room.value.uuid,
  );
  let pending = new Map<string, KtvSongInput>();
  let ask: AskToSkip = async () => false;
  let askForRoom: AskForRoom = async () => false;
  // 正等用户确认房间的连接；确认时沿用它的编号，排在后面的歌才会一起进确认的房间
  let confirming: string | null = null;
  let notify: (text: string) => void = () => {};
  const waiters = new Set<() => void>();
  let serial = Promise.resolve<void>(undefined);
  const queued = new Map<string, Promise<void>>();

  function storeRoom(value: KtvRoom | null) {
    room.value = value;
    persistKtvRoom(value);
  }
  function storeLeftover(value: SavedBatch | null) {
    leftover.value = value;
    persistKtvBatch(value);
  }

  function initialize(
    configured: boolean,
    prompt: AskToSkip,
    roomPrompt: AskForRoom,
    toast: (message: string) => void,
  ) {
    enabled.value = configured;
    ask = prompt;
    askForRoom = roomPrompt;
    notify = toast;
    if (!configured) return;
    room.value = restoreKtvRoom();
    pending = restoreKtvPending();
    leftover.value = restoreKtvBatch();
    if (leftover.value)
      message.value =
        "上次批量点歌没有完成，还剩 " +
        leftover.value.remaining.length +
        " 首" +
        (canResume.value
          ? "，点击「继续点歌」"
          : "，连接房间 " + leftover.value.roomId + " 后可以继续");
  }

  async function connect(rawRoomId: string, rawName: string) {
    if (!enabled.value) throw new Error("当前为本地模式，请先配置云端服务");
    const id = parseRoomId(rawRoomId),
      username = parseKtvName(rawName);
    const connected = await connectKtv(id);
    storeRoom({
      ...connected,
      username,
      connectionId: confirming ?? crypto.randomUUID(),
    });
    persistKtvName(username);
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
      skipResourceCheck: connected.skipResourceCheck === true,
      confirmedAt: connected.confirmedAt,
      song: {
        ...(saved?.song ?? {
          id: crypto.randomUUID(),
          title: ktvSongTitle(candidate),
          url: candidate.video.url,
        }),
        addedBy: connected.username,
      },
    };
    pending.set(key, input);
    persistKtvPending(pending);
    return { key, input };
  }

  /**
   * 房间太久没有动静：请用户确认或换一个房间
   * @returns 确认后的房间；取消时返回 null，排在后面的歌也不再点
   */
  async function confirmRoom(connectionId: string, reason: string) {
    if (room.value?.connectionId !== connectionId) return null;
    message.value = "";
    confirming = connectionId;
    const accepted = await askForRoom(reason);
    confirming = null;
    if (accepted) return room.value;
    if (room.value)
      storeRoom({ ...room.value, connectionId: crypto.randomUUID() });
    return null;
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
  ): Promise<"invalid" | undefined> {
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
      if (error instanceof ApiError && error.code === "KTV_ROOM_IDLE") {
        const confirmed = await confirmRoom(
          connected.connectionId,
          error.message,
        );
        if (confirmed) return await add(candidate, confirmed, allowFallback);
        return;
      }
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

  /** 批量点歌：浏览器按 20 首一批顺序提交，进度存在本地，中断后可以续点 */
  async function runBatch(
    state: SavedBatch,
    connected: KtvRoom,
  ): Promise<void> {
    const total = state.songs.length;
    const show = (current: SavedBatch) => {
      const done = current.succeeded + current.failed.length;
      message.value =
        "批量点歌 " +
        done +
        "/" +
        total +
        (current.failed.length ? " · 失败 " + current.failed.length : "") +
        " · 请保持网页打开";
    };
    batch.value = state;
    storeLeftover(null);
    persistKtvBatch(state);
    show(state);
    const outcome = await sendBatch(
      state,
      (songs) =>
        submitKtvSongs(state.roomId, state.uuid, songs, connected.confirmedAt),
      {
        progress(next, succeeded) {
          const current = { ...next, choices: state.choices };
          batch.value = current;
          persistKtvBatch(current);
          const picks = succeeded.flatMap((i) => state.choices[i]?.picks ?? []);
          if (picks.length) completedPicks.value = picks;
          for (const i of succeeded) {
            const key = state.uuid + ":" + state.choices[i]?.videoId;
            if (pending.get(key)?.song.id === state.songs[i]?.id)
              pending.delete(key);
          }
          persistKtvPending(pending);
          show(current);
        },
        shouldStop: () => room.value?.connectionId !== connected.connectionId,
      },
    );
    const final: SavedBatch = { ...outcome.state, choices: state.choices };
    if (outcome.kind === "room-idle") {
      const confirmed = await confirmRoom(
        connected.connectionId,
        outcome.message,
      );
      // 剩下的歌改进确认的房间；歌曲 id 不变，已在房间里的仍会被平台跳过
      if (confirmed)
        return runBatch(
          {
            ...final,
            roomId: confirmed.roomId,
            uuid: confirmed.uuid,
            songs: final.songs.map((song) => ({
              ...song,
              addedBy: confirmed.username,
            })),
          },
          confirmed,
        );
    }
    batch.value = null;
    for (const resolve of waiters) resolve();
    waiters.clear();
    const first = final.failed[0];
    const summary =
      "成功 " +
      final.succeeded +
      (first
        ? " · 失败 " +
          final.failed.length +
          "（「" +
          state.songs[first.index]?.title +
          "」" +
          first.message +
          "）"
        : "");
    const left = final.remaining.length;
    if (outcome.kind === "done") {
      persistKtvBatch(null);
      message.value = "批量点歌完成 · " + summary;
    } else if (outcome.kind === "room-changed") {
      persistKtvBatch(null);
      if (room.value?.uuid === state.uuid) disconnect();
      message.value = outcome.message + "，还有 " + left + " 首没有点";
    } else if (outcome.kind === "stopped" && outcome.message) {
      persistKtvBatch(null);
      message.value = outcome.message + "，还有 " + left + " 首没有点";
    } else {
      storeLeftover(final);
      message.value =
        (outcome.kind === "paused"
          ? outcome.message + "。"
          : "批量点歌已中断。") +
        (final.succeeded ? "已点 " + final.succeeded + " 首，" : "") +
        "还剩 " +
        left +
        " 首" +
        (canResume.value ? "，点击「继续点歌」" : "");
    }
  }

  function queueBatch(choices: readonly KtvChoice[]) {
    if (runningBatch.value) return;
    const connected = room.value;
    if (!connected) return;
    return enqueue(
      "batch",
      async () => {
        const current = room.value;
        if (
          runningBatch.value ||
          !current ||
          current.connectionId !== connected.connectionId
        )
          return;
        if (!choices.length) {
          message.value = "所选内容没有可点歌的 B 站资源";
          return;
        }
        if (choices.length > MAX_BATCH_SONGS) {
          message.value =
            "每次最多点 " +
            MAX_BATCH_SONGS.toLocaleString() +
            " 首歌曲，请分批选择";
          return;
        }
        const songs = choices.map(
          (item) => pendingInput(item, current).input.song,
        );
        await runBatch(
          {
            ...newBatch(
              crypto.randomUUID(),
              current.roomId,
              current.uuid,
              songs,
            ),
            choices: choices.map((item) => ({
              videoId: item.video.id,
              picks: item.picks,
            })),
          },
          current,
        );
      },
      false,
    );
  }

  /** 接着点上次没点完的（同一批歌曲 id，已加入的平台会跳过） */
  function resumeBatch() {
    if (!canResume.value) return;
    const saved = leftover.value;
    const connected = room.value;
    if (!saved || !connected) return;
    return enqueue(
      "batch",
      async () => {
        if (
          runningBatch.value ||
          room.value?.connectionId !== connected.connectionId
        )
          return;
        await runBatch(saved, connected);
      },
      false,
    );
  }

  return {
    room,
    message,
    activeVideo,
    runningBatch,
    canResume,
    rejected,
    completedPicks,
    initialize,
    connect,
    disconnect,
    addVideo,
    addTrack,
    queueBatch,
    resumeBatch,
  };
});
