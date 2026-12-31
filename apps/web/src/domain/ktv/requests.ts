import type { CatalogResult } from "@/domain/catalog/search.ts";
import type { Resource } from "@/domain/catalog/model.ts";
import type { CatalogPick } from "@/domain/catalog/selection.ts";
import {
  distinctPartTitle,
  preferredResource,
  resourceUnavailable,
  sortedResources,
} from "@/domain/catalog/resources.ts";
import { normalizeKtvTitle } from "@atlas/shared/rules/ktv-title";

export const ktvOrigin = "https://ktv.starfreedomx.top";
export const roomIdPattern = /^[a-zA-Z0-9_-]{1,20}$/;
export const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface KtvRoom {
  readonly roomId: string;
  readonly uuid: string;
  readonly username: string;
  readonly connectionId: string;
  // 用户连接（确认）这个房间的服务器时间；旧数据没有，当作没确认过
  readonly confirmedAt?: number;
  readonly skipResourceCheck?: boolean;
  readonly resourceCheckPrompted?: boolean;
}

// 交给点歌平台的一首歌；id 由网页生成，重试时沿用，平台据此去重
export interface KtvSong {
  readonly id: string;
  readonly title: string;
  readonly url: string;
  readonly addedBy: string;
}

export interface KtvSongInput {
  readonly roomId: string;
  readonly uuid: string;
  readonly connectionId: string;
  readonly confirmedAt?: number;
  readonly skipResourceCheck: boolean;
  readonly song: KtvSong;
}

export interface KtvCandidate {
  readonly video: Resource;
  readonly trackTitle: string;
}

export interface KtvChoice extends KtvCandidate {
  readonly picks: readonly CatalogPick[];
}

export function parseRoomId(raw: string) {
  let id = raw.trim();
  if (/^https?:\/\//i.test(id)) {
    let link: URL;
    try {
      link = new URL(id);
    } catch {
      throw new Error("房间链接格式不正确");
    }
    if (link.origin !== ktvOrigin)
      throw new Error("请使用 ktv.starfreedomx.top 的房间链接");
    id = link.searchParams.get("roomId") || "";
  }
  if (!roomIdPattern.test(id)) throw new Error("请输入房间号或完整房间链接");
  return id;
}

export function parseKtvName(raw: string) {
  const name = raw.trim();
  const invalid = [...name].some(
    (char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127,
  );
  if (!name || name.length > 20 || invalid)
    throw new Error("请设置 1 到 20 个字符的点歌用户名");
  return name;
}

function identity(video?: Resource) {
  if (!video || resourceUnavailable(video)) return "";
  try {
    const link = new URL(video.url);
    if (
      link.protocol !== "https:" ||
      !["www.bilibili.com", "bilibili.com"].includes(link.hostname)
    )
      return "";
    if (!/^\/video\/(BV[a-zA-Z0-9]{10}|av\d+)\/?$/.test(link.pathname))
      return "";
    return (
      link.pathname.replace(/\/$/, "") +
      ":p" +
      (link.searchParams.get("p") || "1")
    );
  } catch {
    return "";
  }
}

export const ktvEligible = (video?: Resource) => Boolean(identity(video));

// 收藏可以是整首歌（或未挂歌的资源卡片），也可以是单个资源分 P
export function buildKtvChoices(
  results: readonly CatalogResult[],
  picks: readonly CatalogPick[] | readonly string[],
  preferences: ReadonlyMap<string, string>,
  time: number,
  rejected: ReadonlySet<string> = new Set(),
): KtvChoice[] {
  const wanted = new Set(
    picks.map((pick) => (typeof pick === "string" ? pick : pick.id)),
  );
  const candidates = new Map<string, KtvCandidate>();
  for (const { song, resources } of results) {
    const selectPreferred = (id: string, resources: readonly Resource[]) => {
      if (!wanted.has(id)) return;
      const usable = resources.filter(
        (video) => ktvEligible(video) && !rejected.has(video.id),
      );
      const video = preferredResource(
        sortedResources(usable),
        preferences.get(song.id),
      );
      if (video) candidates.set(id, { video, trackTitle: song.title });
    };
    selectPreferred(song.id, resources);
    for (const video of resources) {
      if (wanted.has(video.id) && ktvEligible(video))
        candidates.set(video.id, { video, trackTitle: song.title });
    }
  }
  const choices = new Map<string, KtvCandidate & { picks: CatalogPick[] }>();
  for (const pick of picks) {
    const candidate = candidates.get(typeof pick === "string" ? pick : pick.id);
    if (!candidate) continue;
    const key = identity(candidate.video);
    let choice = choices.get(key);
    if (!choice) {
      choice = { ...candidate, picks: [] };
      choices.set(key, choice);
    }
    if (typeof pick !== "string") choice.picks.push(pick);
  }
  return [...choices.values()];
}

export function ktvSongTitle(candidate: KtvCandidate) {
  const part = distinctPartTitle(candidate.video);
  const title = normalizeKtvTitle(candidate.video.title);
  const normalizedPart = part ? normalizeKtvTitle(part) : "";
  const combined =
    normalizedPart && title && normalizedPart !== title
      ? title + " · " + normalizedPart
      : title || normalizedPart;
  return (combined || candidate.trackTitle || "B站视频").trim().slice(0, 100);
}

export function isResourceCheckFailure(code?: string) {
  return code === "KTV_RESOURCE_UNVERIFIED" || code === "KTV_RESOURCE_INVALID";
}
