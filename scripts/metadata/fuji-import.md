# 偶像大师原唱导入

直接运行（Node.js 24，无新增依赖）：

```powershell
node scripts/metadata/idolmaster-originals.mjs
node --test scripts/metadata/fuji.check.mjs scripts/metadata/fuji-output.check.mjs
node scripts/metadata/import.mjs --catalog=outputs/idolmaster-originals/catalog.json
```

默认串行，启动请求间隔 1000ms。`--interval-ms=1500` 可配置；`--out=目录` 设置输出；`--ttl-hours=168` 控制成功缓存有效期；`--offline` 仅重放有效缓存；`--retry-failures` 明确重试已记录失败；403/验证码写 STOP.json 并立即停止新请求，后续默认仅重放缓存，确认来源恢复后才用 `--retry-access --retry-failures`。429 完整等待 Retry-After（秒数或 HTTP 日期），网络错误、非空损坏 JSON 和 5xx 最多三次尝试；空 HTTP 200 正文记录失败，不重试。

成功响应逐个原子落盘，不依赖最终 checkpoint 才可续跑。优先读取本输出 raw、已有 HTTP 缓存及旧唱片原始响应；不将旧 music-* 投影文件伪装成原始响应。有效缓存不重复探针。默认不重复已失败的请求；需要更新时配置缓存期限并明确重试失败。http-events.jsonl 跨运行记录响应、错误和每次尝试，report.json 区分当次调用、累计请求尝试和收到 HTTP 响应的数量。

`/list?type=music` 单次获取全品牌目录；cover 本地排除。`/list?type=disc` 单次获取唱片目录；无可复用样本时仅先抽样三张，缓存样本进入最终候选。计划比较唱片数量、缓存缺口、样本产出及关联唱片估算。优先逐唱片批量提取；低产出且预计关联路线更少时先读取缺失歌曲详情再查关联唱片。唱片目录失败时使用缓存歌曲的 disc 引用继续，不把空响应当成空目录。只访问 /list、/tax（disc ID）、/music，不访问歌曲响应内的其他 API 或链接。

仅 song_id 聚合同一首歌的候选。标题和括号原样保留；同名不同 ID 不自动合并。仅逐轨的实际成员可计人数，unit.member 总名单不直接展开；unit + member 且具体名单无法覆盖组合时待核验。逐轨 solo 分别生成独唱候选，setlist=false 只允许明确的分别独唱记录，其余均待核验。/music.member 只检查候选遗漏参与者，并辅证已经存在的单人录音，绝不建立合唱版本。

目录非 cover 分类和逐轨证据共同判断原创；orig 仅为辅助。缺少 orig 不自动排除：与已确认 orig 实际阵容一致、原唱成员明确独唱、源原创分类及歌曲唯一成员与录音一致都可提供证据。其他阵容属性不明则整首暂缓选择。缺失唱片、关联唱片没有对应曲目、文字补充名单、源汇总名单未覆盖、数字版本覆盖不清、正式完整版/原始发行并列无法判定，同样待核验。日期缺失留空，不新增查询。没有源版本 ID 时使用 `local:disc:ID:row:INDEX[:solo:MEMBER]`，标明它是从零开始的本地响应行定位；源版本 ID 为 null。

输出：

- `import.json`：完整歌名、来源歌曲 ID、演唱者原文、实际成员/人数、CV、系列、版本定位、来源和依据。
- `catalog.json`：项目现有 Track/Version/performer 元数据结构，只含确认选版歌曲。
- `library-preview.json`：调用项目网页曲库适配器生成的本地预览，默认基于测试曲库。使用 `--library=已有曲库JSON` 可改预览基线；同名来源边界冲突由项目适配器进入 reviews，不自动合并。
- `pending-review.json`、`candidates.json`：待核验及所有已读候选、覆盖缺口、排除原因。待核验不等于 cover，不从源曲库删除。
- `raw/`、`http-events.jsonl`、`failures.json`、`checkpoint.json`：原始响应、请求日志、失败和进度。
- `plan.json`、`report.json`、`report-时间戳.json`、`REPORT.md`、`SOURCE.md`：抽样/成本假设、实际统计、历史报告、署名和许可。

可直接沿用 `scripts/metadata/import.mjs --catalog=... --apply` 导入项目附加元数据表（要求已有数据库配置/迁移）。当前任务实际验证了 JSON 和网页曲库预览，没有发布或写入远程数据库。候选覆盖仅指本站目录及已列唱片关联，不等于游戏/数字发行全部版本，更不等于全企划绝对完整。

数据来源：[アイマス楽曲DB ふじわらはじめ](https://fujiwarahaji.me/)。[API v4 文档](https://api.fujiwarahaji.me/doc/v4)，[许可说明](https://api.fujiwarahaji.me/doc/)：[CC BY-NC 4.0](https://creativecommons.org/licenses/by-nc/4.0/)。输出为经结构化整理及版本选择的数据；展示时保留来源与许可链接。
