# 第 6 步：企划导入

> 状态：设计稿，待确认。总体设计见 [redesign.md](redesign.md)。

## 1. 目标与边界

三个企划（LoveLive!、BanG Dream!、IDOL M@STER）的外部数据库给本站提供**歌曲基准**：一首歌叫什么、谁唱的、有哪些别名、属于哪个企划。导入程序只做一件事：**把基准里还没导入过的歌交给本站新建**。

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
- **重复的歌用排除处理。** 跨来源没对上而重复进来的歌，在审核页把多余的那首排除。被排除的歌保留编号，不会再导入；撤销排除可以恢复。删除则会在下次同步时重新导入，规则与资源一致。
- **导入程序与本站只通过 HTTP + API Key 往来**，代码上只能引用 `packages/*`，不能引用 `apps/server`（`scripts/check-repository` 检查）。
- **导入程序主动连本站，本站从不连导入程序。** 导入程序不开端口，放在哪台机器都可以。

## 2. 歌曲编号 `external_ref`

`songs.external_ref`（已有，唯一）记这首歌在外部数据库里的编号，统一写成 `来源:类型:编号`。

本站的歌是「曲名 + 演唱者」一条，所以编号对应的是外部数据库里的**演唱版本**，而不是曲目：

| 企划        | 来源                                     | 一首歌 =                                              | 编号                                                                          |
| ----------- | ---------------------------------------- | ----------------------------------------------------- | ----------------------------------------------------------------------------- |
| LoveLive!   | llfans（GraphQL）                        | 歌曲的一个 `songVersion`（对应一个演唱组合）          | `llfans:version:<songVersionId>`                                              |
| IDOL M@STER | fujiwarahaji（`api.fujiwarahaji.me/v4`） | 歌曲在唱片 / 演出里的一个演唱组合                     | `fujiwarahaji:music:<songId>:unit:<组合编号>`（无组合时为成员编号排序后拼接） |
| BanG Dream! | Bestdori                                 | 歌曲的默认演唱乐队                                    | `bestdori:music:<id>`                                                         |
| BanG Dream! | Moenotes（`metadata.bdon.moe`）          | 歌曲的默认演唱，或一个角色独唱版（`anotherVocalIDs`） | `moenotes:music:<id>`、`moenotes:music:<id>:vocal:<characterId>`              |

同一曲目的几个演唱版本用 `songs.group_id` 关联，值是曲目的编号（如 `group:llfans:song:<songId>`）。

## 3. 导入程序 `apps/importer`

```
apps/importer/
  src/
    sources/
      lovelive/       llfans
      imas/           fujiwarahaji
      bandori/        bestdori、moenotes、合并
    catalog.ts        各来源统一输出的歌曲结构
    atlas.ts          调本站接口（API Key）
    worker.ts         常驻：心跳、领任务、执行、上报
    cli.ts            手动：pnpm importer run <企划> [--dry-run]
  test/               用保存的接口快照离线测试
```

各来源统一输出：

```ts
interface ImportSong {
  ref: string; // 外部编号，见 §2
  group: string | null; // 同一曲目的版本共享
  title: string;
  artist: string; // 演唱者显示名（组合名，或成员名用「、」连接）
  aliases: string[]; // 其他语言标题、来源给的别名
  tags: string[]; // 标签名，如企划名、系列 / 组合名
  note?: string; // 来源链接等
}
```

一次采集的结果称为**目录**：`{ source, songs: ImportSong[], reviews: Review[], failures: Failure[] }`。`reviews` 是需要人看的情况（见下），`failures` 是采集失败的页面或接口。

### 3.1 各企划的采集

采集规则沿用旧代码（git `841344d^` 的 `apps/server/src/modules/metadata/sources/`），只保留「读出歌曲目录」的部分，去掉写曲库、对账、人工覆盖记录等逻辑。

- **LoveLive!**：llfans GraphQL 分页读歌曲与 `songVersions`，再读 `artistVariants` 得到演唱组合与系列名。每个 `songVersion` 一首歌；标签为「LoveLive!」与系列名（如「虹ヶ咲」）。
- **IDOL M@STER**：fujiwarahaji 读歌曲目录，再读每首歌的唱片 / 演出录音，按出现过的演唱组合拆成版本。标签为「偶像大师」与品牌（765、シンデレラ……）。
- **BanG Dream!**：
  - Bestdori 读全部歌曲；Moenotes 按区域读歌曲、乐队、角色、多语言文本与分类表；角色独唱版单独记一条。
  - 分类沿用旧口径：Bestdori `normal` 为原创、`anime` 为翻唱、`tie_up` 为联动；Moenotes 只有「オリジナル / Original」确定为原创，其余分类当曲风。翻唱区为：类型是翻唱，或 Bestdori `tie_up`，或 Moenotes 分类为バーチャル / J-POP / アニメ / ゲーム。原创加标签「BanG Dream!」，翻唱加「邦多利翻唱」。
  - **跨来源合并**：先放 Bestdori，再放 Moenotes。Moenotes 的一条，标题或别名与已有某首**完全一致**（只做 Unicode NFC 与去首尾空格），且**演唱者组合完全相同**，就算同一首：别名并入，编号沿用 Bestdori 的。否则单独成一首。
  - 需要人看的情况写进 `reviews`：命中不止一首（跨库匹配有歧义）、同名但演唱者不同、两边对原创 / 翻唱判断不一致、找不到演唱者。

请求节奏：每个来源串行请求，间隔 1–2 秒，响应缓存一天（`--refresh` 跳过缓存）。只读元数据，不读媒体和歌词。

### 3.2 运行方式

导入程序常驻运行（服务器上一个 systemd 服务），环境变量给出本站地址和 API Key：

1. 每 60 秒发一次心跳，告诉本站自己在线、版本号、支持哪些企划。
2. 长轮询领任务（最多等 25 秒）。没有任务就继续等。
3. 领到「采集某企划」后执行，每处理一批向本站报一次进度。
4. 采集完把目录交给本站，本站算出这次会新建哪些歌（见 §4.3）。

`pnpm importer run <企划> --dry-run` 可以在本地手动跑，把目录和「会新建哪些歌」打印出来，不写入。

## 4. 本站要加的东西

### 4.1 API Key（已完成）

- 表 `api_keys`：`id`、`name`、`key_hash`、`created_by`、`created_at`、`last_used_at`、`revoked_at`。明文形如 `atk_…`，只在生成时返回一次，库里只存哈希。
- 请求头 `Authorization: Bearer atk_…`。Key 本身就是一个操作者（操作日志里记为 `key:<id>`），权限等同管理员；不另外绑定账户，省掉「导入专用账户」。
- 接口（管理员）：`GET /api/keys`、`POST /api/keys {name}`、`DELETE /api/keys/:id`（吊销，立即失效）。网页管理放在「导入」页（§4.5）。

### 4.2 导入程序接口（通用的「外部工作程序」协议，已完成）

这组接口不只给企划导入用，以后 karalive / bilikara 收录等独立进程也用同一套。

| 方法  | 路径                      | 说明                                                                    |
| ----- | ------------------------- | ----------------------------------------------------------------------- |
| POST  | `/api/workers/heartbeat`  | `{ name, version, capabilities: ["import:lovelive", …] }`，记下在线时间 |
| POST  | `/api/workers/jobs/claim` | 长轮询领一个本程序能做的任务；没有就 204                                |
| PATCH | `/api/workers/jobs/:id`   | 报进度 `{ progress }`，或结束 `{ status: "done" \| "failed", error? }`  |
| POST  | `/api/import/catalogs`    | 交一次采集的目录 `{ jobId, source, songs, reviews, failures }`          |

- 任务存在表 `worker_jobs`：`id`、`kind`（如 `import:bandori`）、`label`、`params`、`status`（queued / running / done / failed）、`requested_by`、`worker`、`attempts`、`run_id`、`result`、`error`。同种类已有排队或进行中的任务时不重复建。
- 工作程序只领心跳里报过的种类；长轮询最多等 25 秒，新任务建好时立即叫醒（同一进程内），否则每 5 秒再查一次。只有领走任务的工作程序能报进度与结束。
- 领走后 10 分钟没有进度视为中断：运行记录标为失败，任务回到队列；同一任务领过 3 次仍中断就直接失败。本站重启不影响外部任务。
- 管理员接口：`GET /api/workers`（在线与否：3 分钟内有心跳）、`GET /api/workers/jobs`、`POST /api/workers/jobs {kind, label?, params?}`。
- 任务的进度（`{done, total}` 等数字）与结果同时写进状态页已有的 `task_runs`（新增 `kind = 'job'`），所以状态页的「后台任务」「最近动态」自动显示导入。

### 4.3 目录与导入（已完成）

接口（都要管理员或 API Key）：

| 方法 | 路径                               | 说明                                                            |
| ---- | ---------------------------------- | --------------------------------------------------------------- |
| POST | `/api/import/catalogs`             | 导入程序交目录 `{ source, jobId?, songs, reviews?, failures? }` |
| GET  | `/api/import/catalogs/:id`         | 预览：新歌列表、需要人看、失败                                  |
| POST | `/api/import/catalogs/:id/apply`   | 确认导入                                                        |
| POST | `/api/import/catalogs/:id/discard` | 放弃这次（下次采集还会再列出来）                                |

本站收到目录后：

1. 逐首校验（`ref` 格式 `来源:类型:编号`、曲名必填、标签分区只能是 series / performer / custom），有一首不合法就整份不收，错误里写明第几首。同一份目录里编号重复的只留第一首，其余记进「需要人看」。
2. 按编号挑出**新歌**：编号已存在的（含已排除的）不再列出。
3. 存成一份待确认的目录（表 `import_catalogs`），同一企划之前还没处理的目录标为「已被取代」。
4. 该企划开了自动导入、且这次采集没有失败时，直接导入；否则等管理员确认。
5. 导入：每 200 首一个事务，新歌写成已审核，`external_ref` 只能在新建时写入、之后不能改。同曲组按组编号算出本站的 `group_id`。**标签按名字或别名找**（忽略全角半角与大小写，所以站内改过名、旧名留作别名的标签也能对上），找不到就按导入程序给的分区新建。导入过程中被别人先建了同编号的，算作已有。中途出错时已写入的保留，目录回到待确认，再导入时它们算作已有。

### 4.4 安排采集（已完成）

- 表 `import_sources`：`lovelive`、`imas`、`bandori` 三行，`enabled`（默认关）、`interval_hours`（默认 168）、`auto_import`（默认关）、`last_requested_at`。
- 接口：`GET /api/import/sources`（含每个企划最近一份目录的摘要）、`PATCH /api/import/sources/:id`、`POST /api/import/sources/:id/run`（立即采集）。
- 现有的后台循环（每 5 分钟一轮）顺带检查：启用且到期的企划建一个 `import:<企划>` 任务（`params.source` 为企划）。导入程序只执行任务，不自己定时。

### 4.5 网页：「导入」页（管理员）

- 顶部：导入程序在线 / 离线（最近心跳）、版本；API Key 管理。
- 每个企划一张卡片：
  - 上次采集时间与结果（目录里多少首、新歌多少首、需要人看多少条、失败多少处）；
  - 「立即采集」、启用开关、采集间隔、自动导入开关；
  - 有待确认的预览时：新歌列表（可搜索），「需要人看」列表，失败列表，「导入这 N 首」按钮。
- 采集中的进度在状态页显示，导入页的卡片同步显示进度条。

### 4.6 歌曲排除

歌曲不设审核队列，只能排除。编辑模式里可以排除一首或多首歌；被排除的歌列在审核页的「已排除」里（和资源放在一起），可以撤销。

- 排除的歌不在曲库中显示，收录资源时也不会自动关联到它（现有规则）；编号保留，不会再导入。
- 要排除的歌上已经挂了资源时，先提示把资源移到别的歌上（现有的「移动资源」），再排除。
- 跨来源重复的歌，排除前可以在编辑模式里把它的写法加到保留那首的别名里，方便以后搜索和匹配。

### 4.7 放宽审核规则（redesign.md §4）

- 登录用户手动添加的资源一律写成已审核；去掉添加弹窗里的「直接标为已审核」与接口的 `review` 字段。
- 编辑模式里普通账号的修改与新建直接生效，不再写成未审核。
- 订阅扫描收录的仍是未审核。

## 5. 不做的

- 不更新导入过的歌；外部修正以后如需要，做成「来源有变化」的建议列表，由人决定。
- 不删除：外部数据库里消失的歌，本站不处理。
- 不做歌曲重定向 / 合并；重复靠排除。
- 资源与歌曲的对齐、疑似重复检测放到以后的对齐模块。

## 6. 实施顺序

1. 本站：放宽审核规则（§4.7）；歌曲排除（§4.6）；API Key；`worker_jobs` 与工作程序接口；`import_sources`、`import_previews` 与目录接口。
2. 导入程序骨架：心跳、领任务、上报，`--dry-run`。
3. 先接 LoveLive!（llfans），把整条链路跑通；再接 BanG Dream!（Bestdori + Moenotes 与合并）和 IDOL M@STER（fujiwarahaji）。
4. 网页「导入」页。

每一项都按现有测试原则写行为测试：来源用保存的接口快照，本站用 PGlite。
