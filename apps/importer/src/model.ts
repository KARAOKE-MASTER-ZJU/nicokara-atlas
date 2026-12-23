import type { ImportReviewKind } from "../../../packages/shared/src/rules/import-reviews.ts";

/**
 * 导入程序交给本站的数据结构（与 POST /api/import/catalogs 一致，见 docs/importer.md §3）
 * 导入程序只通过 HTTP 与本站往来，不引用 apps/server 的代码
 */

export interface ImportSong {
  // 外部编号：来源:类型:编号，导入过的以后不再导入
  ref: string;
  // 同一曲目的几个演唱版本共享
  group: string | null;
  title: string;
  artists: string[];
  aliases: string[];
  // 分类路径，每条从上级到下级，如 [["偶像大师", "灰姑娘女孩"]]；本站按名字找，没有就建
  categories: string[][];
  note: string;
}

// 演唱者对照：name 是歌曲 artists 里会出现的名字，aliases 是同一个演唱者的其他名字
// （声优、全名等），本站用于 artist: 搜索。按名字找，没有才建，已有的不动
export interface ImportArtist {
  name: string;
  aliases: string[];
}

// 预览中的核对项保留采集到的歌曲字段，供管理员补录。
export interface Review extends ImportSong {
  kind: ImportReviewKind;
  matches?: string[];
  detail?: string;
}

// 采集失败的页面或接口
export interface Failure {
  stage: string;
  url: string;
  reason: string;
}

export interface Catalog {
  source: string;
  // 目录总数（已导入的 + 这次的）；只交新歌时比 songs 多
  total?: number;
  songs: ImportSong[];
  artists?: ImportArtist[];
  reviews: Review[];
  failures: Failure[];
}

export interface Progress {
  done: number;
  total: number;
}

/**
 * 采集时可以用的本站信息：known 返回本站已有的外部编号（含已排除的）。
 * 导入过的歌以后不再碰，所以采集器只需读新歌的详情；没有时（如本地 --dry-run）全部读
 */
export interface CollectContext {
  known?: (prefix: string) => Promise<ReadonlySet<string>>;
}

/** 一个企划的采集器 */
export interface Collector {
  // 企划编号，与本站 import_sources 一致：lovelive / imas / bandori / ikonoijoy / sakamichi / ilife
  source: string;
  name: string;
  /** --full 时也要 known：不是用来跳过已导入的歌，而是沿用已有编号 */
  alwaysKnown?: boolean;
  collect(
    http: Http,
    onProgress: (progress: Progress) => void,
    context?: CollectContext,
  ): Promise<Catalog>;
}

/** 采集器用的请求函数：限速、超时、识别拦截页、本地缓存都在 http.ts */
export interface Http {
  /**
   * 取文本；给了 cacheDays 时在本地缓存这么多天（只缓存成功的 GET）
   */
  text(
    url: string,
    options?: { init?: RequestInit; cacheDays?: number },
  ): Promise<string>;
  json<T>(
    url: string,
    options?: { init?: RequestInit; cacheDays?: number },
  ): Promise<T>;
}
