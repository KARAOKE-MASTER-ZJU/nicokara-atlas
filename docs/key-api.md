# 收录与审核 API

本文档面向持有 `collect`（收录）、`review`（审核）或 `curate`（整理曲库）API Key 的外部程序。企划导入、人声检测和工作程序心跳/领任务协议见[工作程序文档](importer.md)。

## 基本概念

- **歌曲（`s_…`）与资源（`v_…`）**：一条资源对应一个 B 站视频分 P，由 `(bvid, cid)` 唯一标识；多 P 视频的每个分 P 是独立资源。
- **歌曲状态**：`active`（正常）、`excluded`（已排除）。
- **资源状态（`videos[].status`）**：
  - `pending`：待入库（公开曲库不可见）
  - `unreviewed`：未审核（公开曲库可见）
  - `reviewed`：已审核（公开曲库可见）
  - `rejected`：已排除（公开曲库不可见）

## 1. 鉴权与接口总览

- **签发 Key**：管理员在「导入 → 工作程序 → 添加工作程序」勾选权限后生成，明文只在生成时显示一次。
- **请求头**：受限接口须带 `Authorization: Bearer <Key>`；所有写请求须带 `Content-Type: application/json`。
- **示例约定**：下文用 `<COLLECT_KEY>`、`<REVIEW_KEY>`、`<COLLECT_REVIEW_KEY>` 分别代表仅收录、仅审核、同时持两项权限的 Key。各节折叠块中的请求与响应均取自临时站点实录，接入时请用自己站点实际返回的 ID 与时间戳。

```sh
curl -sS "$ATLAS_URL/api/library?all=1" -H "Authorization: Bearer $ATLAS_REVIEW_KEY"
```

| 接口                           | 所需权限                                                                                     | 用途                                      |
| ------------------------------ | -------------------------------------------------------------------------------------------- | ----------------------------------------- |
| `GET /api/library`             | 公开                                                                                         | 读取公开曲库快照                          |
| `GET /api/library?all=1`       | `collect`、`review` 或 `curate`                                                              | 读取全量曲库快照（含待入库、已排除）      |
| `POST /api/submissions/expand` | `collect`                                                                                    | 展开合集、列表、收藏夹、UP 主空间或单视频 |
| `POST /api/submissions`        | `collect`（显式传 `reviewed: true` 另需 `review`）                                           | 收录 B 站视频分 P                         |
| `POST /api/songs`              | `collect` 或 `curate`                                                                        | 新建歌曲                                  |
| `PATCH /api/songs/:id`         | `curate`                                                                                     | 改已有歌曲、排除或恢复歌曲                |
| `PATCH /api/videos/:id`        | 改 `songId` 需 `collect`；改 `status` 需 `review`；`curate` 可改 `songId`、`vocal`、`status` | 单条资源挂歌、换歌、解挂、通过或排除      |
| `POST /api/changes`            | 批内每项操作、每个字段均须获授权                                                             | 在同一事务中批量新建歌曲或更新资源        |

### 整理曲库（`curate`）

用来修正已经入库的内容（误放行、误挂歌、标错人声等）。写入时按受信任账号对待，只能改下面这些字段：

| 操作           | 允许的字段                                                        |
| -------------- | ----------------------------------------------------------------- |
| `video.update` | `songId`、`vocal`、`status`                                       |
| `song.create`  | `title`、`artists`、`aliases`、`categoryIds`、`groupId`           |
| `song.update`  | `title`、`artists`、`aliases`、`categoryIds`、`groupId`、`status` |

- 资源 `status` 可在四种状态间任意修改，例如把已审核的改回 `unreviewed` 或 `rejected`，或把已排除的恢复为 `reviewed`、`unreviewed`；不受 `review` 的审核状态限制，同时持有两项时按 `curate` 放行。
- 可以改已有歌曲的曲名、演唱者和原唱翻唱分组，可以把歌曲改为 `excluded` 或恢复为 `active`。
- 不能删除歌曲或资源，不能做分类操作，不能改资源的标题、分 P 标题、时长、UP 主、优先级和可用状态，不能写入人声分数，不能处理报错；这些请求返回 `403 KEY_FORBIDDEN`。
- 写入照常记入操作日志，操作者为这个 Key，管理员可以按批次撤回。
- 新建歌曲、给资源换歌时按 [redesign.md](redesign.md) §3.1「什么时候单独建歌」的口径：演唱者不同才单独建歌，同一演唱者的不同编曲留在同一首歌下面。

```http
PATCH /api/videos/v_xxx
Authorization: Bearer <CURATE_KEY>
Content-Type: application/json

{"vocal": "off", "status": "unreviewed"}
```

## 2. 读取曲库 · `GET /api/library`

- **权限**：默认公开。使用 Key 请求 `?all=1` 时需要 `collect`、`review` 或 `curate`。
- **可见范围**：
  - `GET /api/library`：返回 `active` 歌曲，以及 `unreviewed`、`reviewed` 资源。
  - `GET /api/library?all=1`：额外包含 `excluded` 歌曲，以及 `pending`、`rejected` 资源。筛选 `videos` 中 `status` 为 `pending` 或 `unreviewed` 的项即得到审核队列。

### 响应字段（收录与审核常用）

| 字段                                      | 类型                  | 说明                                                                                                                                          |
| ----------------------------------------- | --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `version`                                 | string                | 整份曲库的修订号，空库为 `"0"`                                                                                                                |
| `songs`                                   | object[]              | 歌曲列表；用 `id`、`title`（string）、`artists`、`aliases`（string[]）识别歌曲，`status` 为 `active` 或 `excluded`                            |
| `videos`                                  | object[]              | 资源列表；`id`（string）用于挂歌和审核，`songId`（string 或 null）为当前关联歌曲                                                              |
| `videos[].bvid`、`cid`、`page`            | string、整数、整数    | `cid` 为分 P 固定编号；`page` 从 1 起算，为当前分 P 位置，重排后可能变化                                                                      |
| `videos[].title`、`partTitle`             | string                | 视频总标题与分 P 标题；单 P 视频的 `partTitle` 为空字符串                                                                                     |
| `videos[].status`、`vocal`                | string                | `status` 取四种资源状态；`vocal` 取 `on`、`off`、`unknown`                                                                                    |
| `videos[].available`、`durationSec`       | boolean、整数或 null  | 视频可用状态与时长（秒）                                                                                                                      |
| `videos[].source`、`sourceTags`           | string、string[]      | 来源为 `manual`、`submission` 或 `subscription:<订阅编号>`；`sourceTags` 为收录时读取的 B 站标签                                              |
| `videos[].season`                         | object 或 null        | 只在 `?all=1` 中返回：视频所在的 B 站合集 `{ title, itemTitle }`（合集名、这条视频在合集里的标题），收录时读取，不在合集里为 `null`，不能修改 |
| `videos[].uploaderMid`、`uploaders`       | 整数或 null、object[] | 用 `uploaderMid` 匹配 `uploaders[].mid`（整数）取 UP 主名称 `name`（string）                                                                  |
| `songs[].updatedAt`、`videos[].updatedAt` | string                | 单条记录的修改时间；更新资源时原样传给 `expected`，需保留完整精度                                                                             |
| `categories`                              | object[]              | 分类列表                                                                                                                                      |
| `artists`                                 | object[]              | 演唱者对照：`name`（歌曲 `artists` 里写的名字）与 `aliases`（声优、全名等其他名字），只用于搜索；改动需要登录账号                             |

其余字段见 [CatalogDocument 定义](../packages/shared/src/rules/catalog.ts)。

<details>
<summary>示例：空库公开快照</summary>

```http
GET /api/library
```

HTTP 200

```json
{
  "version": "0",
  "songs": [],
  "videos": [],
  "categories": [],
  "uploaders": []
}
```

</details>

<details>
<summary>示例：全量快照（同一视频的两个分 P）</summary>

```http
GET /api/library?all=1
Authorization: Bearer <REVIEW_KEY>
```

HTTP 200

```json
{
  "version": "3",
  "songs": [
    {
      "id": "s_4d3dpf6d467tq2sn",
      "title": "春日影",
      "artists": ["MyGO!!!!!"],
      "aliases": ["Haru Hikage"],
      "keywords": [],
      "groupId": null,
      "note": "",
      "status": "active",
      "categoryIds": [],
      "updatedAt": "2026-12-11T08:29:34.337223+00:00"
    }
  ],
  "videos": [
    {
      "id": "v_b7587569bm46orbf",
      "bvid": "BV1sa4y1X7Zp",
      "page": 1,
      "cid": 1317090984,
      "songId": null,
      "title": "【纯K投屏/卡拉OK】MyGO!!!!! - 春日影 [AI伴奏+假名标注]",
      "partTitle": "offvocal",
      "uploaderMid": 105640,
      "durationSec": 256,
      "priority": 1788.59,
      "status": "unreviewed",
      "vocal": "off",
      "available": true,
      "source": "submission",
      "sourceTags": ["MyGO!!!!!", "春日影", "伴奏", "投屏", "纯k"],
      "keywords": [],
      "note": "",
      "updatedAt": "2026-12-11T08:29:34.25919+00:00"
    },
    {
      "id": "v_uzolcz4b9xzhp6kp",
      "bvid": "BV1sa4y1X7Zp",
      "page": 2,
      "cid": 1376501249,
      "songId": null,
      "title": "【纯K投屏/卡拉OK】MyGO!!!!! - 春日影 [AI伴奏+假名标注]",
      "partTitle": "保留和声",
      "uploaderMid": 105640,
      "durationSec": 256,
      "priority": 1788.59,
      "status": "unreviewed",
      "vocal": "unknown",
      "available": true,
      "source": "submission",
      "sourceTags": ["MyGO!!!!!", "春日影", "伴奏", "投屏", "纯k"],
      "keywords": [],
      "note": "",
      "updatedAt": "2026-12-11T08:29:34.25919+00:00"
    }
  ],
  "categories": [],
  "uploaders": [
    {
      "mid": 105640,
      "name": "樱井深雪",
      "updatedAt": "2026-12-11T08:29:34.245447+00:00"
    }
  ]
}
```

</details>

## 3. 展开链接 · `POST /api/submissions/expand`

- **权限**：`collect`。
- **用途**：按页把合集、视频列表、收藏夹或 UP 主空间展开为视频链接列表，再将选中的视频交给 `POST /api/submissions`；也接受单个视频链接。

### 请求体

| 字段    | 类型   | 必填 | 说明                                                                                                                         |
| ------- | ------ | ---- | ---------------------------------------------------------------------------------------------------------------------------- |
| `link`  | string | 是   | B 站完整链接、BV 号、av 号，或用字符串表示的 UP 主 UID。空间合集或列表的 `/lists/` 链接须保留 `type=season` 或 `type=series` |
| `page`  | 整数   | 否   | 来源页码，默认 `1`，范围 `1–1000`（视频链接里的 `?p=` 才是分 P 序号）                                                        |
| `after` | string | 否   | UP 主列表可能返回的分页游标（1–20 位正整数字符串）。第 1 页省略，续页原样传回上一页返回值                                    |

### 响应字段

| 字段            | 类型             | 说明                                            |
| --------------- | ---------------- | ----------------------------------------------- |
| `items`         | object[]         | 本页视频列表，来源中的失效项已过滤              |
| `items[].link`  | string           | 视频链接（单视频输入时保留原链接中的分 P 参数） |
| `items[].title` | string           | 视频标题（单视频输入时为空字符串）              |
| `page`          | 整数             | 本次来源页码                                    |
| `finished`      | boolean          | 是否已到最后一页；是否继续翻页以此字段为准      |
| `after`         | string（可省略） | 下一页游标；存在且 `finished` 为 `false` 时续传 |

- **翻页规则**：`finished` 为 `false` 时，将 `page` 加 1，保持同一 `link` 并带上上一页返回的 `after`（若有）。

<details>
<summary>示例：展开单个视频与 UP 主空间续页</summary>

```http
POST /api/submissions/expand
Authorization: Bearer <COLLECT_KEY>
Content-Type: application/json

{
  "link": "https://www.bilibili.com/video/BV1sa4y1X7Zp/?p=1"
}
```

HTTP 200

```json
{
  "items": [
    {
      "link": "https://www.bilibili.com/video/BV1sa4y1X7Zp/?p=1",
      "title": ""
    }
  ],
  "finished": true,
  "page": 1
}
```

实际分页中，`{"link":"105640","page":1}` 返回 30 项、`finished: false` 及游标 `"320123177"`，下一页请求体如下：

```json
{
  "link": "105640",
  "page": 2,
  "after": "320123177"
}
```

</details>

## 4. 收录视频 · `POST /api/submissions`

- **权限**：`collect`；显式传 `reviewed: true` 须同时持有 `collect` 和 `review`。

### 请求体

| 字段       | 类型           | 必填 | 说明                                                                                                                                                       |
| ---------- | -------------- | ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `links`    | string[]       | 是   | 每次 `1–5` 个视频。接受 BV 号、av 号或完整视频链接。指定分 P 用 `https://www.bilibili.com/video/<BV号>/?p=2`（`p` 范围 `1–9999`）；省略 `p` 时处理全部分 P |
| `songId`   | string 或 null | 否   | 默认 `null`。传入时对应歌曲必须存在且为 `active`                                                                                                           |
| `reviewed` | boolean        | 否   | 默认 `false`。只有同时持有 `collect` 和 `review` 才能传 `true`；增加 Key 权限不会改变默认值                                                                |

### 两种收录模式

- **默认模式（省略 `reviewed` 或传 `false`）**：
  - 新资源按站内规则写入为 `unreviewed` 或 `pending`。
  - 单 P 视频或链接里指明 `?p=` 的分 P 优先关联传入的 `songId`；其余情况（包括未指明 `?p=` 的多 P 视频，逐 P 独立匹配）由服务端按曲名/别名及演唱者匹配，仅唯一命中时自动关联。
- **直接审核模式（`reviewed: true`）**：
  - 新资源直接写入为 `reviewed`，但 **`songId` 保持 `null`（不直接挂歌）**，并在结果中返回 `suggestedSongId`、`candidates` 和 `updatedAt`，由调用方确认后再调 `PATCH /api/videos/:id` 挂歌。
  - 重新提交已存在的 `pending` 分 P 会将其通过为 `reviewed` 并清空原关联；已是 `unreviewed` 或 `reviewed` 的分 P 返回 `exists`；已排除的分 P 返回 `rejected`。

### 响应结构

HTTP 200 返回 `{"results": [...]}`。单个视频链接可能展开出多条分 P 结果，按 `bvid`、`cid`（或失败项的 `link`）与输入对应；其中某个视频失败不影响同批其余视频。

> **区分两个 `status`**：`results[].status` 表示本次收录的操作结果（`created` / `exists` / `rejected` / `failed`）。收录后，用 `collect` Key 调 `GET /api/library?all=1`，按 `results[].id` 找到资源，从 `videos[].status` 读取实际审核状态。

#### `results[].status` 取值

| 取值       | 含义                                                               |
| ---------- | ------------------------------------------------------------------ |
| `created`  | 本次收录写入成功，或本次以 `reviewed: true` 通过了已有的待入库资源 |
| `exists`   | 分 P 已在库中，返回其当前关联                                      |
| `rejected` | 分 P 已被排除，继续保留排除状态                                    |
| `failed`   | 读取、写入或分 P 选择失败，查看该项的 `message`                    |

#### `results[]` 字段

| 字段                            | 类型                               | 出现条件与说明                                                                                                                                        |
| ------------------------------- | ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `status`                        | string                             | 必返，取上表操作结果                                                                                                                                  |
| `id`、`bvid`、`cid`、`page`     | string、string、整数、整数         | 非 `failed` 项返回站内资源 ID 与 B 站分 P 标识                                                                                                        |
| `songId`、`title`               | string 或 null、string             | 非 `failed` 项返回实际关联歌曲与展示标题；多 P 视频在默认模式下 `title` 可能仅为分 P 名                                                               |
| `multipart`                     | boolean（可省略）                  | `reviewed: true` 的非 `failed` 项返回，表示是否多 P 视频                                                                                              |
| `suggestedSongId`、`candidates` | string 或 null、object[]（可省略） | `reviewed: true` 的 `created` 项返回。候选每项含 `id`、`title`（string）、`artists`（string[]）；传入 `songId` 时排在首位，随后是推荐与同名候选并去重 |
| `updatedAt`                     | string（可省略）                   | `reviewed: true` 的 `created` 项返回写入后的时间戳，可直接作为 `expected`                                                                             |
| `link`、`page`、`message`       | string、可选整数、string           | `failed` 项返回原输入链接与失败原因；指定分 P 不存在时另带 `page`                                                                                     |

<details>
<summary>示例：多 P 视频默认收录</summary>

```http
POST /api/submissions
Authorization: Bearer <COLLECT_KEY>
Content-Type: application/json

{
  "links": [
    "BV1sa4y1X7Zp"
  ]
}
```

HTTP 200

```json
{
  "results": [
    {
      "bvid": "BV1sa4y1X7Zp",
      "cid": 1317090984,
      "page": 1,
      "title": "offvocal",
      "status": "created",
      "id": "v_b7587569bm46orbf",
      "songId": null
    },
    {
      "bvid": "BV1sa4y1X7Zp",
      "cid": 1376501249,
      "page": 2,
      "title": "保留和声",
      "status": "created",
      "id": "v_uzolcz4b9xzhp6kp",
      "songId": null
    }
  ]
}
```

</details>

<details>
<summary>示例：传 <code>reviewed: true</code> 并提供候选歌曲</summary>

```http
POST /api/submissions
Authorization: Bearer <COLLECT_REVIEW_KEY>
Content-Type: application/json

{
  "links": [
    "https://www.bilibili.com/video/BV1KV4y1v7hq/?p=1"
  ],
  "reviewed": true,
  "songId": "s_4d3dpf6d467tq2sn"
}
```

HTTP 200

```json
{
  "results": [
    {
      "bvid": "BV1KV4y1v7hq",
      "cid": 1444225842,
      "page": 1,
      "title": "【ニコカラ】春日影 -「BanG Dream! It's MyGO!!!!!」【on vocal】",
      "multipart": false,
      "status": "created",
      "id": "v_i678718mdqac3ozy",
      "songId": null,
      "suggestedSongId": "s_4d3dpf6d467tq2sn",
      "candidates": [
        {
          "id": "s_4d3dpf6d467tq2sn",
          "title": "春日影",
          "artists": ["MyGO!!!!!"]
        }
      ],
      "updatedAt": "2026-12-11T08:29:37.552588+00:00"
    }
  ]
}
```

</details>

<details>
<summary>示例：指定分 P 不存在（HTTP 仍为 200）</summary>

```http
POST /api/submissions
Authorization: Bearer <COLLECT_KEY>
Content-Type: application/json

{
  "links": [
    "https://www.bilibili.com/video/BV1sa4y1X7Zp/?p=9999"
  ]
}
```

HTTP 200

```json
{
  "results": [
    {
      "link": "https://www.bilibili.com/video/BV1sa4y1X7Zp/?p=9999",
      "page": 9999,
      "status": "failed",
      "message": "视频没有这个分 P"
    }
  ]
}
```

</details>

## 5. 新建歌曲 · `POST /api/songs`

- **权限**：`collect`。

### 请求体

| 字段                 | 类型     | 必填 | 说明                                                                                                                         |
| -------------------- | -------- | ---- | ---------------------------------------------------------------------------------------------------------------------------- |
| `title`              | string   | 是   | 去首尾空白后不能为空，最多 200 个 UTF-16 码元                                                                                |
| `artists`、`aliases` | string[] | 否   | 演唱者与别名，默认各为空数组。每个数组最多 50 项，每项去首尾空白后最多 200 个 UTF-16 码元；自动去掉空项并按首次出现去重      |
| `id`                 | string   | 否   | 省略时由服务端生成。自定时须以小写 `s_` 开头，总长最多 64，仅含 ASCII 字母、数字、下划线或连字符；已占用返回 `409 DUPLICATE` |

### 响应

成功返回 **HTTP 201**（`PATCH /api/videos/:id` 和 `POST /api/changes` 使用相同响应结构，状态码为 **HTTP 200**）：

| 字段                  | 类型     | 说明                                 |
| --------------------- | -------- | ------------------------------------ |
| `version`             | string   | 写入后的曲库修订号                   |
| `records`             | object[] | 写入结果数组，按操作顺序排列         |
| `records[].id`        | string   | 新建或更新后的记录 ID（如 `songId`） |
| `records[].updatedAt` | string   | 新时间戳，可原样用于后续 `expected`  |

<details>
<summary>示例：新建歌曲</summary>

```http
POST /api/songs
Authorization: Bearer <COLLECT_KEY>
Content-Type: application/json

{
  "title": "春日影",
  "artists": [
    "MyGO!!!!!"
  ],
  "aliases": [
    "Haru Hikage"
  ]
}
```

HTTP 201

```json
{
  "version": "3",
  "records": [
    {
      "id": "s_4d3dpf6d467tq2sn",
      "updatedAt": "2026-12-11T08:29:34.337223+00:00"
    }
  ]
}
```

</details>

## 6. 挂歌或审核单个分 P · `PATCH /api/videos/:id`

- **权限**：传 `songId` 需 `collect`，传 `status` 需 `review`；同时传两项须同时拥有两种权限。
- **路径参数**：`:id` 为站内资源 ID（`v_…`）。
- **响应**：成功返回 **HTTP 200**，结构同 §5 新建歌曲（`version` 与 `records`）。

### 请求体（`songId` 与 `status` 至少传一项）

| 字段       | 类型           | 必填 | 说明                                                                                                                                                                                                                                                                     |
| ---------- | -------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `songId`   | string 或 null | 否   | 需 `collect`。传已有歌曲 ID 挂歌或换歌（待入库和公开可见资源只能挂到 `active` 歌曲）；传 `null` 解除关联                                                                                                                                                                 |
| `status`   | string         | 否   | 需 `review`。对 `pending` 或 `unreviewed` 传 `reviewed` 通过、传 `rejected` 排除；对 `pending` 传 `unreviewed` 转为未审核（进入公开曲库，之后再审）。可重发当前相同的审核决定；更改已有审核决定（含把 `reviewed`、`rejected` 改回 `unreviewed`）返回 `403 KEY_FORBIDDEN` |
| `expected` | string         | 否   | 原样传入上次读到的该资源 `updatedAt`；记录已被修改则返回 `409 STALE`。省略时跳过版本核对                                                                                                                                                                                 |

<details>
<summary>示例：给资源挂歌</summary>

```http
PATCH /api/videos/v_b7587569bm46orbf
Authorization: Bearer <COLLECT_KEY>
Content-Type: application/json

{
  "songId": "s_4d3dpf6d467tq2sn",
  "expected": "2026-12-11T08:29:34.25919+00:00"
}
```

HTTP 200

```json
{
  "version": "4",
  "records": [
    {
      "id": "v_b7587569bm46orbf",
      "updatedAt": "2026-12-11T08:29:34.418699+00:00"
    }
  ]
}
```

</details>

## 7. 批量修改 · `POST /api/changes`

- **权限**：批内每一项操作及字段都须在 Key 权限范围内。
- **事务性**：请求体须含 `changes` 数组（`1–1000` 项），按数组顺序在同一事务中执行；任一项失败整批回滚。
- **同批新建并挂歌**：可在 `song.create` 中自定 `id`（`s_…`），同一批后续的 `video.update` 直接在 `data.songId` 中引用它。
- **响应**：成功返回 **HTTP 200**，结构同 §5 新建歌曲，`records` 按输入顺序对应各项的 `id` 与 `updatedAt`。

### 可用操作项

| `type`（必填 string） | `id`                    | `data`（必填 object）                                      | `expected`                           |
| --------------------- | ----------------------- | ---------------------------------------------------------- | ------------------------------------ |
| `song.create`         | string（可省略）        | `title` 必填，`artists`、`aliases` 可选，规则同新建歌曲    | 省略                                 |
| `video.update`        | string（必填，资源 ID） | `songId` 或 `status`，权限、取值同 `PATCH /api/videos/:id` | string（可选，与 `id`、`data` 同级） |

<details>
<summary>示例：同一批通过一条、排除一条</summary>

```http
POST /api/changes
Authorization: Bearer <REVIEW_KEY>
Content-Type: application/json

{
  "changes": [
    {
      "type": "video.update",
      "id": "v_b7587569bm46orbf",
      "expected": "2026-12-11T08:29:34.418699+00:00",
      "data": {
        "status": "reviewed"
      }
    },
    {
      "type": "video.update",
      "id": "v_uzolcz4b9xzhp6kp",
      "expected": "2026-12-11T08:29:34.25919+00:00",
      "data": {
        "status": "rejected"
      }
    }
  ]
}
```

HTTP 200

```json
{
  "version": "6",
  "records": [
    {
      "id": "v_b7587569bm46orbf",
      "updatedAt": "2026-12-11T08:29:34.457722+00:00"
    },
    {
      "id": "v_uzolcz4b9xzhp6kp",
      "updatedAt": "2026-12-11T08:29:34.472455+00:00"
    }
  ]
}
```

</details>

## 8. 错误处理

### 错误响应格式

非 2xx 响应返回 JSON：

- `message`（string）：错误原因。
- `code`（string，可选）：机器可读错误码，并非所有错误都会携带。
- `index`（整数，可选）：批量操作或单项变更在某一项失败时返回从 `0` 起算的下标；鉴权等前置检查失败时通常不带。

收录接口（`POST /api/submissions`）返回 HTTP 200 时仍须逐项检查 `results[].status`。

### 状态码与错误码对照

| HTTP | `code`（若有）                        | 原因与处理                                                                                                                                 |
| ---- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| 400  | 无或 `SONG_MISSING`                   | JSON、链接、分 P、字段类型、枚举值或数量不合法。`SONG_MISSING` 表示挂歌目标不存在；收录时传已排除歌曲的 ID 也返回此码                      |
| 401  | 通常无                                | 受限接口缺少有效凭据或 Key 已吊销；检查 `Authorization` 请求头，必要时更换 Key                                                             |
| 403  | `KEY_FORBIDDEN`                       | Key 缺少所需权限，或请求的字段、审核状态变更超出授权                                                                                       |
| 403  | `KEY_NOT_ALLOWED`                     | 该接口仅接受登录账号（如操作历史接口），增加 Key 权限也不会开放                                                                            |
| 403  | 无                                    | 浏览器写请求的 `Origin` 不在允许范围                                                                                                       |
| 404  | `NOT_FOUND`                           | 要更新的资源 ID 不存在                                                                                                                     |
| 409  | `STALE`、`DUPLICATE`、`SONG_EXCLUDED` | 分别表示记录已被他人修改、自定 ID 已占用、操作会将可见资源关联到已排除歌曲。遇到 `STALE` 时重读曲库并用新 `updatedAt` 核对后再决定是否提交 |
| 413  | `REQUEST_TOO_LARGE`                   | 请求体超限（传输上限 8 MiB，解压后上限 64 MiB）；拆小请求再提交                                                                            |
| 415  | 通常无                                | `Content-Encoding` 不受支持；使用未压缩 JSON 或 `gzip`                                                                                     |
| 429  | 无                                    | 同一来源 IP 对同一写接口每分钟最多 120 次，稍后重试（Key 不计入登录账号的每小时编辑条数上限）                                              |
| 502  | 可选上游错误码                        | 展开来源读取上游失败；`SOURCE_NOT_FOUND` 表示对应来源不存在                                                                                |
| 503  | 无                                    | 站点处于只读模式，写请求暂不可用，恢复写入后再试                                                                                           |

<details>
<summary>示例：并发冲突（<code>409 STALE</code>）</summary>

```http
PATCH /api/videos/v_b7587569bm46orbf
Authorization: Bearer <COLLECT_KEY>
Content-Type: application/json

{
  "songId": "s_4d3dpf6d467tq2sn",
  "expected": "2026-12-11T08:29:34.25919+00:00"
}
```

HTTP 409

```json
{
  "message": "这条记录已被别人修改，请刷新后重试",
  "code": "STALE",
  "index": 0
}
```

</details>

## 9. 典型调用顺序

### 收录一个视频并挂歌

1. **找歌或建歌**：用 `collect` Key 调 `GET /api/library?all=1`，按 `bvid` 查看已在库中的分 P，包括待入库和已排除的资源。在 `active` 歌曲中按 `title`、`artists`、`aliases` 查找目标，已有则取 `songs[].id`，需要新建则调 `POST /api/songs` 并取 `records[0].id`。
2. **展开并收录**：若输入是合集、列表、收藏夹或 UP 主空间，先按页调 `POST /api/submissions/expand` 取得视频链接；再将选中的视频提交到 `POST /api/submissions`（省略 `reviewed`），逐项检查 `results`。若已确定目标歌曲且为单 P 或指明 `?p=` 的链接，可直接传入 `songId`。
3. **补挂歌曲**（需要收录后单独挂歌时）：取目标分 P 的 `results[].id` 调 `PATCH /api/videos/:id`，传 `{"songId":"<歌曲 ID>"}`。需要校验版本时，用同一把 Key 再读全量曲库，按资源 ID 取最新的 `updatedAt` 作为 `expected`。成功后从 `records[0]` 读取最新 `updatedAt`。

### 通过一条、排除一条

1. **取审核队列**：用 `review` Key 调 `GET /api/library?all=1`，从 `videos` 中挑出目标 `pending` 或 `unreviewed` 资源，记录各自的 `id` 与 `updatedAt`。
2. **批量提交决定**：调 `POST /api/changes`，提交两项 `video.update`，各自传入对应的 `expected`，`data.status` 分别传 `"reviewed"` 与 `"rejected"`。
3. **核对结果**：成功后可重读 `GET /api/library?all=1` 按 ID 核对状态；若批次返回 `409 STALE`，整批均未写入。
