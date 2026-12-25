# 第 6 步：企划导入

> 状态：已实施（2026-12-04）。总体设计见 [redesign.md](redesign.md)；独立发布包与 systemd 部署见 [企划导入部署说明](../ops/workers/README.md#企划导入)。

## 1. 目标与边界

六个企划（LoveLive!、BanG Dream!、IDOL M@STER、符号系、坂道系、iLiFE!）的外部数据库给本站提供**歌曲基准**：一首歌叫什么、谁唱的、有哪些别名、属于哪个企划。导入程序只做一件事：**把基准里还没导入过的歌交给本站新建**。

| 事情                                                  | 谁做                               |
| ----------------------------------------------------- | ---------------------------------- |
| 采集外部数据库，整理成歌曲列表                        | 导入程序 `apps/importer`           |
| 同一企划多个来源之间的去重（如 Bestdori 与 Moenotes） | 导入程序                           |
| 判断哪些歌已经导入过、新建歌曲                        | 本站                               |
| 安排什么时候采集、在网页上查看与触发                  | 本站                               |
| 资源挂到歌曲上、找出重复的歌                          | 本站的对齐模块（以后做，不在本步） |

几条原则：

- **只新建，不更新。** 导入过的歌（按外部编号）以后不再碰：人工改了什么都保留；外部数据库后来的修正也不会自动进来。
- **导入的歌直接算已审核。** 审核只用来确认机器的判断（见 redesign.md §4）；导入的数据来自人整理的数据库，导入前也在预览里确认过。
- **重复的歌直接删除。** 跨来源没对上而重复进来的歌，在编辑模式里删掉多余的那首。导入来的歌删除后只是隐藏，编号保留，不会再导入；可以在审核页恢复（§4.6）。
- **导入程序与本站只通过 HTTP + API Key 往来**，代码上只能引用 `packages/*`，不能引用 `apps/server`（`scripts/check-repository` 检查）。
- **导入程序主动连本站，本站从不连导入程序。** 导入程序不开端口，放在哪台机器都可以。

## 2. 歌曲编号 `external_ref`

`songs.external_ref`（已有，唯一）记这首歌在外部数据库里的编号，统一写成 `来源:类型:编号`。

本站的歌是「曲名 + 演唱者」一条，所以编号对应的是外部数据库里的**演唱版本**，而不是曲目：

| 企划        | 来源                                       | 一首歌 =                                         | 编号                                                 |
| ----------- | ------------------------------------------ | ------------------------------------------------ | ---------------------------------------------------- |
| LoveLive!   | LL-Fans（ll-fans.jp）                      | 一首曲目的一个原唱演唱者（见 §3.1）              | `llfans:song:<songId>:artist:<variantId>`            |
| IDOL M@STER | fujiwarahaji（`api.fujiwarahaji.me/v4`）   | fujiwarahaji 的一首歌（演唱者为它关联的偶像）    | `fujiwarahaji:music:<songId>`                        |
| BanG Dream! | Bestdori（ガルパ）                         | 一首歌（固定一个乐队）                           | `bestdori:music:<id>`                                |
| BanG Dream! | Moenotes（Our Notes，`metadata.bdon.moe`） | 一首歌；与 Bestdori 是同一首的并进 Bestdori 那首 | `moenotes:music:<id>`                                |
| iLiFE!      | iTunes 日本区                              | 规范化曲名和演唱署名                             | `ilife:music:<曲名摘要>:<署名摘要>`                  |
| 坂道系      | 坂道DB、N46DB                              | 坂道DB 的歌曲编号，或 N46DB 的目录和曲号         | `sakamichidb:music:<id>` / `n46db:<目录>:<songcode>` |
| 符号系      | iTunes 日本区、SEKAIWEEK                   | 团体署名和规范化曲名相同的发行版本合并           | `ikonoijoy:music:<摘要>`                             |

同一曲目的几个演唱版本用同曲组关联：导入程序给出组编号（如 `llfans:song:<songId>`），本站换算成 `songs.group_id`。

## 3. 导入程序 `apps/importer`

```
apps/importer/
  src/
    model.ts          交给本站的数据结构、采集器接口
    http.ts           对外部网站的请求：串行限速、超时、识别拦截页、本地缓存
    atlas.ts          调本站接口（API Key）
    worker.ts         常驻：心跳、领任务、执行、上报
    cli.ts            命令行：worker / run <企划> [--dry-run] [--out 文件]
    sources/
      index.ts        已接入的企划
      lovelive.ts     LL-Fans
      bandori.ts      Bestdori + Moenotes 与合并
      imas.ts         fujiwarahaji
      ilife.ts        iTunes 日本区
      sakamichi.ts    坂道DB + N46DB
      ikonoijoy.ts    iTunes 日本区 + SEKAIWEEK
  test/               用保存的数据离线测试；worker.check.mjs 对真实的本站接口（PGlite）跑完整流程
```

代码边界：`apps/importer/src` 不能引用 `apps/server`（ESLint `no-restricted-imports`），只能通过 HTTP 调本站接口。不依赖任何 npm 包，用 Node 直接运行 TypeScript 源码。

各来源统一输出：

```ts
interface ImportSong {
  ref: string; // 外部编号，见 §2
  group: string | null; // 同一曲目的版本共享
  title: string;
  artists: string[]; // 按来源顺序填写演唱署名，每项保留原名
  aliases: string[]; // 其他语言标题、来源给的别名
  categories: string[][]; // 分类路径，每条从上级到下级，如 [["偶像大师", "シンデレラガールズ"]]；只有一层时就是一个元素
  note: string; // 来源链接等
}
```

一次采集的结果称为**目录**：`{ source, songs: ImportSong[], artists?: ImportArtist[], reviews: Review[], failures: Failure[] }`。`artists` 是这个企划的演唱者对照，`interface ImportArtist { name: string; aliases: string[] }`：`name` 是歌曲 `artists` 里会出现的名字，`aliases` 是同一个演唱者的其他名字（声优、全名等），用于 `artist:` 搜索。`reviews` 记录采集原因，每条随附对应歌曲的字段，`failures` 是采集失败的页面或接口。

### 3.1 各企划的采集

采集规则沿用旧代码（git `841344d^` 的 `apps/server/src/modules/metadata/sources/`），只保留「读出歌曲目录」的部分，去掉写曲库、对账、人工覆盖记录等逻辑。

- **LoveLive!**（已完成）：LL-Fans 在 2026-12 改版后不再公开 GraphQL 接口（`/api/graphql` 返回 404），改为：
  - 曲目列表：第 1 页嵌在 `/data/song` 页面里，之后用 `/data/song/pages?page=N`（JSON，每页 20 首）；采集中总数变化就整次停下。
  - 每首歌读 `/data/song/<id>` 页面里服务端嵌入的数据（系列、各版本与演唱者），页面在本地缓存 30 天，平时只需抓新歌的页面。单页失败记进 `failures` 继续；被拦截就整次停下。
  - 只收原唱：LL-Fans 标了 `isOriginal` 的版本全收（如 Liella! 两位成员同时发行的两个版本、START:DASH!! 的 3 人版与 μ's 版），一个都没标的（较新的曲目）取编号最小的具名版本，与旧代码一致。每个原唱版本取 `artistVariant.displayName`，按来源的顿号「、」分成多项，保留人名里的空格和「・」「/」。例如「絢瀬絵里、東條 希」存两项，组合名「μ's」存一项。LL-Fans 把组合成员的 solo 写成「高海千歌 from Aqours」，导入时去掉「 from 组合」只留成员名，和其他版本的写法一致，`artist:高海千歌` 才能按完整名字对上。同名演唱者合并为一首，同一曲目的几个原唱版本同组。个人 Mix、其他组合的翻唱版、TV size、Off Vocal 都不收。2026-12-04 实测 921 首曲目得到 933 首歌；与旧做法（只取编号最小）相比改正了 3 首（ホップ・ステップ・ワーイ！、Jump up HIGH!!、Eternalize Love!! 原先挑成了翻唱版）。
  - 分类：LL-Fans 的每个系列一条路径「LoveLive! › 系列名」（如「LoveLive! › ラブライブ！」）；没有系列的只挂「LoveLive!」。
  - 不收：249（人工排除）、625（广播体操），沿用旧约定。
  - 演唱者：每次读 `/data/cast` 一页（声优和各自配过的角色），每个角色一行，别名是配过它的声优；换过声优的（如優木せつ菜）历任都列上，按来源顺序。派生角色（ヨハネ、竜崎クロウエル 等）照样各一行。スクールアイドルミュージカル（系列编号 5）每年公演换演员，歌署的是「演员（角色役）」：角色名本身不建行（会把各届演员的歌混在一起），改为每位演员和她演过的每个角色各建一行「演员（角色役）」，别名是演员名和角色名，和歌上的署名对得上。2026-12-20 实测 138 行，其中音乐剧 36 行；试验站 14 个「（…役）」署名对上 12 个，对不上的两个（椿マドカ、滝沢キョウカ）LL-Fans 的声优列表里没有这个角色。
- **BanG Dream!**（已完成）：
  - Bestdori（ガルパ）：`/api/songs/all.7.json` 与 `/api/bands/all.1.json`，只取日服已上线的。`normal` 为原创，`anime`（翻唱）与 `tie_up`（联动）算进翻唱区；演唱者数组存入 `bandId` 对应的完整乐队名，合唱乐队名里的「×」拆成多项（每方一项，按原顺序），`bandId` 24「コラボレーション」只是分类，不当演唱者（交给人看）。「[FULL] …」「[超高難易度 SPECIAL] …」是同一首歌的另一张谱面，同一乐队已有这首就不另收；同一乐队的同名歌重复录入时只收第一首，记入「已自动处理」。
  - Moenotes（BanG Dream! Our Notes 日服，`metadata.bdon.moe/jp/master/`）：读 `MasterLiveMusic`、`MasterBand`、`MasterLiveMusicCategory`、`MasterText`（缓存 1 天）。优先取 `bandNameTextID` 的完整署名。只有乐队编号时，按来源顺序存入各支乐队的名字，每支一项。署名里的「×」拆成多项（每方一项，按原顺序），「・」「/」「、」可能是名字的一部分，不拆。拆不准的个别署名（如 `Mi×Nori=Tea`）导入后由人手改。分类「オリジナル」为原创，バーチャル / J-POP / アニメ / ゲーム 算进翻唱区，其他分类（如「その他」）交给人看。目前没有角色独唱版（`anotherVocalIDs`）；按 LoveLive! 只收原唱的口径，以后出现也不收。
  - 合并：先放 Bestdori，再放 Moenotes；标题或别名完全一致（NFC、去首尾空格）且演唱者（拆开后逐项按顺序）相同才算同一首，别名并入、编号沿用 Bestdori 的。命中多首时把候选编号放进 `matches`，留给管理员决定是否收录。只命中一首但原创、翻唱判断不一致时，沿用 Bestdori 的分类并记入「已自动处理」。不同乐队唱的同一首翻唱各算一首，不建同曲组。
  - 演唱者：Bestdori 读 `/api/characters/main.3.json`（主要角色，`characterType` 为 `unique`），再逐个读 `/api/characters/<id>.json` 的 `profile.characterVoice` 取声优（缓存 30 天，约 40 次请求）；Moenotes 读 `MasterCharacter`，名字、简称和声优用 `MasterText` 换成文字，声优去掉「CV. 」前缀，「ドロリス / 三角 初華」这样的名字按「 / 」拆成两个。每个角色的全名各一行（别名是其他全名和声优），短名、昵称各一行（别名是全名和声优），因为曲库里个人署名多半只写名（沙綾、レイヤ）。没有声优的角色不交；同一个短名对上两个不同角色时这个短名不交。两个来源都有的角色合成一行。2026-12-19 实测 119 行。
  - 分类：原创「BanG Dream! › BanG Dream!原创曲」，翻唱「BanG Dream! › BanG Dream!翻唱曲」；选「BanG Dream!」时两类都有。
  - 2026-12-04 实测：Bestdori 日服 823 首、Moenotes 100 首，合并后 878 首（28 首 Moenotes 并进 Bestdori），需要人看 4 条。
- **IDOL M@STER**（已完成）：fujiwarahaji v4 API（数据 CC BY-NC 4.0）。
  - 目录 `list?type=music` 只收 8 个品牌：876、765AS、SideM、アイマス合同、シャイニーカラーズ、シンデレラガールズ、ミリオンライブ！、学園アイドルマスター；cover、remix 不收。已核实的重复编号 7938→3484、8065→3506 只留前者。
  - 每首读 `music?id=`（缓存 30 天），按 `member[]` 的顺序取偶像名，每人一项并去重。只列声优时取声优名。两者都缺时用空数组，照常收录，在「信息不全」中补演唱者。旧代码在没有 `member` 时还会查唱片、演出和网页，这一版先不做。
  - 关联偶像正好是某个组合的全部成员时（不看顺序），演唱者只写组合名，如「アルストロメリア」；多一人或少一人都照写成员名。组合来自 `list?type=unit`，每次读一次，只用 2–10 人的。名字去掉结尾的「（初代）」，`&amp;` 还原成 `&`。同一批成员有两个组合名的（如 ストロベリーポップムーン / シグナル）写成员名；电台节目、班级、活动名义、和 BanG Dream! 重名的「彩」、其他企划的组合（Liella! 等）不当组合（见 `imas.ts` 的 `unitsByMembers`）。2026-12-25 实测 2069 首里 567 首写组合名。
  - 关联偶像超过 10 人的（全员曲、总主题曲，如《お願い！シンデレラ》关联 109 人），演唱者数组只存品牌名。
  - 2026-12-04 实测：2039 首，没有演唱者的 20 首，写品牌名的 124 首，最长的演唱者 63 字。
  - 分类：「偶像大师 › 品牌名」（如「偶像大师 › シンデレラガールズ」）。
  - 演唱者：每次读 `list?type=idol` 一次（全部偶像和声优），每个偶像一行，别名是 `cv`；没有声优的（vα-liv 的 3 人等）不交。上面用到的组合也各一行，别名是全部成员和他们的声优（初代和现任合成一行），这样 `artist:大崎甘奈` 能搜到写组合名的歌。2026-12-25 实测 497 行，其中组合 237 行。

- **iLiFE!**（`ilife`）：只查日本区 iTunes 艺人 1578837625，复用符号系的限速和缓存。过滤伴奏、演出盘、出场 SE 和语音版。单曲、专辑及年份重录合并，保留原名为别名。曲名中的「成员名ソロ曲」和「成员名 solo ver.」拆为个人署名，和同曲团体版共用同曲组。合作曲按 iTunes 的联合署名拆分。预览用 `pnpm importer run ilife --dry-run`。

- **坂道系**（`sakamichi`）：读取 [坂道DB](https://sakamichi-db.com/group/group-detail_songs.php?id=1) 五团目录及 [N46DB](https://n46db.com/songs/all-songs-list.php) 三张全曲表。按发行时期和来源标签区分欅坂46、櫻坂46、けやき坂46、日向坂46，保留乃木坂46 和坂道選抜。团名作署名，只有明确标为 Solo 的才附成员，Center 不当作演唱者。
  - 按团体和规范化曲名合并，兼顾旧欅坂两表交叉收录、异体字和罗马字别名。跳过 Overture 和未定曲名。多重匹配留待核对。定时采集会查询本站已用的 N46DB 编号，主站补录后继续沿用。离线预览用 `pnpm importer run sakamichi --dry-run`，不查询本站时优先显示坂道DB 编号。

- **符号系**（`ikonoijoy`）：[iTunes Lookup](https://performance-partners.apple.com/search-api) 查日本区 =LOVE、≠ME、≒JOY 和イコノイジョイ四个艺人，按唱片编号分批查曲目，按歌曲署名归团。排除演唱会、伴奏、Overture、TV 短版和 THE FIRST TAKE。请求节奏单独限制，见下文「请求节奏」。发行超过 30 天的批次缓存 30 天，其余缓存 1 天。
  - [SEKAIWEEK](https://the0ries.com/ikonoijoycenter/) 按团体章节补未配信曲和标题别名，不把 Center 当歌手。两站同团同曲共用编号，取署名数组和规范化曲名的 JSON 的 SHA-256 前 32 个十六进制字符。上游实质改名或改署名可能产生新编号，预览时注意核对。
  - 先运行 `pnpm importer run ikonoijoy --dry-run`。迁移后默认关闭，启用后每 24 小时采集。B 站自动挂歌要求保留团名符号，同名曲需要独立的曲名与署名。多首同时匹配留给人工处理。

**演唱者**：LoveLive!、BanG Dream! 和偶像大师三个企划的目录都带上 `artists`（§3 开头），只用于 `artist:` 搜索。品牌名不交，组合名只有偶像大师交；声优名除去「CV. 」前缀外保留来源原文；同名（忽略大小写、全半角和空白）的行合并别名。演唱者对照每次整份交，不受「只读新歌」影响；本站按名字找，已有的不动。

**只读新歌**：导入过的歌以后不再碰，所以采集前先问本站已有哪些编号（`/api/import/known`），LoveLive! 只读新曲目的页面、偶像大师只读新歌的详情，平时一次更新只有几次到几十次请求；只交新歌时目录带上 `total`（已导入的 + 这次的）。本地 `run` 没设本站地址或加 `--full` 时全部读。BanG Dream! 是整表下载，不受影响。

请求节奏：默认串行、两次请求开始至少隔 1.5 秒（`IMPORTER_CONCURRENCY`、`IMPORTER_INTERVAL_MS` 可调，开发时初次全量可以放快），单次超时 60 秒；查 iTunes 时两次请求至少隔 4 秒，返回 429 就等一分钟再试（`IMPORTER_ITUNES_INTERVAL_MS`、`IMPORTER_ITUNES_BACKOFF_MS` 可调）；页面缓存在 `IMPORTER_CACHE`（默认 `.cache/importer`）。只读元数据，不读媒体和歌词。

### 3.2 运行方式（已完成）

```sh
# 常驻（服务器上一个 systemd 服务，见 ops/workers/）
ATLAS_URL=https://… ATLAS_API_KEY=atk_… pnpm importer worker
# 手动跑一次：只打印，不交给本站；--out 把目录写成 JSON
pnpm importer run lovelive --dry-run --out lovelive.json
```

1. 每 60 秒发一次心跳，告诉本站自己在线、版本号、能做哪些企划（`import:<企划>`）。
2. 向本站领任务。没有任务或连接失败时，等 30 秒再领。做完一个任务后立即领下一个。
3. 领到「采集某企划」后执行，最多每 5 秒报一次进度（`{done, total}`）。本站答复任务已不归自己（`JOB_LOST`，如被管理员取消）时，到下一次报进度就停下，不交目录、不报失败，接着领下一个任务。
4. 采集完把目录交给本站（本站挑出新歌，见 §4.3），再报结束；出错报失败，不影响下一个任务。
5. 收到 SIGINT / SIGTERM 时立即停止等待并退出。

## 4. 本站要加的东西

### 4.1 导入程序与 API Key（已完成）

**一个 API Key 就是一个工作程序**（原来叫导入程序）：生成 Key 就是登记一个导入程序，Key 的名字就是它的名字；吊销 Key 就是去掉这个导入程序。

- 表 `api_keys`：`id`、`name`、`key_hash`、`scopes`、`created_by`、`created_at`、`last_used_at`、`revoked_at`，以及心跳记下的 `version`、`capabilities`、`last_seen_at`。明文形如 `atk_…`，只在生成时返回一次，库里只存哈希。
- 请求头用 `Authorization: Bearer atk_…`。在「导入」页添加工作程序时至少勾选一项权限，多项可以合用。操作日志按 `key:<id>` 记录。权限不足返回 403 `KEY_FORBIDDEN`，确认导入、撤回、订阅管理等只接受登录账号的接口返回 403 `KEY_NOT_ALLOWED`。

| 权限                 | 用法                                                           |
| -------------------- | -------------------------------------------------------------- |
| 企划导入（`import`） | 领 `import` 任务，查已有编号，提交企划目录。                   |
| 人声检测（`vocal`）  | 读取待检测资源，更新资源的 `vocal` 字段和分数。                |
| 收录（`collect`）    | 收录视频、新建歌曲和挂歌。见[收录与审核 API](key-api.md)。     |
| 审核（`review`）     | 读取审核队列、通过或排除资源。见[收录与审核 API](key-api.md)。 |

- 工作程序接口（心跳、领任务、报进度）只能用 Key 调，本站按 Key 认人：领任务、报进度都核对是不是同一个 Key，别的 Key 或管理员登录都冒充不了。导入程序不再自己报名字（去掉 `IMPORTER_NAME`）。
- 接口（管理员）：`POST /api/keys {name, scopes}`（添加导入程序）、`DELETE /api/keys/:id`（吊销，立即失效并从列表消失）、`GET /api/workers`（已登记的导入程序：未连接 / 在线 / 离线，3 分钟内有心跳算在线）。

### 4.2 导入程序接口（通用的「外部工作程序」协议，已完成）

这组接口不只给企划导入用，以后 karalive / bilikara 收录等独立进程也用同一套。

| 方法               | 路径                            | 说明                                                                          |
| ------------------ | ------------------------------- | ----------------------------------------------------------------------------- |
| POST               | `/api/workers/heartbeat`        | `{ version, capabilities: ["import:lovelive", …] }`，记下在线时间             |
| POST               | `/api/workers/jobs/claim`       | 请求体为 `{}`，有可领任务返回 200 和任务，没有返回 204                        |
| PATCH              | `/api/workers/jobs/:id`         | 报进度 `{ progress }`，或结束 `{ status: "done" \| "failed", error? }`        |
| GET                | `/api/workers/vocal/candidates` | 人声检测程序读待检测资源（公开、可用、`vocal` 为 `unknown`），需 `vocal` 权限 |
| POST               | `/api/import/catalogs`          | 交一次采集的目录 `{ jobId, source, songs, artists, reviews, failures }`       |
| GET / PUT / DELETE | `/api/workers/storage/:name`    | 这个 Key 自己的 JSON 存储（换机器不丢状态），见 redesign.md「第四批」         |

- 任务存在表 `worker_jobs`：`id`、`kind`（如 `import:bandori`）、`label`、`params`、`status`（queued / running / done / failed / stopped）、`requested_by`、`worker`、`attempts`、`run_id`、`result`、`error`。同种类已有排队或进行中的任务时不重复建。
- 工作程序只领心跳里报过的种类。本站在领取时查询队列并立即答复。只有领走任务的工作程序能报进度与结束。
- 公开的 `GET /api/library` 不再返回 `vocalScores`；人声检测程序从候选接口读取待检测资源及已有分数，编辑者仍可通过 `GET /api/library?all=1` 取到分数。
- 领走后 10 分钟没有进度视为中断：运行记录标为失败，任务回到队列；同一任务领过 3 次仍中断就直接失败。本站重启不影响外部任务。
- 取消（管理员，`POST /api/workers/jobs/:id/stop`，返回任务）：排队中或进行中的任务改为 `stopped`，不算失败、不会重新排队，进行中的运行记录显示「已停止」；已经结束的任务不动，照原样返回。取消后马上可以再建同种类的任务。工作程序再报进度、结束或交这次的目录都得到 409 `JOB_LOST`。取消时本站已经在处理交来的目录，这份目录照常保存。不影响定时采集的时间。
- 管理员接口：`GET /api/workers`（在线与否：3 分钟内有心跳）、`GET /api/workers/jobs`、`POST /api/workers/jobs {kind, label?, params?}`、`POST /api/workers/jobs/:id/stop`。
- 任务的进度（`{done, total}` 等数字）与结果同时写进状态页已有的 `task_runs`（新增 `kind = 'job'`），所以状态页的「后台任务」「最近动态」自动显示导入。

### 4.3 目录与导入（已完成）

导入程序的 Key 可以交目录和查询已有编号。预览、确认、放弃、忽略与恢复需要管理员账号。

| 方法   | 路径                               | 说明                                                                                          |
| ------ | ---------------------------------- | --------------------------------------------------------------------------------------------- |
| POST   | `/api/import/catalogs`             | 导入程序交目录 `{ source, jobId?, songs, artists?, reviews?, failures? }`                     |
| GET    | `/api/import/known?prefix=`        | 本站已有的外部编号（含已排除的），如 `prefix=fujiwarahaji:music:`；导入程序据此只读新歌的详情 |
| GET    | `/api/import/catalogs/:id`         | 查看任意状态的目录明细                                                                        |
| POST   | `/api/import/catalogs/:id/apply`   | 确认导入                                                                                      |
| POST   | `/api/import/catalogs/:id/discard` | 放弃这次（下次采集还会再列出来）                                                              |
| PUT    | `/api/import/sources/:id/ignored`  | 传 `{ ref }` 忽略人工核对项，成功返回 204                                                     |
| DELETE | `/api/import/sources/:id/ignored`  | 传 `{ ref }` 恢复已忽略的编号，成功返回 204                                                   |

本站收到目录后：

1. 逐首校验（`ref` 格式 `来源:类型:编号`、曲名必填、每条分类路径 1–8 层、分类名不能为空），有一首不合法就整份不收，错误里写明第几首。同一份目录里编号重复的只留第一首，其余记进「已自动处理」。
2. 演唱者（`artists`，最多 5000 个，名字必填、每个最多 50 项别名）同样先校验，不合法整份不收。校验通过后立即按名字补建：名字忽略大小写、全半角和空白比对，站内没有的才建，已有的一律不动（人手改过的别名不会被覆盖），同一份里重名的只建第一个。演唱者只用于搜索、不在页面上显示，所以不随新歌等确认，没有新歌的目录也会补建。
3. 按编号挑出**新歌**：编号已存在的（含已排除的）不再列出。
4. 没有新歌时直接记为 `completed`。有新歌时存成待确认目录，同一企划之前还没处理的目录标为「已被取代」。
5. 有新歌时，企划已开启自动导入且本次采集没有失败就直接导入。其余待确认目录由管理员决定导入或放弃。
6. 导入：每 200 首一个事务，新歌写成已审核，`external_ref` 只能在新建时写入、之后不能改。同曲组按组编号算出本站的 `group_id`。**分类路径逐层按名字或别名找**（忽略全角半角与大小写，所以站内改过名、旧名留作别名的分类也能对上）：名字或别名命中就复用该分类，保留站内原有的上级。找不到时，新建在路径的上一层下面。歌挂到路径上的每一层。导入过程中被别人先建了同编号的，算作已有。中途出错时已写入的保留，目录回到待确认，再导入时它们算作已有。

### 4.4 安排采集（已完成）

- 表 `import_sources`：`lovelive`、`imas`、`bandori`、`ikonoijoy`、`sakamichi`、`ilife` 六行，`enabled`（默认关）、`interval_hours`（默认 168，符号系、坂道系和 iLiFE! 为 24）、`auto_import`（默认关）、`last_requested_at`。
- 接口：`GET /api/import/sources`（含每个企划最近一份目录的摘要）、`PATCH /api/import/sources/:id`、`POST /api/import/sources/:id/run`（立即采集）。
- 现有的后台循环（每 5 分钟一轮）顺带检查：启用且到期的企划建一个 `import:<企划>` 任务（`params.source` 为企划）。导入程序只执行任务，不自己定时。

### 4.5 网页：「导入」页（管理员，已完成）

页头「导入」（`views/ImportView.vue`），有采集在跑时 4 秒刷新一次，否则 15 秒，页面不可见时不刷新。

- **导入程序**：每行一个导入程序（名称、未连接 / 在线 / 离线、版本、最近心跳、吊销）。「添加导入程序」弹窗：填名称 → 生成 API Key，弹窗原地显示一次性的明文和复制按钮。
- **企划曲库同步**（LoveLive!、BanG Dream!、偶像大师）每个一行：
  - 名称旁显示「排队中 / 采集中」或「待确认 N 首」；右侧「定时采集」开关与「立即采集」（没有在线的导入程序也能点，任务排队等它上线）；
  - 采集中显示进度槽（已处理 / 总数、百分比）；否则显示上次采集的目录数、新歌数、需人工核对、失败与处理结果，上次任务失败时显示原因；右侧自动导入、采集间隔；
  - 打开最近目录可查看新歌、需人工核对、信息不全、已自动处理和失败。有新歌待确认时可选择导入或放弃。人工核对项可忽略、恢复，或在新建歌曲时把 `ref` 传给 `song.create` 的 `externalRef`。LL-Fans 没有带演唱者的版本时用 `llfans:song:<id>`。

### 4.6 歌曲删除与排除

歌曲不设审核队列。删除一首导入来的歌时，本站只把它标成已排除，不删记录；它列在审核页的「已排除」里（和资源放在一起），可以撤销。没有外部编号的歌直接从库里删掉。

- 已排除的歌不在曲库中显示，收录资源时也不会自动关联到它；编号保留，不会再导入。
- 删歌时，歌上的资源全部取下，成为未挂歌的资源，状态不变；可以再挂到保留的那首歌上，也可以在删歌前先移过去（现有的「移动资源」）。
- 跨来源重复的歌，删除前可以在编辑模式里把它的写法加到保留那首的别名里，方便以后搜索和匹配。

### 4.7 放宽审核规则（redesign.md §4）

- 登录用户手动添加的资源一律写成已审核；去掉添加弹窗里的「直接标为已审核」与接口的 `review` 字段。
- 编辑模式里普通账号的修改与新建直接生效，不再写成未审核。
- 订阅扫描收录的仍是未审核。

## 5. 不做的

- 不更新导入过的歌；外部修正以后如需要，做成「来源有变化」的建议列表，由人决定。
- 不删除：外部数据库里消失的歌，本站不处理。
- 不做歌曲重定向 / 合并；重复的删掉多余的那首。
- 资源与歌曲的对齐、疑似重复检测放到以后的对齐模块。

## 6. 实施顺序

1. 本站：放宽审核规则（§4.7）；歌曲排除（§4.6）；API Key；`worker_jobs` 与工作程序接口；`import_sources`、`import_catalogs` 与目录接口。（已完成）
2. 导入程序骨架：心跳、领任务、上报，`--dry-run`。（已完成）
3. 先接 LoveLive!（llfans），把整条链路跑通；再接 BanG Dream!（Bestdori + Moenotes 与合并）和 IDOL M@STER（fujiwarahaji）。（已完成）
4. 网页「导入」页。（已完成）

每一项都按现有测试原则写行为测试：来源用保存的接口快照，本站用 PGlite。
