# 2026-10-12 整理前的说明（历史档案）

以下保留当时文档；其中旧 Cloudflare/Supabase 开放写入、无密码登录和本机运行库步骤已失效，不应作为新电脑配置。当前安装、开发、测试和部署以根目录 README 为准。

# Nicokara Song Atlas

当前线上入口：https://nshiro.umi-cv.com 。`nicokara-atlas.com` 备案期间使用此入口。网站、B 站搜索、账户、收藏和曲库均由阿里云 ECS 提供，PostgreSQL 为主数据库；Supabase 仅保存每日加密备份。原 Cloudflare 地址仅临时跳转。运维、恢复及部署说明见 [ECS 运维说明](server/README.md)。`npm run deploy` 现部署至 ECS。下文中的 Cloudflare/Supabase 建站步骤为迁移前的历史配置。

以搜索与多 Tag 组合筛选为核心的歌曲 / Nicokara 资料库 MVP。

连接房间时必须设置点歌用户名（1–20 字符），登录用户默认预填本站用户名，可自行修改；此名称作为 ktv.starfreedomx.top 歌单的点歌者显示。未连接房间时保留复制按钮，连接后切换为话筒点歌图标，断开后恢复复制。批量模式隐藏单首话筒按钮，在操作栏通过“批量点歌”提交所选歌曲的优先资源和所选具体资源，同一 B 站视频及分 P 去重，逐首入队；成功项取消选择，失败项保留，重试复用原点歌 ID。

点歌：顶部“连接房间”接受 `https://ktv.starfreedomx.top/room?roomId=...` 链接或房间号。歌曲卡片及资源行的复制按钮在连接房间后切换为话筒点歌图标，卡片选择与标题播放相同的优先资源，资源行使用对应视频及分 P。房间连接保存在当前浏览器，可切换或断开；匿名用户也可点歌。本站 ECS 通过固定平台地址转发请求，点歌前检查房间 UUID；房间过期或更换后要求重新连接。超时重试复用同一次歌曲 ID 和 request-id，并查询队列确认结果，刷新页面后仍保留待确认请求。平台沿用原有投屏方式。检查：`node --test server/ktv/ktv.check.mjs tests/unit/song-resource-choice.check.mjs`，浏览器检查：`node tests/browser/ktv-browser.check.mjs`（仅本地模拟接口）。

歌曲元数据采集、统一来源模型、失败报告和 PostgreSQL 附加表入库说明见 [采集说明](scripts/metadata/README.md)。采集结果保存在 `outputs/song-metadata/`，与人工曲库分开维护。

## 本地运行

建议使用 Node.js 24.19.0、npm 11.17.0。直接依赖已固定为当前验证过的版本，首次安装用 `npm ci` 按锁文件还原依赖。

双击根目录的 `start-local.bat` 或 `启动项目.bat`：自动构建网页，在后台启动 Node 本地服务，就绪后打开 `http://127.0.0.1:8787`。本地服务复用 `worker/index.js` 的搜索逻辑，不需要 Wrangler。本机启动器也能使用 Codex 已有的 Node 运行库；依赖已存在时，启动不需要 npm。重复启动会重建网页并复用健康的服务；日志保存在 `outputs/local-server/`。关闭启动窗口不会停止后台服务。

`npm start` 与 `npm run dev` 均先构建，再启动完整本地服务；终端前台运行时按 Ctrl+C 停止。`npm run dev:frontend` 保留 Vite 前端热更新模式，该模式不提供搜索接口。

```bash
npm ci
npm start
```

这台电脑尚未安装全局 npm，项目保留 `.tools/npm` 和根目录 `npm.cmd`。PowerShell 中可用 `.\npm.cmd` 替代下述 `npm` 命令，例如 `.\npm.cmd test`。已经安装全局 npm 的电脑仍可使用标准命令。

验证命令：

```bash
npm run typecheck
npm test
npm run lint
npm run build
```

## 数据与筛选语义

页面上方显示本机保存、等待同步、同步成功、同步失败或版本冲突状态。失败可重试；版本冲突会保留本机修改，提供完整备份下载和载入云端入口，载入前自动保存本机版本。版本校验沿用 Supabase 已有 `updated_at` 字段，无须数据库迁移。所有新网页保存均使用原子版本条件，仍在运行的旧网页没有此保护，应刷新到新版本。

“备份与恢复”可下载完整 JSON（曲库、标签、资源、当前收藏和分页设置）。恢复前先校验文件和关联关系，显示数量摘要，点击确认后自动备份当前曲库，再恢复并按版本条件同步。收藏仅恢复到本机，不自动覆盖云端收藏；收藏属于其他用户名时保留当前用户收藏。浏览器刷新后，已登录用户仍会从云端读取收藏。版本历史保存在当前浏览器的 IndexedDB，不包含在 JSON 导出中；最多保留最近 20 份、合计 128MiB（至少保留最新一份），列表仅读取摘要。

浏览器源码已按职责拆分，见 [`src/app/README.md`](src/app/README.md)。`src/standalone.js` 是生成文件，修改后运行构建即可更新。

数据采用 `Track → SongVersion → Video` 三层结构，正式 Tag 通过 ID 建立关系。不同 scope 的标签在对应层级匹配；多个 Video 标签必须由同一个可用 Video 同时满足。

现有曲库保存在 `src/imported-data.js/json`。旧采集目录、历史生成脚本、实验报告和旧备份统一保留在 `archives/original-project-20261006.zip` 中，已从工作目录移除；日常启动、录入和构建不依赖这些资料。

目录分工：`src` 为前端源码和曲库，`worker` 为搜索后端，`scripts` 为构建/启动/校验工具，`supabase` 为数据库配置，`tests/fixtures` 为固定测试数据。`node_modules` 是当前运行依赖，`dist` 是构建结果；缓存集中在 `.cache`，临时输出集中在 `outputs`。原始迁移包仅保留一份于 `archives`。

可选浏览器回归检查：启动本地服务后运行 `node tests/unit/browser-reliability.check.mjs`。本机使用 Codex 已有的 Playwright 和 Edge；其他电脑可通过环境变量 `NICOKARA_PLAYWRIGHT_MODULE` 指定 Playwright 模块路径。该检查只读取真实云端，所有编辑、同步冲突和恢复测试均拦截为模拟请求。

## 线上部署

在项目根目录运行 `npm run deploy`（本机也可用 `.\npm.cmd run deploy`）。旧的 `deploy.bat` 快捷入口已移除。当前发布脚本为 `scripts/deploy-ecs.ps1`：构建并打包应用，通过阿里云 Workbench 上传到 ECS，原子切换发布目录，执行健康检查；检查失败时自动回滚。运维配置见 [server/README.md](../../server/README.md)。

新电脑先安装上述 Node.js/npm 并运行 `npm ci`。线上部署另需安装 Workbench CLI 至 `.tools/workbench/workbench-windows-amd64/workbench.exe` 并在本机配置授权；凭据、数据库备份、模型、依赖和临时输出不上传 GitHub。只验证发布包可运行 `npm run deploy:check`，不会发布。

部署产物保存在 `outputs/ecs-release-*`，正常发布不重置账户或数据库。旧 Cloudflare 脚本和配置保留作迁移参考，以下 Supabase 配置说明也属于历史方案。

单条录入只要求歌名、演唱者和视频链接。批量录入接受 CSV 或制表符数据，列为 `歌名,演唱者,视频链接`。本地模式下数据保存在浏览器；启用下述共享模式后，曲库与用户收藏保存到云端。

## 开启共享数据

直开版支持 Supabase 共享曲库与跨设备收藏。未配置 Supabase 时会自动保持本地模式。

1. 新建 Supabase 项目，在 SQL Editor 运行 [`supabase/schema.sql`](supabase/schema.sql)。
2. 在 Authentication 中创建管理员邮箱与密码。
3. 在 SQL Editor 把该账号加入管理员表（将邮箱替换为实际管理员邮箱）：

```sql
insert into public.admin_users(user_id)
select id from auth.users where email = 'admin@example.com';
```

4. 将项目的 Project URL 和 Publishable key（旧项目可用 anon key）填入 `src/cloud-config.js`。不要在网页代码中填写 Secret 或 `service_role` key。
5. 打开网站，用管理员账号登录，点击“发布曲库”完成首次共享数据发布。

共享模式的权限设计：

- 游客可浏览共享曲库。
- 普通用户只输入用户名即可登录并同步收藏；任何知道该用户名的人都能访问同一份收藏。
- 当前临时开放录入与编辑：匿名访问者可以更新唯一的 `main` 共享曲库行。已有数据库需在 SQL Editor 运行 [`supabase/enable-public-library-write.sql`](supabase/enable-public-library-write.sql)。
- 管理员仍可通过 Supabase Auth 邮箱密码登录并手动发布共享曲库。
- 数据库表启用了 RLS；浏览器无法直接改写管理员名单或用户表。
