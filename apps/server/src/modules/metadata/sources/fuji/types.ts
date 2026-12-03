// Fuji 实体通用 ID 与受支持的 v4 API 端点类型
export type FujiId = string | number;
export type FujiEndpoint = "list" | "music" | "tax";

// list?type=music 返回的单行目录项
export interface DirectoryRow {
  song_id: FujiId;
  music_type: string;
  name: string;
  link: string;
}

// 偶像、组合、唱片或演出等 taxonomy 署名项
export interface Credit {
  type: string;
  name: string;
  tax_id: FujiId;
  link: string;
  cv?: string | null;
  solo?: boolean;
  production?: string;
  member?: Credit[];
}

// 唱片曲目表或演出歌单中的单首曲目行
export interface RecordingRow {
  song_id: FujiId;
  name: string;
  flag?: string | string[];
  unit?: Credit[];
  member?: Credit[];
  member_text?: string;
  song_text?: string;
}

// tax 接口返回的完整分类对象（disc / live / unit）
export interface Taxonomy extends Credit {
  song?: RecordingRow[];
  music?: RecordingRow[];
  setlist?: boolean;
  date?: string | null;
}

// music 接口返回的歌曲详情
export interface MusicDetail extends DirectoryRow {
  type: string;
  member?: Credit[];
  disc?: Credit[];
  live?: Credit[];
  digital?: boolean;
}

// 各端点响应体类型映射
export interface ResponseData {
  list: DirectoryRow[] | Credit[];
  music: MusicDetail;
  tax: Taxonomy;
}

// 本地持久化缓存的 Fuji API 响应快照
export interface Cached<T> {
  url: string;
  time: number;
  collectedAt: string;
  status: number;
  headers: Record<string, string>;
  data: T;
}

// 从唱片、演出或组合页提取的单条演唱署名证据
export interface Evidence {
  kind: string;
  members: Credit[];
  url: string;
  unit?: Credit;
  localKey?: string;
}

// 待导入主曲库的精简 Fuji 歌曲结构
export interface FujiSong {
  songId: string;
  title: string;
  musicType: string;
  sourceUrl: string;
  sourceUrls: string[];
  kind: string;
  credits: { name: string; type: string; tax_id?: string | number | null }[];
}
// 落盘到 selected-songs.json 的完整选曲记录
export interface SelectedSong extends FujiSong {
  credits: Credit[];
  members: Credit[];
  units: Credit[];
  series?: string;
  collectedAt?: string;
}

// song-overrides.json 人工排除与组合关联覆盖配置
export interface Overrides {
  excludedSongIds: FujiId[];
  unitAssociations: Record<
    string,
    { unitId: FujiId; basis?: string; sourceUrl?: string }
  >;
}
