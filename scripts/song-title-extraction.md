# 歌名提取与短歌名候选

实现入口：`resource-attribution.mjs` 的 `extractResourceSongTitle`；后台归属判断和自动候选共用其解析逻辑。浏览器实现由 `build-browser-tag-rules.mjs` 生成，禁止单独修改生成文件。

## 依据与验证范围

2026-10-20 15:17（北京时间）只读提取线上曲库，检查 3,546 条已移除“待审核”标签的资源及其最终歌曲关联。另检查 32 次 `import.review / match` 的明确手动归类记录；“手动归类完成”与资源移除“待审核”标签是两个阶段，不将所有 `resolved` 记录视为人工核验，也不将“保留到未归类”当作歌名正例。

全量回放使用当时的 4,172 首歌曲及现有版本。3,541 条有缓存的完整分 P 目录，其余 5 条使用已保存分 P，因而这 5 条不能验证大合集的完整目录约束。比较的是现有歌曲关联，不代替试听或演唱版本核验。

| 同一快照回放 | 修改前 | 修改后 |
| --- | ---: | ---: |
| 自动归类与已审核歌曲关联一致 | 3,304 | 3,361 |
| 不自动归类 | 242 | 185 |
| 自动归到其他歌曲 | 0 | 0 |

新增正确归类 57 条，原先正确的关联全部保留。单独回放 32 次手动归类记录，15 条可自动重现，17 条保留不自动归类，未发现归到其他歌曲；这些记录仍包含缺失别名、角色名与声优名不一致、同名歌曲等情况。

对当时 135 条待核对资源重新计算：29 条唯一匹配、1 条演唱版本有歧义、105 条已提取歌名但无对应曲目；自动候选中的 `RE:` 误命中为 0。原始快照及完整回放报告只保存在被 Git 忽略的 `outputs/`，不提交数据库导出。

## 解析顺序

1. 完整曲库名称优先，含明确别名。即使歌名本身叫 `live`、`P1` 或带 `(MyGO!!!!! ver.)`，也不能先作为格式说明删除。
2. 处理 NFKC、引号及横线的等价写法，保留歌名的标点身份。允许曲名内部横线附近的空格差异，例如 `ヒバナ -Reloaded -`。
3. 从 `「歌名」` 等结构提取歌曲，即使曲库没有这首歌，也保留提取结果。尾部明确的 `(Instrumental)`、`Off Vocal` 及 `Hi-Res 96/24` 可分离；未识别的括号内容不笼统删除。
4. 已知的完整歌名若位于开头，后续作品说明中的 OP/ED 不得替代它。歌名内部引号也不得被截断，例如 `Singing “OURS”`。如果开头同时是已知歌手，优先解析其后的歌曲字段，防止 `Ave Mujica「KiLLKiSS」` 被归到《Ave Mujica》。
5. 支持 OP/ED、片头曲、片尾曲后紧接中日文歌名的形式，例如 `EDメッセージ`、`片尾曲どんなときもずっと`；不从英文单词内部截取 OP/ED。
6. 歌手前置、后置、紧贴歌名及多歌手列表，只使用已有歌手名称作为证据。明确的演出标记如 `ML9th DAY2` 可作为尾部说明。缺少声优/角色对应关系时不自动补全关系。
7. 分 P 为音源说明、日期时间、UUID 或明确导出文件名时，可以按既有合集限制使用主标题。分 P 明确指向另一首歌，或有无法解析的歌曲署名，则继续核对；不能强制继承主标题。

提取结果包含 `field`、`title`、`rule`、`status`、`candidateIds`。`extracted` 表示取得可比较的歌曲字段，不等于已经找到曲库对应歌曲；`unparsed` 表示署名结构无法可靠解析；`format` 表示只有格式/导出说明。已知歌曲的边界匹配仍作为兜底，不能因为一次结构解析失败就改用无边界子串匹配。

## 自动候选与手动搜索

- `sourceImportCandidates(..., {automatic:true, versions})` 先调用同一提取器。完整名称和明确别名可形成候选；仅在已提取的歌曲字段上尝试拼写相似度。
- 自动模式中，有效字符数不超过 4 的名称不能通过子串、删标点相等或编辑距离成为模糊候选；必须有前一步的完整歌曲证据。较长名称按编辑距离计算，阈值为 0.85，取消“包含就固定给 0.9 分”的捷径。模糊候选仍需人工确认。
- 用户主动输入搜索词保留部分匹配，例如 `Snow` 查找 `Snow halation`。自动与手动结果使用不同缓存键。
- 核对页面默认候选按当前规则从主标题和分 P 重算，不将历史 `candidateIds` 无条件加回。修改只影响建议；不批量修改现有核对状态、歌曲关联或演唱版本。

## 现有待核对记录重跑

`server/reprocess-import-reviews.mjs` 默认只试算导入任务中仍为 `pending` 的记录，不处理已解决、已忽略或歌曲查找任务的记录。旧记录可能只保留所选分 P，必须补齐完整目录后才能应用；缺失目录、分 P 名称已变化或已有其他歌曲关联的记录继续保留。

先通过既有视频读取接口取得完整目录，保存为 JSON 数组（每项含 `bvid`、`metadataComplete: true`、完整 `parts`），再执行：

```sh
node server/reprocess-import-reviews.mjs --directories=/path/to/directories.json
node server/reprocess-import-reviews.mjs --directories=/path/to/directories.json --apply --expect=<上一步的token>
```

唯一确定歌曲和演唱版本的记录按新规则入库；无候选且无需人工判别的记录进入“未归类”；模糊候选和版本歧义继续核对。新增资源保留“待审核”标签，自动归类不等同于人工听审。剩余记录更新当前候选，不保留旧的短歌名误候选。

应用时重新锁定并校验曲库与待核对记录；预览之后发生变化则停止，必须重新试算。写入前在 `/var/lib/nicokara-atlas/backups/` 保存曲库和原始核对记录，并写历史快照及 `import.review-reprocess` 系统日志。曲库与核对状态在同一事务更新，重复运行不会重复添加资源。任务原始导入统计保留。

## 回归检查

`song-title-extraction.check.mjs` 包含真实公开标题及最终歌曲名称，配以小型合成曲库测试具体解析条件；全库回放才用于检查真实歌手/版本信息不足时的表现。测试同时覆盖错误候选、合法短歌名、缺少别名、分 P 冲突、前后端一致性及历史候选重算。

```powershell
node scripts/prepare-browser.mjs
node --test scripts/song-title-extraction.check.mjs scripts/resource-attribution.check.mjs scripts/source-import.check.mjs scripts/collection-import.check.mjs server/import-jobs.check.mjs
node scripts/run-tests.mjs
node scripts/build.mjs
node scripts/check-repository.mjs
```
