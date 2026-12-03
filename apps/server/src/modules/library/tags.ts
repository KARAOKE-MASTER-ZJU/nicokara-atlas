import { randomUUID } from "node:crypto";
import { resourceIdentity } from "@atlas/shared/rules/search-rules";
import { enforceResourceStatus } from "./availability.js";
import type { Library, Tag } from "@/types.js";
import type { LibraryData } from "./model.js";

/**
 * 校验"待审核"标签只允许挂在新增或原本具备审核资格的视频上，并规范化标签定义
 * @param data 待保存的曲库数据（原地维护 reviewEligible 字段）
 * @param previous 保存前的曲库快照，首次创建时为 null
 */
export function enforceReviewTags(
  data: LibraryData,
  previous: LibraryData | null,
) {
  const reject = () => {
    throw Object.assign(new Error("待审核标签只能用于新加入的资源"), {
      status: 400,
    });
  };
  // 禁止将 pending-review 挂在曲目或演唱版本上
  if (
    [...data.tracks, ...data.versions].some((item) =>
      item.tagIds?.includes("pending-review"),
    )
  )
    reject();
  const old = new Map(
    (previous?.videos || []).map((video) => [video.id, video]),
  );
  const oldUrls = new Set((previous?.videos || []).map((video) => video.url));
  for (const video of data.videos) {
    const original = old.get(video.id);
    // 已有视频沿用原审核资格；新视频仅当 URL 未在旧库中出现过才具备资格
    const eligible = original
      ? original.reviewEligible === true
      : !oldUrls.has(video.url);
    if (
      video.tagIds?.includes("pending-review") &&
      !eligible &&
      !original?.tagIds?.includes("pending-review")
    )
      reject();
    if (eligible) video.reviewEligible = true;
    else delete video.reviewEligible;
  }
  const review = data.tags.find((tag) => tag.id === "pending-review");
  if (review) {
    if (!review.userEdited) review.name = "待审核";
    review.scope = "video";
  }
}

/**
 * 按固定顺序刷新所有派生状态与标签：可用性、演唱者、未归类合并、未收录与合并标签重定向
 * @param data 曲库数据对象（原地修改）
 */
export function enforceRecordingStatus(data: LibraryData) {
  enforceResourceStatus(data);
  enforcePerformerTags(data);
  mergeUnclassifiedResources(data);
  updateUnrecordedTags(data);
  resolveMergedTagReferences(data);
}

/**
 * 若"未归类"下的视频已关联到正式曲目，移除未归类副本并将备注合并到正式条目
 * @param data 曲库数据对象（原地修改）
 */
function mergeUnclassifiedResources(data: LibraryData) {
  const unknown = new Set(
    data.tracks
      .filter((t) => t.id === "unclassified-resources" || t.title === "未归类")
      .map((t) => t.id),
  );
  const unknownVersions = new Set(
    data.versions.filter((v) => unknown.has(v.trackId)).map((v) => v.id),
  );
  const classified = new Map(
    data.videos
      .filter((v) => !unknownVersions.has(v.songVersionId))
      .map((v) => [resourceIdentity(v.url), v]),
  );
  data.videos = data.videos.filter((video) => {
    const target =
      unknownVersions.has(video.songVersionId) &&
      classified.get(resourceIdentity(video.url));
    if (!target) return true;
    // 保留未归类副本上的备注信息，不重复追加已有内容
    if (video.note && !String(target.note || "").includes(video.note))
      target.note = [target.note, video.note].filter(Boolean).join("\n");
    return false;
  });
}

/**
 * 根据曲目是否存在至少一个可用视频，自动同步每首曲目的"未收录"标签
 * @param data 曲库数据对象（原地修改）
 */
function updateUnrecordedTags(data: LibraryData) {
  let tag = data.tags.find((item) => item.id === "unrecorded");
  if (!tag) {
    tag = { id: "unrecorded", name: "未收录", scope: "track" };
    data.tags.push(tag);
  }
  tag.scope = "track";
  if (!tag.userEdited)
    Object.assign(tag, { name: "未收录", category: "收录状态" });
  const resourceVersions = new Set(
    data.videos
      .filter((video) => video.available !== false)
      .map((video) => video.songVersionId),
  );
  const recorded = new Set(
    data.versions
      .filter((version) => resourceVersions.has(version.id))
      .map((version) => version.trackId),
  );
  for (const track of data.tracks) {
    track.tagIds = track.tagIds.filter((id) => id !== "unrecorded");
    if (!recorded.has(track.id)) track.tagIds.push("unrecorded");
  }
}

/**
 * 清理未被任何曲目、版本或视频引用，且非人工编辑或侧边栏分组的冗余标签
 * @param data 曲库数据对象（原地修改）
 */
export function cleanupUnusedLibraryTags(data: LibraryData) {
  const used = new Set(
    [...data.tracks, ...data.versions, ...data.videos].flatMap(
      (item) => item.tagIds,
    ),
  );
  data.tags = data.tags.filter(
    (tag) => used.has(tag.id) || tag.userEdited || tag.sidebarGroup,
  );
}

// 视为占位符而非真实演唱者的名称集合
const unknownPerformerNames = new Set(["未添加", "未标注", "未知"]);

/**
 * 将版本展示名按顿号拆分为去重后的有效演唱者名称列表，过滤占位符
 * @param displayName 演唱版本展示名
 * @returns 有效演唱者名称数组
 */
function performerNames(displayName: string | undefined) {
  return [
    ...new Set(
      String(displayName || "")
        .split("、")
        .map((name) => name.trim())
        .filter(
          (name) =>
            name && !unknownPerformerNames.has(name) && name !== "待确认演唱者",
        ),
    ),
  ];
}

/**
 * 对名称执行 NFKC 规范化、去首尾空白并转小写，供同名匹配使用
 * @param name 原始名称
 * @returns 规范化后的匹配键
 */
function normalizedName(name: string) {
  return String(name || "")
    .normalize("NFKC")
    .trim()
    .toLowerCase();
}

/**
 * 判断标签是否属于演唱者/歌手类别
 * @param tag 标签对象
 * @returns 是否为演唱者标签
 */
function isPerformer(tag: Tag) {
  return (
    tag.id.startsWith("performer-") ||
    ["performer", "歌手/乐队"].includes(tag.category || "")
  );
}

/**
 * 构建现有演唱者标签索引，并提供按名称复用或新建本地演唱者标签的映射函数
 * @param data 曲库数据对象
 * @returns 占位标签集合、全部/活跃演唱者 ID 集合及名称转标签 ID 函数
 */
function indexPerformers(data: Library) {
  const placeholders = new Set([
    "performer-unadded",
    ...data.tags
      .filter(
        (tag) =>
          ["performer", "歌手/乐队"].includes(tag.category || "") &&
          unknownPerformerNames.has(tag.name),
      )
      .map((tag) => tag.id),
  ]);
  const performerIds = new Set(
    data.tags.filter(isPerformer).map((tag) => tag.id),
  );
  const activeIds = new Set(
    data.tags
      .filter((tag) => isPerformer(tag) && !tag.mergedInto)
      .map((tag) => tag.id),
  );
  const byName = new Map<string, Tag>();
  for (const tag of data.tags) {
    if (
      activeIds.has(tag.id) &&
      !placeholders.has(tag.id) &&
      !byName.has(normalizedName(tag.name))
    )
      byName.set(normalizedName(tag.name), tag);
  }
  function idForName(name: string): string {
    const key = normalizedName(name);
    const existing = byName.get(key);
    if (existing) return existing.id;
    const tag: Tag = {
      id: "performer-local-" + randomUUID(),
      name,
      category: "performer",
      scope: "songVersion",
      tagIds: [],
    };
    data.tags.push(tag);
    byName.set(key, tag);
    performerIds.add(tag.id);
    activeIds.add(tag.id);
    return tag.id;
  }
  return { placeholders, performerIds, activeIds, idForName };
}

/**
 * 补全演唱版本的演唱者标签，并在曲目所有版本均有明确演唱者时清除曲目上的占位标签
 * @param data 曲库数据对象（原地修改）
 */
export function enforcePerformerTags(data: Library) {
  const { placeholders, performerIds, activeIds, idForName } =
    indexPerformers(data);
  const creditedTracks = new Map<string, boolean>();
  for (const version of data.versions) {
    const names = performerNames(version.displayName);
    if (names.length) {
      const actual = (version.tagIds || []).filter(
        (id) => !placeholders.has(id) && activeIds.has(id),
      );
      // 已人工维护的有效演唱者标签优先于从 displayName 拆解推断的结果
      const ids = actual.length ? actual : names.map(idForName);
      version.tagIds = [
        ...new Set([
          ...(version.tagIds || []).filter((id) => !placeholders.has(id)),
          ...ids,
        ]),
      ];
    }
    const credited = (version.tagIds || []).some(
      (id) => !placeholders.has(id) && performerIds.has(id),
    );
    creditedTracks.set(
      version.trackId,
      creditedTracks.get(version.trackId) !== false && credited,
    );
  }
  for (const track of data.tracks) {
    if (creditedTracks.get(track.id))
      track.tagIds = (track.tagIds || []).filter((id) => !placeholders.has(id));
  }
}

/**
 * 按视频的 uploaderId 自动维护 UP 主标签，锁定已有视频的原始 UP 主归属并清理废弃 UP 主标签
 * @param data 待保存的曲库数据（原地修改）
 * @param previous 保存前的曲库快照，用于防止前端篡改已有视频的 UP 主字段
 */
export function enforceUploaderTags(
  data: LibraryData,
  previous: LibraryData | null = null,
) {
  const originals = new Map((previous?.videos || []).map((v) => [v.id, v]));
  for (const video of data.videos) {
    // 已存在的视频始终沿用旧快照中的 UP 主信息，避免编辑时被覆盖
    const old = originals.get(video.id);
    if (old) {
      video.uploaderId = old.uploaderId ?? null;
      video.uploader = old.uploader || "";
    }
    video.tagIds = video.tagIds.filter((id) => !id.startsWith("uploader-"));
    if (!/^[1-9][0-9]*$/.test(String(video.uploaderId ?? ""))) continue;
    const id = `uploader-${video.uploaderId}`;
    let tag = data.tags.find((t) => t.id === id);
    if (!tag) {
      tag = {
        id,
        name: video.uploader || `UID ${video.uploaderId}`,
        scope: "video",
      };
      data.tags.push(tag);
    }
    if (!tag.userEdited)
      Object.assign(tag, {
        name: video.uploader || `UID ${video.uploaderId}`,
        category: "UP主",
      });
    Object.assign(tag, {
      scope: "video",
      uploaderId: String(video.uploaderId),
    });
    video.tagIds.push(id);
  }
  // 同步重定向已合并的 UP 主标签，并移除不再被引用且未合并的孤立 UP 主标签
  resolveMergedTagReferences(data);
  const used = new Set(data.videos.flatMap((v) => v.tagIds));
  data.tags = data.tags.filter(
    (t) => !t.id.startsWith("uploader-") || used.has(t.id) || t.mergedInto,
  );
}

/**
 * 沿标签的 mergedInto 链解析最终规范 ID，并重写全部曲目、版本与视频的标签引用
 * @param data 曲库数据对象（原地修改）
 */
export function resolveMergedTagReferences(data: LibraryData) {
  const redirects = new Map(
    data.tags.filter((t) => t.mergedInto).map((t) => [t.id, t.mergedInto!]),
  );
  // 顺着重定向链追到终点，并用 visited 防止循环合并导致死循环
  function canonicalId(id: string): string {
    const visited = new Set<string>();
    let next = redirects.get(id);
    while (next !== undefined && !visited.has(id)) {
      visited.add(id);
      id = next;
      next = redirects.get(id);
    }
    return id;
  }

  for (const item of [
    ...(data.tracks || []),
    ...(data.versions || []),
    ...data.videos,
  ]) {
    item.tagIds = [...new Set((item.tagIds || []).map(canonicalId))];
  }
}
