/**
 * 导入程序交给本站的数据结构（与 POST /api/import/catalogs 一致，见 docs/importer.md §3）
 * 导入程序只通过 HTTP 与本站往来，不引用 apps/server 的代码
 */

export interface ImportTag {
  name: string;
  // 新建标签时放在哪个分区；已有的标签不改
  kind: "series" | "performer" | "custom";
}

export interface ImportSong {
  // 外部编号：来源:类型:编号，导入过的以后不再导入
  ref: string;
  // 同一曲目的几个演唱版本共享
  group: string | null;
  title: string;
  artist: string;
  aliases: string[];
  tags: ImportTag[];
  note: string;
}

// 需要人看的情况（展示在导入预览里）
export interface Review {
  kind: string;
  ref?: string;
  title?: string;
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
  songs: ImportSong[];
  reviews: Review[];
  failures: Failure[];
}

export interface Progress {
  done: number;
  total: number;
}

/** 一个企划的采集器 */
export interface Collector {
  // 企划编号，与本站 import_sources 一致：lovelive / imas / bandori
  source: string;
  name: string;
  collect(
    http: Http,
    onProgress: (progress: Progress) => void,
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
