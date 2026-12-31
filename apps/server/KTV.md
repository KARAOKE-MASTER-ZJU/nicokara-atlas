# 点歌

点歌目标平台抽象为 `KtvPlatform`（`src/modules/ktv/model.ts`）：读房间、按顺序批量追加。目前只有 karalive（ktv.starfreedomx.top）一个实现，见 `src/modules/ktv/karalive.ts`；设计见 [docs/redesign.md §9 与第 5 步记录](../../docs/redesign.md)。

- `GET /api/ktv/room?roomId=&uuid=`：读房间，给了 `uuid` 时核对房间号没有被平台复用。返回的 `confirmedAt`（服务器时间，毫秒）由网页随房间保存，点歌时带回，表示用户最近一次确认房间的时间。
- `POST /api/ktv/song`：单首点歌 `{roomId, uuid, song:{id,title,url,addedBy}, confirmedAt?, skipResourceCheck?, allowUnverified?}`。先核对房间、检查 B 站资源，再交给平台。
- `POST /api/ktv/songs`：批量点歌的一批 `{roomId, uuid, songs:[…], confirmedAt?}`，每次 1–20 首，原样按顺序交给平台，返回 `{addedIds, skippedIds}`。某一首不合法时整批不加入，返回 400 与出错的 `index`。

房间最近一次变动和 `confirmedAt` 都超过 `KTV_ROOM_IDLE_HOURS`（默认 2 小时）时，两个点歌接口都不加入任何歌，返回 409，例如 `{code: "KTV_ROOM_IDLE", message: "房间 0d000721 已 47 小时没有动静"}`。网页弹出连接窗口让用户确认或换房间，确认后接着点；取消则这些歌都不点。单首重试时歌已在房间里的，仍直接算成功。

歌曲 `id` 由网页生成（UUID），重试时沿用；平台按 `id` 去重（待唱、正在唱、已唱里已有的放进 `skippedIds`），所以网络中断后重试不会重复点歌。批量点歌由浏览器按 20 首一批顺序提交，进度保存在浏览器里，中断后可以续点；服务端不保存点歌任务，也不读写数据库。

检查（模拟点歌平台，不向真实房间点歌）：

```sh
pnpm test apps/server/test/ktv/ktv.check.mjs apps/web/test/ktv-batch.check.mjs apps/web/test/ktv-idle-room.check.mjs
```
