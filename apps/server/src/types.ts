/**
 * 后端模块共用的曲库核心实体最小结构（持久化 JSON 中的其余扩展字段会原样保留）
 */

/**
 * 曲库标签结构
 */
export interface Tag {
  // 标签唯一 ID
  id: string;
  // 标签显示名称
  name: string;
  // 标签分类（如系列、组合、歌手、人声等）
  category?: string;
  // 标签适用作用域（曲目/版本/视频/自定义）
  scope?: "track" | "songVersion" | "video" | "custom";
  // 若该标签已并入其他标签，记录目标标签 ID
  mergedInto?: string;
  // 关联的上级或派生标签 ID 列表
  tagIds?: string[];
}

/**
 * 曲目（Track）最小结构
 */
export interface Track {
  // 曲目唯一 ID
  id: string;
  // 挂载到曲目上的标签 ID 列表
  tagIds?: string[];
}

/**
 * 歌曲版本（SongVersion）最小结构
 */
export interface SongVersion {
  // 版本唯一 ID
  id: string;
  // 所属曲目 ID
  trackId: string;
  // 版本展示名称
  displayName: string;
  // 挂载到该版本上的标签 ID 列表
  tagIds?: string[];
}

/**
 * 曲库最小聚合视图
 */
export interface Library {
  // 全部标签
  tags: Tag[];
  // 全部曲目
  tracks: Track[];
  // 全部歌曲版本
  versions: SongVersion[];
}
