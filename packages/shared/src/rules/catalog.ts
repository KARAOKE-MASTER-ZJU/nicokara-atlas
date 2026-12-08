// 曲库的数据结构与写入操作，服务端与网页共用（见 docs/redesign.md §3、§8）

// 资源的状态（审核）：pending 待入库，收录时判断不太像卡拉 OK，确认前不显示（docs/redesign.md §4）；
// unreviewed 机器收录、等人确认；reviewed 已审核；rejected 已排除
export const videoStatuses = [
  "pending",
  "unreviewed",
  "reviewed",
  "rejected",
] as const;
export type VideoStatus = (typeof videoStatuses)[number];

// 歌曲的状态：active 正常，excluded 已排除（不显示，资源也不能挂在上面）
export const songStatuses = ["active", "excluded"] as const;
export type SongStatus = (typeof songStatuses)[number];

// 资源的人声：on / off，unknown 还没判断（收录时按标题判断，判断不了的交给人声检测或人）
export const vocals = ["on", "off", "unknown"] as const;
export type Vocal = (typeof vocals)[number];

export const tagScopes = ["song", "video"] as const;
export type TagScope = (typeof tagScopes)[number];

// series 系列/企划，performer 歌手，attribute LIVE 等资源属性（人声是资源的 vocal 字段）。
// UP 主不是标签，在 uploaders 里（网页按资源的 uploaderMid 派生筛选项）
export const tagKinds = ["series", "performer", "attribute", "custom"] as const;
export type TagKind = (typeof tagKinds)[number];

export interface CatalogTag {
  readonly id: string;
  readonly name: string;
  readonly scope: TagScope;
  readonly kind: TagKind;
  // 侧栏分组名；为空时按 kind 使用默认分组
  readonly group: string | null;
  // 同组内的手动排序，越小越靠前；为空排在最后
  readonly order: number | null;
  readonly aliases: readonly string[];
  readonly updatedAt: string;
}

// UP 主：B 站编号与名字，收录时从 B 站读取写入，不能手动修改
export interface CatalogUploader {
  readonly mid: number;
  readonly name: string;
  readonly updatedAt: string;
}

// 歌曲条目 = 曲名 + 演唱者；原唱与翻唱是两条，用 groupId 串起来
export interface CatalogSong {
  readonly id: string;
  readonly title: string;
  readonly artist: string;
  // 别名：自动匹配和搜索都用
  readonly aliases: readonly string[];
  // 关键词（作品名、类型等）：只用于搜索，不参与自动匹配
  readonly keywords: readonly string[];
  readonly groupId: string | null;
  readonly note: string;
  readonly status: SongStatus;
  readonly tagIds: readonly string[];
  readonly updatedAt: string;
}

// 一条资源 = 一个 BV 号的一个分 P；songId 为空表示尚未挂到歌曲
export interface CatalogVideo {
  readonly id: string;
  readonly bvid: string;
  readonly page: number;
  readonly songId: string | null;
  readonly title: string;
  readonly partTitle: string;
  // 名字在 CatalogDocument.uploaders 里
  readonly uploaderMid: number | null;
  readonly durationSec: number | null;
  readonly priority: number;
  readonly status: VideoStatus;
  readonly vocal: Vocal;
  readonly available: boolean;
  readonly source: string;
  // 收录时读到的 B 站视频标签（原样，不是站内标签），参与搜索
  readonly sourceTags: readonly string[];
  // 关键词（LIVE、整活、和声版等）：只用于搜索
  readonly keywords: readonly string[];
  readonly note: string;
  readonly tagIds: readonly string[];
  readonly updatedAt: string;
}

export interface CatalogDocument {
  // 曲库修订号：最近一次写入的操作日志编号，空库为 "0"
  readonly version: string;
  readonly songs: readonly CatalogSong[];
  readonly videos: readonly CatalogVideo[];
  readonly tags: readonly CatalogTag[];
  readonly uploaders: readonly CatalogUploader[];
}

export type SongFields = Partial<
  Pick<
    CatalogSong,
    | "title"
    | "artist"
    | "aliases"
    | "keywords"
    | "groupId"
    | "note"
    | "status"
    | "tagIds"
  >
>;
export type VideoFields = Partial<
  Pick<
    CatalogVideo,
    | "songId"
    | "title"
    | "partTitle"
    | "uploaderMid"
    | "durationSec"
    | "priority"
    | "status"
    | "vocal"
    | "available"
    | "keywords"
    | "note"
    | "tagIds"
  >
>;
export type TagFields = Partial<
  Pick<CatalogTag, "name" | "scope" | "kind" | "group" | "order" | "aliases">
>;

// expected 为读取时的 updatedAt；与当前不一致说明别人先改过，整批拒绝
export type CatalogChange =
  | {
      readonly type: "song.create";
      readonly id?: string;
      readonly data: SongFields;
    }
  | {
      readonly type: "song.update";
      readonly id: string;
      readonly expected?: string;
      readonly data: SongFields;
    }
  | {
      readonly type: "song.delete";
      readonly id: string;
      readonly expected?: string;
    }
  | {
      readonly type: "video.create";
      readonly id?: string;
      readonly data: VideoFields & {
        bvid: string;
        page?: number;
        source?: string;
        sourceTags?: readonly string[];
      };
    }
  | {
      readonly type: "video.update";
      readonly id: string;
      readonly expected?: string;
      readonly data: VideoFields;
    }
  | {
      readonly type: "video.delete";
      readonly id: string;
      readonly expected?: string;
    }
  | {
      readonly type: "tag.create";
      readonly id?: string;
      readonly data: TagFields;
    }
  | {
      readonly type: "tag.update";
      readonly id: string;
      readonly expected?: string;
      readonly data: TagFields;
    }
  | {
      readonly type: "tag.delete";
      readonly id: string;
      readonly expected?: string;
    };

export interface CatalogChangeResult {
  readonly version: string;
  readonly records: readonly {
    readonly id: string;
    readonly updatedAt: string | null;
  }[];
}

export const bvidPattern = /^BV[0-9A-Za-z]{10}$/;

/** 由 BV 号和分 P 生成视频链接；第 1 P 不带 p 参数 */
export function videoUrl(bvid: string, page: number) {
  return (
    "https://www.bilibili.com/video/" +
    bvid +
    "/" +
    (page > 1 ? "?p=" + page : "")
  );
}

// 内置标签（id 固定）。人声不是标签，是资源的 vocal 字段
export const builtinTags = [
  {
    id: "live",
    name: "LIVE",
    scope: "video",
    kind: "attribute",
    group: "视频类型",
  },
] as const satisfies readonly Pick<
  CatalogTag,
  "id" | "name" | "scope" | "kind" | "group"
>[];

/** UP 主标签的固定 id，按 B 站用户编号生成 */
export const uploaderTagId = (mid: number) => "uploader-" + mid;
