// 采集脚本单份入库报告中的统计字段
interface ImportStats {
  addedTracks?: number;
  updatedTracks?: number;
  addedVersions?: number;
  updatedVersions?: number;
  pendingReviews?: number;
  changed?: boolean;
  resourceSearch?: { songs?: number };
}

// 不同数据源脚本在 JSON 行中承载入库统计的顶层键名
const reportKeys = [
  "libraryImport",
  "songLibraryImport",
  "coverLibraryImport",
] as const;

/**
 * 逐行解析采集子进程标准输出中的 JSON 行，提取入库统计对象
 * @param output 子进程标准输出文本（可能包含日志行及被截断的首行）
 * @returns 提取到的入库统计列表（为空时抛出错误）
 */
function readReports(output: string) {
  const reports: ImportStats[] = [];
  for (const line of output.split("\n")) {
    let data: Partial<Record<(typeof reportKeys)[number], ImportStats>> | null;
    try {
      data = JSON.parse(line);
    } catch {
      // 标准输出混有普通进度日志和因窗口截断而不完整的首行，非 JSON 行直接跳过
      continue;
    }
    for (const key of reportKeys) {
      const report = data?.[key];
      if (report) reports.push(report);
    }
  }
  if (!reports.length)
    throw Error("数据库更新未返回导入统计，请检查运行报告。");
  return reports;
}

/**
 * 汇总元数据采集输出中的全部入库报告并生成面向任务页的中文摘要
 * @param output 采集子进程标准输出尾部文本
 * @returns 展示摘要文本及各项合计统计数据
 */
export function metadataUpdateResult(output: string) {
  const stats = {
    addedTracks: 0,
    updatedTracks: 0,
    addedVersions: 0,
    updatedVersions: 0,
    pendingReviews: 0,
    searchSongs: 0,
  };
  for (const report of readReports(output)) {
    stats.addedTracks += Number(report.addedTracks) || 0;
    stats.addedVersions += Number(report.addedVersions) || 0;
    stats.pendingReviews += Number(report.pendingReviews) || 0;
    stats.searchSongs += report.resourceSearch?.songs || 0;
    // 未实际发生写入（changed === false）时可能仍返回匹配条数，仅在有改动时计入更新数
    if (report.changed !== false) {
      stats.updatedTracks += Number(report.updatedTracks) || 0;
      stats.updatedVersions += Number(report.updatedVersions) || 0;
    }
  }
  const summary = [
    `新增 ${stats.addedTracks} 首歌曲，更新 ${stats.updatedTracks} 首；`,
    `新增 ${stats.addedVersions} 个原唱，更新 ${stats.updatedVersions} 个。`,
    stats.pendingReviews ? `待核对 ${stats.pendingReviews} 项。` : "",
    stats.searchSongs
      ? `已自动将 ${stats.searchSongs} 首新歌加入资源搜索队列。`
      : "本次没有新歌，无需搜索资源。",
  ].join("");
  return { summary, stats };
}
