# 歌曲元数据采集

## 少女歌剧（手动 wikitext 曲目清单）

萌娘百科不作为自动采集来源。维护者手动保存的 wikitext 可在本机转换为去重曲目清单，不访问网站、不写入数据库或应用曲库：

```bash
npm run metadata:revue:inventory -- --source=/path/to/part-one.txt --source=/path/to/part-two.txt --out=outputs/revue-starlight --catalog=data/revue-starlight-candidates.json
```

输出的 `inventory.json` 保留每个曲目的来源文件、行号和章节，并在报告中记录被排除的行；`INVENTORY.md` 是可审核的编号列表。只有带 `[[…]]` 曲目链接的条目进入候选清单；明确的伴奏曲、原声带及伴奏专辑曲目继续排除。相同日文曲名仅保留一项，并记录全部出现位置。当前清单为 239 首，已排除标题带 `ver.` 的变种。这个规则也会排除没有链接的演唱版本，日后可根据明确证据单独补录。`--catalog` 更新可提交的曲名及来源分组清单。

逐首调用现有 B 站搜索接口并把符合少女歌剧出处的视频分 P 直接保存为曲目资源。源目录中标题含 `ver.` 的曲目变种会排除；搜索到的 B 站视频即使标题或分 P 含 `ver.`，只要通过项目归属检查也会保存：

```bash
npm run metadata:revue:resources
```

结果按曲名写入 `data/revue-starlight-resources.json`，每首查询完成后立即保存；无结果的曲目也记下查询时间。批量采集先处理 `スタァライト九九組`，再按目录原顺序处理其余组合；这个队列顺序不改变曲库的展示顺序。正确曲名的每组搜索词最多查前 2 页、每页 20 条；长音等容错写法每组只查第 1 页，以减少翻页请求；更靠后的结果可能因此未收录。中断后重跑会跳过已完成曲目；某种曲名写法已完整查过且没有结果时，短期内重试也不会再次翻它的页面。分页进度及限流状态保存在被 Git 忽略的 `outputs/`。B 站返回 412、429 或验证要求时，命令依次等待 10、20、30 分钟重试；仍被拒绝就停止，不把请求失败记作无结果。提交资源数据前，应确认清单中的每首均已查询，检查同名歌曲和多 P 视频的归属。查询全部完成后运行 `npm run metadata:revue:library`，生成并校验 Track → SongVersion → Video 正式导入数据；未完成时该命令拒绝输出。

运行 `npm start`，在浏览器打开 [Atlas 本地主界面](http://127.0.0.1:8787/)。无后端代理的本地服务把曲目和已保存资源叠加到主曲库；左侧“少女☆歌劇 レヴュースタァライト”企划标签和学校、组合标签可以筛选。卡片上的“搜索 B 站”仍可手动查看新的搜索结果。来源只指向“舞台・映像特典”或“Re LIVE”的曲目暂标“演唱者待核对”，不凭发行物推断歌手。B 站公开接口若拒绝请求，页面会显示失败原因。

官网增量检查仅查询指定日期之后的音乐相关页面，并输出待人工核对的链接；不会用官网反向重建既往完整曲目清单，也不会改动曲库：

```bash
npm run metadata:revue:official-check -- --since=2026-10-14
```

该命令先从 `https://revuestarlight.com/wp-json/` 发现 WordPress REST 路由，再读取新增页面。若官网关闭或变更此接口，命令会明确报错，不能把失败当作“没有新曲”。

当前可自动更新的曲库范围、每周定时配置及无数据库的本地效果预览见 [automatic-updates.md](automatic-updates.md)。先运行 `npm run metadata:preview` 检查差异；`*-server-update.mjs` 是生产写入入口，不用于预览。

2026-10-12 LL-Fans 已改用官网当前的 `https://ll-fans.jp/api/graphql`，旧 `api.ll-fans.jp/graphql` 返回503。当前接口完整分页实测为917首、3,329个版本。歌曲来源增量、来源内同名及当前曲库跨企划同名核对使用 `npm run metadata:llfans:audit`，示例见下文。

```powershell
$env:LLFANS_OUT='outputs/llfans-fresh'
node scripts/metadata/llfans-download.mjs --refresh
npm run metadata:llfans:audit -- --source=outputs/llfans-fresh --library=outputs/current-library.json --provenance=outputs/previous-source-data.json --out=outputs/llfans-audit
npm run metadata:llfans:test
```

核对只读取文件，不连接数据库；基线与来源字段获取方式见 automatic-updates.md。报告区分来源新曲、曲名/歌手/选定版本/系列变化、当前库缺失及完全同名/相近标题候选。来源已有而库中缺失的歌曲可能曾被人工删除，不自动恢复；相同标题不自动合并。完整名单保存为 `audit.json` 和 `AUDIT.md`，不要提交线上曲库副本或来源导出文件。

用户确认的 LL 策略（2026-10-12）：来源ID249《As Time Goes By》不自动恢复，来源ID625广播体操不进入常规曲库，917首原始目录中实际选入915首。只对已核对的联动曲（LL ID594、ふじわらはじめ ID5841）合并歌曲与演唱版本；保留来源ID为 additionalIds、原记录归档、别名、备注及两侧企划标签，七人阵容采用官方发行名单。资源保留原ID和内容，仅在需要时迁移版本关联；线上执行时在同一事务中迁移收藏与元数据映射。其他同名曲不自动合并。LL及偶像大师两种更新均执行策略，后续同步不会重建联动重复项或缩减七人阵容。广播体操已有资源时拒绝自动删除，需先确认资源去向。

偶像大师严格原唱导入使用 `node scripts/metadata/idolmaster-originals.mjs`（或 `npm run metadata:idolmaster-originals`），说明见 [fuji-import.md](fuji-import.md)。已支持缓存续传、唱片批量、实际成员计数、最大原唱版本筛选及待核验输出。旧 `idolmaster-full.mjs` 是历史采集工具，含现场证据，不能作为本次严格入库来源。

LL 在线更新已改为用户指定的最小版本 ID 规则，不再用 cover 核验阻塞入库。服务器入口 `llfans-server-update.mjs`，每周二北京时间 00:00 运行。LL 歌手按「、」拆分独立标签，「×」不拆分；系列在「シリーズ」分类中，位于企划下、歌手上。旧的 `llfans-clean.mjs` 严格 cover 策略与最初报告保留作为历史工具，生产任务使用 `llfans-select.mjs` 和 `server/llfans-library.mjs`。

LL-Fans：`npm run metadata:llfans`（或依次运行 `llfans-download.mjs`、`llfans-clean.mjs`）。2026-10-07 实测下载 seriesIds 1—8，917 首 / 3,329 版本，分页总数核对通过。原始数据、完整版本成员/CV 关联与待核验清单在 `outputs/llfans/`，详细结果见 `outputs/llfans/REPORT.md`。现站字段不能认证 cover，当前 917 首均待核验，最终入库 JSON 为空；不要把 isOriginal 当原创/翻唱开关。严格筛选和项目导入适配器已实现，只接受针对版本的具名证据。运行 `node --test scripts/metadata/llfans.check.mjs` 验证关键规则和真实下载。

偶像大师全目录处理：`node scripts/metadata/idolmaster-full.mjs`。结果保存于 `outputs/idolmaster-full/`，覆盖完整目录、所有关联唱片，以及可补充尚未有唱片级歌手证据歌曲的现场场次。以 3 个在途请求配合全局每秒最多启动 1 个请求限速，断点保存原始元数据响应与成功记录，重复运行先复用已保存结果。最终 `catalog.json` 与 `songs-summary.json` 区分逐轨唱片、明确独唱标记、现场名单及单一歌曲级歌手证据；多人歌曲级 member 只作为未分版关联，不混成一个演唱版本。`progress.json` 和 `failures.json` 记录实际处理范围与失败。

沿用项目 Node.js ES modules、TypeScript、pg/PostgreSQL，以及现有 Track → SongVersion → performer Tag 关联。采集结果独立保存为附加元数据，不直接发布或覆盖人工曲库。BanG Dream! 只有一个 project；按用户后续要求以 Bestdori、Moenotes 两个来源采集，不按 GBP、Our Notes 拆库。

## 运行

```powershell
node scripts/metadata/collect.mjs --limit=30
# 分批继续：跳过缓存有效期内已完成的歌曲，失败项不标记完成
node scripts/metadata/collect.mjs --limit=100
# 不限制详情数量；大目录需要较长时间
node scripts/metadata/collect.mjs
# 强制重新读取目录和详情，检查来源更新
node scripts/metadata/collect.mjs --refresh --limit=100
node --test scripts/metadata/metadata.check.mjs
node scripts/metadata/import.mjs
```

`--out=目录` 设置输出位置，`--ttl-hours=24` 设置缓存/完成断点有效期。默认单并发，请求开始至少间隔 1 秒，并遵守 robots Crawl-delay；网络错误、429、5xx 最多 3 次尝试，Retry-After 大于一分钟时结束该请求并记录失败，不提前重试。403 不重试，不绕过验证页。仅允许四个指定来源主机及同主机重定向。JSON 原子写入，每首完成后落盘；中断后重新运行。Wiki 目录通过缓存的分页响应重放恢复，未验证的页面元数据不伪造。

## 输出与语义

- `catalog.json`：统一结构，定义见 `src/metadata-types.ts`。未知别名/语言/原创类型设 null；原文保持。`subproject` 保留源 API 分类代码，cover/remix 不充当分企划。一个目录 song_id 是一个候选 Track；相同标题不同 ID 仅标记疑似重复。
- `checkpoint.json`：歌曲详情/唱片成功处理时间；过期重新检查，失败不推进完成标记。
- `report.json`：当前各企划的目录歌曲数、已验证版本数、各人物/组合实际关联版本数、待核对和失败 URL/阶段/状态/原因。
- `report-时间戳.json`：每次结束的历史报告，保留已恢复的失败记录。
- `http-events.json`：当次请求成功及访问规则异常记录；`cache/` 为带 URL、时间及 ETag 的响应缓存。
- `detail-ID.json`：白名单歌曲详情；只保存名称、读音和唱片引用。读音不自动当作别名。

数量是实际记录数量，不是完整率。`failed` 的 0 条不表示无曲目。`partial` 表示详情队列仍有待处理；`directory_processed` 仅表示已处理该 API 目录，不宣称覆盖所有数字发行、游戏或现场版本。来源移除的项目不自动删除，避免误删。

## 演唱版本

fujiwarahaji v4 `/music.member` 是跨 CD、游戏的历史参与者汇总，绝不用于建立演唱版本。读取其 `disc` 引用，访问 `/tax`；仅 `setlist=true` 的收录行具有足够明确的版本级证据。`setlist=false`、文字补充名单、缺失演唱者均进入 reviews。`flag=offvocal` 排除；gamever 和 orig 不额外拆版本。其他未解释 flag 保留为版本区分信息。

版本 ID 基于来源 Track ID、排序后的实际人物/组合 ID 及额外版本标记。同歌同演唱者跨唱片/游戏短版合并并保留多个收录来源；不同演唱者分别记录，不展开组合的历史成员。源头对同一收录行改动演唱名单时保留已有版本并标记冲突，不悄悄改名册。相同标题不同 Track ID 不自动合并；人工确认前保留来源边界。不能取得录音级证据的数字发行/游戏版本保持待核对，不按历史名单推导。

LLWiki、Bandori 实测 API 不可读，因此目前只实现访问验证、分类发现及候选目录分页读取，**尚未交付经真实样本验证的 Wiki 演唱版本提取器**。解除来源访问限制后输出 categories/candidates，仍标记 `requires_schema_review`；分类项可能是歌曲、索引或相关条目，不能当作已确认歌曲入库。没有读取页面全文，避免获取歌词。没有替换指定资料库。

## 数据库

先由项目数据库管理员执行 `server/metadata-schema.sql`。这是追加表迁移，与现有 `library_state` 共存，PostgreSQL/Supabase 都可执行。普通用户不获附加表权限；采集端使用可信服务端连接。然后：

```powershell
# DATABASE_URL 使用项目既有服务端配置
node scripts/metadata/import.mjs --apply
```

`server/metadata.mjs` 导出 `importMetadata(pool, catalog)`，在单一事务内 upsert，关联表有外键和复合唯一键。失败 rollback。导入只更新 source_data/来源/来源关联，不改 manual_data、library_entity_id 或 review 人工状态。`metadata_effective` 视图按 source_data || manual_data 取人工值优先的结果。人工合并可通过 library_entity_id 关联到已存在的 Track/SongVersion，不需要重命名来源 ID。

未配置数据库时，可以验证 JSON，或对已有曲库生成只追加的预览：

```powershell
node scripts/metadata/import.mjs --library=tests/fixtures/published-library.json --preview=outputs/song-metadata/library-preview.json
```

返回 `{library,reviews}`，适配原 Track/SongVersion/Tag，保留人工字段，命中现有标题/别名进入核对队列。预览不自动发布。生产发布仍应走现有版本检查和 `saveLibrary`，人工确认来源映射后再执行；不要直接 SQL 覆盖 library_state。现有浏览器备份验证只保留原结构，因此出处和企划关系存于附加表，不塞进可能被清理的字段。

## 来源声明

偶像大师数据：**アイマス楽曲DB ふじわらはじめ**，https://fujiwarahaji.me/ ，API https://api.fujiwarahaji.me/doc/v4 。许可为 CC BY-NC 4.0，https://creativecommons.org/licenses/by-nc/4.0/ 。总文档 https://api.fujiwarahaji.me/doc/ 允许网站维持广告/联盟链接不视作营利；应在展示这些数据的网站保留来源署名和许可链接。整理结果标注为经结构化转换的数据。遵循 https://fujiwarahaji.me/llms.txt 指引使用 API 和独立 User-Agent。

API 主机 robots.txt 会重定向文档 HTML，不能当作有效 robots 文件；基于原站有效 robots 和站主明确公开的 API 自动访问指引，只允许 `/v4/` 接口，并记录此例外。来源规则变化需重新核对。元数据响应可能含创作者姓名、歌词外链和视频 ID；采集器不访问这些链接，歌曲/唱片 API 不提供歌词正文，未请求 `/movie` 或任何音频视频。

7 项测试覆盖幂等、不同歌手分版、跨收录合并、伴奏排除、汇总名单拒绝、源冲突、人工保护、访问规则、HTTP 缓存/403 不重试及事务 rollback。未提供 DATABASE_URL，未进行真实数据库迁移或生产写入。
# 邦多利双资料库

按用户更新的来源要求，使用 Bestdori（bestdori.com）与 Moenotes（bdon.moe），统一关联 `bang-dream` 企划。Moenotes 官方源码指定的 metadata.bdon.moe 是同一站点的元数据服务。

运行 `node scripts/metadata/bandori-full.mjs`，结果在 `outputs/bang-dream/`。共用 HttpClient 的 1 秒请求间隔、24 小时缓存、条件请求、超时和最多 3 次网络／429／5xx 重试。成功请求逐项缓存，异常写入 failures.json；重新执行会复用成功响应继续重建目录，稳定来源 ID 避免重复入库。Bestdori robots.txt 与首页相同，是 SPA 缺失文件回退；该事实保存在 bestdori-policy.json。Moenotes 两个域名均检查 robots.txt。

Bestdori 歌曲 bandId 的官方字典是演唱组合（包括命名联合组合）；保留来源组合实体，不按历史成员展开。Moenotes bandIDs／bandNameTextID 与 vocalCharacterIDs 分别关联组合及歌手实体，另唱歌手分别建立版本。歌手角色 ID 存在 vocalistIds，并同样写入 metadata_version_performers 关联表。

合并要求来源原文曲名或明确别名相交，且演唱组合相同；同名不同演唱者或多项候选保留并待核对。所有区服来源均保留。Bestdori normal=Original、anime=Cover、tie_up=Extra；Moenotes Original 分类确认原创，其余体裁不猜测为 COVER。未知类型为 null；相同版本具有明确另一来源类型时沿用，冲突为 null 并待核对。

检查数据：`node scripts/metadata/import.mjs --catalog=outputs/bang-dream/catalog.json`。设置 DATABASE_URL、执行既有 metadata-schema.sql 后可按原入库接口导入；人工字段仍存于 manual_data，不被来源数据覆盖。当前未配置数据库，未实际入库。

实际目录数量、来源数量、各来源演唱组合数量、待核对和失败见 report.json／REPORT.md；songs-summary.csv 为表格数据。数量不表示完整率。校验表格在 `outputs/01a11233-780c-7e30-8e35-89f6aa98a4cc/`。

## 原创曲每日更新

翻唱纳入每周同步：Bestdori `anime`、用户于 2026-10-12 指定的 `tie_up`，以及 Our Notes / Moenotes 非原创分类，均纳入翻唱范围。来源原始类型保留，范围规则不冒充来源分类。2026-10-12 完整 JP 目录合并后有 400 条翻唱记录；其中 22 条是 tie-up。歌曲层添加「邦多利翻唱」，所有新增版本（包括 tie-up）先关联歌手占位「未添加」（performer-unadded），不自动显示来源歌手/乐队。已核对的 Bestdori 450、462 分别关联已有的「スカイクラッドの観測者」「シル・ヴ・プレジデント」，来源演唱者仅用于身份核对，保留原唱、人工编辑和资源。该关联同时校验来源 ID、目标 ID、曲名和来源演唱者，其余同名曲仍待核对。2026-10-13 用户指定「Stellar Stellar」仅保留已有原唱版本及「邦多利翻唱」标签，排除后续邦多利来源再导入；stellar-original-only.mjs 为带历史备份、资源与身份保护的一次性调整脚本，默认预览，--apply 执行。server/bandori-covers.mjs 负责事务追加及标签迁移，保存 library_history，重复执行不新增。每周任务 bandori-server-update.mjs 使用同一次成功的 JP 来源刷新，完成原创导入后追加翻唱。已有标题版本排除和单独排除继续生效。

2026-10-13 按用户指定的[萌娘百科翻唱曲列表](https://zh.moegirl.org.cn/BanG_Dream!%E7%BF%BB%E5%94%B1%E6%9B%B2%E5%88%97%E8%A1%A8)核对线上缺失的原唱。主列表 354 条游戏曲目的原唱栏没有覆盖剩余 19 个未填写版本；继续读取其直接链接的[额外歌曲](https://zh.moegirl.org.cn/BanG_Dream!%E9%A2%9D%E5%A4%96%E6%AD%8C%E6%9B%B2)逐曲「原唱」信息框，核对后保存 bandori-moegirl-original-credits.json（只包含事实、精确歌曲/版本 ID 和来源锚点）。铃木木乃美复用既有「鈴木このみ」标签；成海萌奈保留 CV 名义；ブレンド・A 使用来源明确的组合名义，不把组合成员另加成原唱。运行 `node scripts/metadata/bandori-original-credits-update.mjs` 预览，`--apply` 执行；仅补充仍缺失的对应版本，已填写的歌手、人工标签或原唱证据一律保留，标签名称匹配存在歧义则跳过。执行时保存本地备份及 library_history，原有歌曲标签、版本 ID、备注和资源不变，重复执行不再写入。此批次为用户指定来源的原唱补全，不改变每周同步先显示「未添加」的规则。

后续每次邦多利同步，在翻唱导入后、同一曲库事务内自动补全萌娘百科原唱。`moegirl-bandori.mjs` 在事务外按 robots.txt、限速和一天 HTTP 缓存读取主列表及额外歌曲页，只解析明确的「原唱」栏，不使用唱片／联动「演唱」栏；解析支持模板容器、表头跨行跨列和 HTML 实体。按已关联的来源作品 ID、Bestdori 歌曲 ID（可用时）及曲名交叉匹配；不抹去感叹号等实质曲名差异。仅更新仍为空或占位「未添加」的版本，有已填歌手名、歌手标签或原唱证据就跳过。原唱缺失、冲突、无法可靠拆分的复合署名及标签歧义均保留「未添加」；来源读取失败只记录失败，不阻断邦多利同步，不用过期缓存补全。已核对的 19 条名称转换继续复用，其他姓名保留来源写法。来源快照写入 `bang-dream-originals/moegirl-original-credits.json`，补全、未匹配及来源失败统计进入 `cover-import-review.json` 的 `originalCreditImport`，变更前保存 library_history；重复同步不新增版本或覆盖已有填写。

用户将正式收录范围收紧为明确标注原创。完整策略见 [bandori-original-strategy.md](bandori-original-strategy.md)。运行 `node scripts/metadata/bandori-original-sync.mjs`，每日任务须使用这个命令，不带 `--from-snapshot`。它重新验证来源，筛选原创并生成增量、历史报告和可入库 catalog。`--from-snapshot` 仅用于基于已采集数据建立基线，不能当作每日刷新。

# 翻唱录入同名规则（2026-10-10）

Moenotes 与 Bestdori/BanG Dream! 翻唱导入共用以下规则：优先按来源 ID 或人工合并后的 additionalIds 复用歌曲。来源尚未关联且歌名与库内或本批次歌曲完全一致时（区分大小写、标点、空格），暂缓新增歌曲及版本；同名不能作为同一作品的证据。核对原唱、作品及来源后再决定复用还是独立录入。已有版本不再补建空白歌手版本，人工歌手和资源关联继续保留。

暂缓项目写入 metadata_reviews，并输出 bang-dream-originals/cover-import-review.json。自动同步使用已发布的 current 代码，BANDORI_OUTPUT_ROOT 指向持久化目录。此规则不自动合并或删除历史数据。

