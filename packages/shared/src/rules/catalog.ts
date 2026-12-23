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

export interface VocalScore {
  readonly mean: number | null;
  readonly coverage?: number;
  readonly at: string;
  // 已据此分数写回的判断。人工改回未标注后，同一模型不再重判。
  readonly result?: "on" | "off";
}
export type VocalScores = Readonly<Record<string, VocalScore>>;

// 视频所在的 B 站合集：合集名和这条视频在合集里的标题（收录时读取，只给审核方）
export interface VideoSeason {
  readonly title: string;
  readonly itemTitle: string;
}

// 分类：给歌曲用的挑歌维度（企划等），可以有上下级（一棵树）。资源没有标签：
// 人声是资源的 vocal 字段，UP 主在 uploaders 里，LIVE 之类写进资源的 keywords
export interface CatalogCategory {
  readonly id: string;
  readonly name: string;
  readonly aliases: readonly string[];
  // 上级分类；为空是顶层
  readonly parentId: string | null;
  // 同一个上级下的位置，越小越靠前，相同时按 id；由服务器分配（新建、换上级时排到最后），
  // 同一层调顺序用 category.reorder
  readonly position: number;
  readonly updatedAt: string;
}

// 演唱者：歌曲 artists 里写的名字加别名（声优、全名、其他写法），只用于搜索。
// 和歌曲只靠名字对上（比对忽略大小写、全半角和空白），删掉一行不影响任何歌
export interface CatalogArtist {
  readonly id: string;
  readonly name: string;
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
  readonly artists: readonly string[];
  // 别名：自动匹配和搜索都用
  readonly aliases: readonly string[];
  // 关键词（作品名、类型等）：只用于搜索，不参与自动匹配
  readonly keywords: readonly string[];
  readonly groupId: string | null;
  readonly note: string;
  readonly status: SongStatus;
  readonly categoryIds: readonly string[];
  readonly updatedAt: string;
}

// 一条资源 = 一个 BV 号的一个分 P；songId 为空表示尚未挂到歌曲
export interface CatalogVideo {
  readonly id: string;
  readonly bvid: string;
  readonly page: number;
  // B 站分 P 的固定编号（收录时记下；分 P 重排时 page 会变，cid 不变）
  readonly cid: number;
  readonly songId: string | null;
  readonly title: string;
  readonly partTitle: string;
  // 名字在 CatalogDocument.uploaders 里
  readonly uploaderMid: number | null;
  readonly durationSec: number | null;
  readonly priority: number;
  readonly status: VideoStatus;
  readonly vocal: Vocal;
  readonly vocalScores?: VocalScores;
  // 只在全量曲库（?all=1）和审核队列里出现；不在合集里为 null
  readonly season?: VideoSeason | null;
  readonly available: boolean;
  readonly source: string;
  // 收录时读到的 B 站视频标签（原样，不是站内标签），参与搜索
  readonly sourceTags: readonly string[];
  // 关键词（LIVE、整活、和声版等）：只用于搜索
  readonly keywords: readonly string[];
  readonly note: string;
  readonly updatedAt: string;
}

export interface CatalogDocument {
  // 曲库修订号：最近一次写入的操作日志编号，空库为 "0"
  readonly version: string;
  readonly songs: readonly CatalogSong[];
  readonly videos: readonly CatalogVideo[];
  readonly categories: readonly CatalogCategory[];
  readonly artists: readonly CatalogArtist[];
  readonly uploaders: readonly CatalogUploader[];
}

export interface CatalogCursor {
  readonly epoch: string;
  readonly version: string;
  readonly uploadersUpdatedAt: string | null;
}

export type CatalogDelta =
  | { readonly mode: "reset"; readonly epoch: string; readonly version: string }
  | (CatalogCursor & {
      readonly mode: "delta";
      readonly upsertedSongs: readonly CatalogSong[];
      readonly removedSongIds: readonly string[];
      readonly upsertedVideos: readonly CatalogVideo[];
      readonly removedVideoIds: readonly string[];
      // 新出现的行在公开曲库中的位置。只更新原有行时不需要重新定位。
      readonly songPositions?: readonly number[];
      readonly videoPositions?: readonly number[];
      readonly categories: readonly CatalogCategory[] | null;
      // 有演唱者改动时整张表重发，否则为 null
      readonly artists: readonly CatalogArtist[] | null;
      readonly uploaders: readonly CatalogUploader[];
    });

export type SongFields = Partial<
  Pick<
    CatalogSong,
    | "title"
    | "artists"
    | "aliases"
    | "keywords"
    | "groupId"
    | "note"
    | "status"
    | "categoryIds"
  >
>;
export type VideoFields = Partial<
  Pick<
    CatalogVideo,
    | "page"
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
  >
>;
export type CategoryFields = Partial<
  Pick<CatalogCategory, "name" | "aliases" | "parentId">
>;
export type ArtistFields = Partial<Pick<CatalogArtist, "name" | "aliases">>;

// expected 为读取时的 updatedAt；与当前不一致说明别人先改过，整批拒绝
export type CatalogChange =
  | {
      readonly type: "song.create";
      readonly id?: string;
      readonly data: SongFields & { readonly externalRef?: string };
    }
  | {
      readonly type: "song.update";
      readonly id: string;
      readonly expected?: string;
      readonly data: SongFields;
    }
  // 歌上的资源全部取下，状态不变。有导入编号的歌不删记录，只变成 excluded，
  // 免得下次采集又导入；其余的歌真删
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
        cid: number;
        source?: string;
        sourceTags?: readonly string[];
        season?: VideoSeason | null;
      };
    }
  | {
      readonly type: "video.update";
      readonly id: string;
      readonly expected?: string;
      readonly data: VideoFields & { readonly vocalScores?: VocalScores };
    }
  | {
      readonly type: "video.delete";
      readonly id: string;
      readonly expected?: string;
    }
  | {
      readonly type: "category.create";
      readonly id?: string;
      readonly data: CategoryFields;
    }
  | {
      readonly type: "category.update";
      readonly id: string;
      readonly expected?: string;
      readonly data: CategoryFields;
    }
  | {
      readonly type: "category.delete";
      readonly id: string;
      readonly expected?: string;
    }
  // 调整一层分类的顺序：ids 按顺序排在最前，这一层其余的分类按原来的顺序排在后面；
  // 只调顺序，不换上级（换上级用 category.update）
  | {
      readonly type: "category.reorder";
      readonly parentId: string | null;
      readonly ids: readonly string[];
    }
  | {
      readonly type: "artist.create";
      readonly id?: string;
      readonly data: ArtistFields;
    }
  | {
      readonly type: "artist.update";
      readonly id: string;
      readonly expected?: string;
      readonly data: ArtistFields;
    }
  | {
      readonly type: "artist.delete";
      readonly id: string;
      readonly expected?: string;
    };

export type CatalogWriteRecord =
  | CatalogArtist
  | CatalogCategory
  | CatalogSong
  | CatalogVideo
  // 删除的记录及调用方无权读取的记录只返回回执。
  | { readonly id: string; readonly updatedAt: string | null };

export interface CatalogChangeResult {
  readonly version: string;
  readonly records: readonly CatalogWriteRecord[];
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
