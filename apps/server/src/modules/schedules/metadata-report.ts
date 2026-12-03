interface ImportStats {
  addedTracks?: number;
  updatedTracks?: number;
  addedVersions?: number;
  updatedVersions?: number;
  pendingReviews?: number;
  changed?: boolean;
  resourceSearch?: { songs?: number };
}

const reportKeys = [
  "libraryImport",
  "songLibraryImport",
  "coverLibraryImport",
] as const;

/** 逐行读取采集进程输出中的 JSON，只收集入库统计。进度文字和截断的行会跳过，整段没有统计才报错。 */
function readReports(output: string) {
  const reports: ImportStats[] = [];
  for (const line of output.split("\n")) {
    let data: Partial<Record<(typeof reportKeys)[number], ImportStats>> | null;
    try {
      data = JSON.parse(line);
    } catch {
      continue; // Progress messages and a truncated first line share stdout with the JSON reports.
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

/** 从采集子进程的输出末尾提取入库报告，合计曲目、演唱版本和待核对数量，生成任务页显示的摘要。 */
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
    // 来源即使没有改动也可能报告匹配条数，只在实际写入时把它们计入更新数。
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
