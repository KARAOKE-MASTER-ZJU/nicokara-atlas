# 邦多利原创曲每日增量策略

按用户后续确认，正式收录仅使用日服数据：Bestdori 使用 `musicTitle[0]`、`publishedAt[0]` 和 `bandName[0]`；日服字段缺失时不使用其他区服替代。Moenotes 只读取索引中的 `jp` 路径，曲名、组合名、角色名只使用日文文字。数据入口已经使用 `--jp-only`。

用户已更正为整条排除，不能仅去掉曲名标签：`bandori-title.mjs` 检测原始曲名中的原曲／FULL、超高难度／期间限定 SPECIAL、3D 模式、English Version 与括号中的 ver. 标签；兼容全角括号及连续标签。命中任一规则，整条来源 Track 及关联版本从正式原创目录、CSV 和入库候选中排除。另按用户要求精确匹配曲名 Mystic Light Quest 并整条排除；每日更新继续应用该规则。普通收录不受影响，正式曲名的括号内容与未知标签保留原文，不进行清理后再合并。排除原曲名、命中标签及来源保存在 excluded-tagged.json；原始抓取目录和历史快照保留供审计。

表格歌手显示采用组合名，Moenotes 的个人 vocalCharacterIDs 仍保留在结构化元数据中。入库及曲库预览时由 `server/src/domains/metadata/metadata-performers.ts` 按明确的 `×` 拆分联合演唱者，分别关联实体；不展开简称，不确定人物／组合类型为 null。

执行时间：每周一北京时间 00:00（Asia/Shanghai，UTC+8）。这是检查两库是否新增或修改元数据的时间；新增歌曲在该次任务完成后可用。来源在 00:00 之后才上架的内容通常下周被发现。

## 收录规则

| 来源 | 明确原创证据 | 不收录范围 |
| --- | --- | --- |
| Bestdori | 歌曲 `tag=normal`，来源 UI 映射为 Original | `anime`（Cover）、`tie_up`（Extra）、未知 tag |
| Moenotes | `MasterLiveMusic.musicCategories` 经 `MasterLiveMusicCategory.textKey`、`MasterText` 解析后明确出现 Original／オリジナル | 仅有 Virtual、J-POP、Anime、Game 等体裁，不能确认原创 |

按两个来源的并集取原创：任一来源明确标注原创，且相同原唱没有相反的明确类型证据，即可纳入。原创与翻唱冲突进入待核对。非原创、未知类型留在来源审计数据中，不进入正式原创目录。仅按数据库标注收录，不按曲名、作曲者、乐队身份推断原创。歌手未知的原创曲保留曲目和 null 歌手，列入待核对；不造原唱。

## 每次任务

1. 获取互斥锁，记录 PID 和运行时间；并发任务不重复执行。异常终止遗留锁时，先核实进程确已退出再移除锁。
2. 重新检查两个站点访问规则。Bestdori 检查歌曲列表及乐队字典；Moenotes 检查官方 metadata.bdon.moe 的索引与各区服歌曲、组合、角色、分类和文字元数据。仅读取元数据。
3. 日常命令使用 `--refresh` 重新验证缓存，支持 ETag 条件请求，避免 24 小时缓存遮蔽当天新增。当前请求最多约 30 个／日，请求开始间隔至少 1 秒；超时 20 秒，网络错误、429、5xx 最多 3 次尝试，遵守 Retry-After。403 不重试。成功响应逐项缓存，失败记录保留。
4. 按来源记录 ID 差异识别新增与修改，同时重查旧记录的原创分类，避免只追加 ID 而漏掉分类变化。Moenotes 跨区服重复记录合并；保留区服来源。跨数据库按明确曲名／别名与同一演唱组合去重；同曲不同演唱者分别记录，另唱版本独立。多重匹配或来源分裂进入人工核对。
5. 保留已有曲目与版本稳定 ID，新增来源不改变已发布 ID。比较曲名、别名、演唱者、来源关系等业务字段；仅采集时间变化不算更新。
6. 整轮来源验证成功后生成原创目录、CSV 和增量。任一来源或区服读取失败时保存候选结果与失败报告，正式目录保持最近成功版本，不将缺失解释成“无曲目”。完整成功读取后若旧原创记录消失、转为非原创／未知，先记录 `noLongerConfirmed` 并暂停提升候选目录；不自动删除或继续默默覆盖来源变化。
7. 输出新增、字段更新、失去原创确认、歌手待核对、各组合版本数与失败记录。无业务变化无需通知；新增、冲突或失败时报告。一天未运行时，在下次可运行时重查当前完整目录，可补齐仍在目录中的新曲；不能恢复两次检查之间短暂上架后撤下的条目。

## 可执行入口及输出

```powershell
node scripts/metadata/bandori-original-sync.mjs
# 仅建立已有采集快照基线，不访问网络
node scripts/metadata/bandori-original-sync.mjs --from-snapshot
# 验证可入库结构
node scripts/metadata/import.mjs --catalog=outputs/bang-dream-originals/catalog.json
```

`outputs/bang-dream-originals/catalog.json` 是最近完整成功的原创目录；`songs-summary.csv` 是企划、歌曲名称、歌手／组合、原创类型、来源 URL 汇总；`candidate.json` 保留当次候选；`latest-run.json` 记录当次状态；`runs/` 保存历史报告和成功目录快照。运行时间以 ISO UTC 存储，调度和用户日期按 Asia/Shanghai 解读。

目前日服基线来自 2026-10-07 已采集快照：排除前 469 条原创曲记录，因原始曲名命中标签排除 33 条（含单独排除的 Mystic Light Quest），正式目录与表格保留 436 条、436 个明确原唱。原先歌手未知的 `[原曲] final phase` 也因命中标签而排除。这是两库数据整理数量，不是邦多利全部原创作品的完整率。已根据用户明确要求进行收录范围重建，使用 `--accept-scope-change`；日常调度不使用该参数。

数据库沿用 metadata 附加表与事务 upsert；来源字段和人工字段分开。当前未配置数据库，日常入口只更新结构化文件，不自动发布网站。接入数据库后在来源全量验证成功、没有阻断核对项时调用既有 `importMetadata(pool,catalog)`，不直接修改人工 library_state。新增确认与每日检查成功时间须分开记录。

## 调度与落地

此次请求是设计策略，尚未启用定时任务。可以使用本线程的每日 00:00 自动化建议；本地调度依赖电脑与执行环境可用。若需要长期稳定运行，部署时将同一命令交给常在线服务器的现有定时执行系统，时区固定 Asia/Shanghai，配置任务互斥、失败报告和错过任务后的补跑。0 点是启动时间，不保证来源同步完成或电脑离线时仍执行。

上线前校验：首次全量来源验证、来源接口变更核对、互斥锁恢复、失败保持旧目录、原创变更核对及重复执行无业务增量。不要将没有新增和读取失败使用同一种成功状态。

## 服务器每周任务

服务器使用 nicokara-bandori.timer，每周一北京时间零点执行，Persistent=true 支持服务器离线后补跑。独立脚本目录为 /opt/nicokara-atlas/metadata/current；缓存、成功目录和历史报告存放在 /var/lib/nicokara-atlas/metadata。完整刷新成功后调用现有 PostgreSQL metadata 附加表事务 upsert，不覆盖人工字段。journalctl -u nicokara-bandori.service 查看执行日志。历史每日自动化建议已由此次服务器周更策略取代。

### 正式歌曲条目导入

2026-10-09 同名核对规则：所有新增来源歌曲通过共享 `server/src/domains/metadata/import-review.ts` 规则建立条目；遇到规范化歌名／别名匹配，新增为「同名待核对」，由网站手动选择合并或独立保留。合并把来源稳定 ID 存入目标 additionalIds，并保留所有版本、视频和来源条目快照；重复周更按来源 ID 查找目标，不重新创建已合并曲目。已确认独立保留的旧条目不追溯提示。

2026-10-09 扩展每周任务：原创成功入库后，同次 JP 完整来源目录继续交给 `importBandoriCoversLibrary`。收录 Bestdori 明确 cover 与用户要求的 Our Notes 非原创体裁分类，共验证 378 首；翻唱不导入实际歌手，使用「歌手/乐队 → 未添加」占位（performer-unadded）。歌曲关联「特殊 → 邦多利翻唱」标签。同来源 ID 不重复，单凭同名不合并；后续人工填写歌手保留。原「未导入歌手」标签自动迁移到歌手占位。原创筛选、来源失败保护和特殊版本排除继续适用；新旧原创目录均先应用相同排除规则，避免已要求排除的歌曲被误判为来源消失。

采集完整成功且元数据入库完成后，bandori-server-update.mjs 调用 importMetadataLibrary，将歌曲和原唱追加到网站读取的 library_state。事务内 SELECT FOR UPDATE 锁定现有曲库，保存 library_history 并更换版本号，保留人工条目及字段。同 ID 重跑不重复新增；与人工曲目重名的候选进入 metadata_reviews，等待核对。歌手仅显示组合名，个人 vocal 证据保留在元数据附加表；联合组合按 × 拆分为标签关联。已验证首次新增 436 条歌曲及 436 个版本，重复导入新增零条。

另按用户要求，每次扫描精确排除『合縁事変 - ラプラス・ダークネス』，匹配曲名和歌手后移除来源歌曲及关联版本，保留其他歌手的同名歌曲。已有正式目录也应用相同排除规则，避免预期清理触发来源消失审查。2026-10-07 已使用现有来源快照重建目录、CSV 和入库候选，正式目录为 435 首。
