# 开发说明

## 工程结构

仓库采用 **pnpm workspace** 管理，源码按应用、共享包与运维配置分区，与 ECS 发布包路径解耦：

```text
apps/
├── web/                  # Vue 3 + TypeScript + Vite 前端（源码在 src/，内置曲库在 data/）
├── server/               # Node.js 24 + Fastify 5 + TypeScript 主后端（含订阅、失效检查的后台循环）
├── importer/             # 企划导入工作程序（Node 直接跑 TS，不依赖 npm 包）
├── vocal-worker/         # 人声检测工作程序（Python + ONNX Runtime）
└── worker/               # Cloudflare Edge Worker（TypeScript 入口）
packages/
├── shared/               # 跨端纯业务规则（@atlas/shared/rules/*）与 Node 工具（@atlas/shared/node/*）
└── bilibili/             # 运行时无关的 B 站上游查询、分页、限速与缓存库
ops/
├── ecs/                  # ECS 发布文件映射、Nginx 与部署配置示例
├── workers/              # 两个工作程序的 systemd 服务与安装说明
└── supabase/             # 历史建库、冻结与回退 SQL
scripts/                  # 构建、打包、本地开发与部署脚本
tests/                    # 跨应用集成测试、共用夹具与测试工具
docs/                     # 架构、运维与历史文档
```

修改后端业务时从[业务模块](apps/server/src/modules/)进入。数据库改动放在 [SQL 迁移目录](apps/server/resources/migrations/)。

下文命令均在仓库根目录执行。前端构建输出至根 `dist/`，服务端编译输出至 `apps/server/dist/`，发布打包临时目录位于 `outputs/`。

## 开发约定

在 `apps/web/src/` 和 `apps/server/src/` 中，导入同目录或子目录的模块用 `./`，向上跨目录用 `@/`，从各自应用的 `src/` 起写。服务端导入保留 `.js` 后缀。引用 `src/` 以外的文件（如前端内置曲库）用相对路径。

- **前端**：Vue 3 + Pinia + Vite，开启 strict TypeScript（`vue-tsc` 检查）。全局仅保留 `@layer`、设计 Token、双皮肤与基础基类，组件样式放在对应 SFC 中。
- **后端**：Node.js 24 + Fastify 5 + strict TypeScript（`NodeNext`），按 `http/routes`（路由与校验）→ `modules`（业务服务与 Repository）→ `infra/db`（连接池与显式 `PoolClient` 事务）分层，保留既有 PostgreSQL 表结构。
- **共享包与边缘端**：`packages/shared` 与 `packages/bilibili` 均为纯 TypeScript 源码，由 `tsc` 生成产物和声明；`apps/worker` 使用锁定版 Wrangler 生成绑定类型。
- **运行时配置**：浏览器通过同源 `/src/runtime-config.json` 读取公开配置。静态构建默认为 `isolated`，显式本机代理和 ECS 包为 `ecs`（同源 `/api`），支持独立替换且不改变 `/assets/` 静态资源哈希。
- **发布路径解耦**：ECS 打包器按 [ops/ecs/release-files.json](ops/ecs/release-files.json) 投影线上服务认识的稳定入口，源码搬迁不影响生产 systemd、Nginx 与回滚。

## 环境准备与本地运行

安装 Git、Node.js **24.19.0** 和 pnpm **11.13.1**（参考 [pnpm 安装说明](https://pnpm.io/installation)）。所有依赖统一在仓库根目录安装，不在子包单独安装，也不生成 npm 锁文件。

```bash
node --version
pnpm --version
pnpm install --frozen-lockfile
```

`git pull` 拉取到 workspace 布局或锁文件更新后，首次启动常用开发命令会自动提示并执行一次 `pnpm install --frozen-lockfile`（已同步时跳过，失败时保留原锁文件并退出）；原有根目录 `.env*` 配置无需迁移。

### 前端预览（默认隔离模式）

```bash
pnpm dev
```

打开 <http://127.0.0.1:8787>。`pnpm dev` 启动 Vite 热更新与本地 B 站代理，不需要预先编译服务端。Windows 也可直接双击 `start-local.bat`（日志在 `outputs/local-server/`）。

默认模式只读加载示例曲库（`apps/web/data/sample-library.json`），不连接生产后端或数据库，也不能编辑。

### 本机后端与配置

需要联调账户、曲库编辑和点歌时，需准备本地 PostgreSQL 17：

1. 准备本机 PostgreSQL 17 的专用角色及其拥有的 `atlas_dev` 数据库。可写后端首次启动会从空库建表，以后只执行新增迁移。使用 Docker 可运行下面的命令。

```bash
docker run -d --name atlas-pg -e POSTGRES_USER=atlas_dev -e POSTGRES_PASSWORD=atlas_dev \
  -e POSTGRES_DB=atlas_dev -p 127.0.0.1:5432:5432 postgres:17
```

2. 复制 `.env.server.example` 为 `.env.server.local`，将 `DATABASE_URL` 指向该本地库，启动后端（默认监听 `127.0.0.1:8788`）：

```bash
pnpm dev:backend
```

3. 复制 `.env.local.example` 为 `.env.local`，设置 `NICOKARA_API_UPSTREAM=http://127.0.0.1:8788`，重启 `pnpm dev` 或 `pnpm start`。
4. 在网页上注册账号。要在本地管理订阅、导入、API Key 或其他账号，在开发数据库执行以下命令，将自己的账号设为管理员。

```bash
docker exec atlas-pg psql -U atlas_dev -c "UPDATE profiles SET role='admin' WHERE username='你的用户名'"
```

已登录时刷新页面即可看到管理入口。下次仍用原用户名和密码登录。

开发后端只接受回环地址的 `atlas_dev` 或 `atlas_dev_*` 数据库，调试请使用合成账号和曲库，切勿导入生产备份。只有明确需要连远程服务时，才在 `.env.local` 中同时配置远程 `NICOKARA_API_UPSTREAM` 与 `NICOKARA_ALLOW_REMOTE_API=true`（自动化测试禁用远程代理）。

#### 重建本地开发库

首次上线前若修改了基线，或旧开发库已有业务表却没有迁移记录，先停止本机后端。需要保留开发数据时，另建空库并修改 `DATABASE_URL`。确认可以清空示例中的本地 `atlas_dev` 后，运行以下命令重建。

```bash
docker exec atlas-pg dropdb -U atlas_dev atlas_dev
docker exec atlas-pg createdb -U atlas_dev atlas_dev
pnpm dev:backend
```

#### 新增数据库迁移

在 [SQL 迁移目录](apps/server/resources/migrations/) 中取下一个连续的四位编号，后接小写英文、数字和下划线组成的名称，例如 `0002_add_song_refs.sql`。文件使用 UTF-8 和 LF。每份文件只写可在事务内执行的 SQL，建表和回填可放在一起，事务由服务统一开启和提交。上线后保持已执行文件的名称和内容，修订写入下一份迁移。

写完后运行 `pnpm test`，验证从空库按顺序执行。涉及已有数据时，在留有代表性数据的本地开发库运行 `pnpm dev:backend` 并检查升级结果。运行 `pnpm build` 和 `pnpm test:local` 核对 ECS 包里的迁移。

#### 配置文件速查

| 示例文件                     | 本地配置文件              | 用途                                         |
| ---------------------------- | ------------------------- | -------------------------------------------- |
| `.env.local.example`         | `.env.local`              | 前端开发与本地服务的代理配置（从根目录读取） |
| `.env.server.example`        | `.env.server.local`       | 本地 Fastify 后端与 PostgreSQL 连接配置      |
| `ops/ecs/deploy.example.ps1` | `config/deploy.local.ps1` | 本机 Workbench 路径与 ECS 部署覆盖参数       |

生产环境配置位于 ECS 的 `/etc/nicokara-atlas/app.env`，不进入 Git。

## 常用命令

| 命令                                 | 用途                                                                       |
| ------------------------------------ | -------------------------------------------------------------------------- |
| `pnpm dev`                           | 启动前端 Vite 热更新预览与本地代理（`127.0.0.1:8787`，无需预编译后端）     |
| `pnpm start`                         | 构建前端并启动本地静态与代理服务（`127.0.0.1:8787`）                       |
| `pnpm start:server`                  | 跳过构建，直接启动已有 `dist/` 的本地服务                                  |
| `pnpm dev:backend`                   | 编译并启动本地 Fastify 5 后端（`127.0.0.1:8788`）                          |
| `pnpm build`                         | 按依赖顺序构建共享包、前端（根 `dist/`）与服务端（`apps/server/dist/`）    |
| `pnpm build:server`                  | 仅构建共享包与服务端 TypeScript                                            |
| `pnpm --filter=@atlas/web run build` | 仅构建前端静态产物                                                         |
| `pnpm lint`                          | 运行全仓 ESLint 检查                                                       |
| `pnpm typecheck`                     | 运行服务端、共享包、工具脚本、Worker 与前端 `vue-tsc` 类型检查             |
| `pnpm test`                          | 运行离线契约测试（`pnpm test:list` 查看清单）                              |
| `pnpm test:local`                    | 运行本地启动、隔离代理与发布包集成检查                                     |
| `pnpm test:browser`                  | 运行 Chromium 根页与公共弹窗浏览器契约检查                                 |
| `pnpm check:repository`              | 检查工作区与暂存区的仓库安全与隐私规范                                     |
| `pnpm check:push`                    | 推送前检查 `origin/main..HEAD` 提交范围                                    |
| `pnpm deploy:check`                  | Windows 下本地构建并验证 ECS 发布包（不上传）                              |
| `pnpm deploy`                        | Windows 下上传并原子切换 ECS 发布（健康检查失败自动回滚）                  |
| `pnpm server:backup`                 | 编译并执行加密数据库备份命令                                               |
| `pnpm server:restore-check`          | 编译并执行独立空库备份恢复校验                                             |
| `pnpm importer worker`               | 本机跑企划导入程序（要 `ATLAS_URL`、`ATLAS_API_KEY`，见 docs/importer.md） |

> 已安装 pnpm 依赖后，原有的 `npm start` / `npm run ...` 入口也可继续调用。直接运行编译后的服务端脚本或独立数据库检查前，请先执行 `pnpm build:server`。

## 测试与 CI

提交前推荐在根目录依次执行：

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm test:local
pnpm check:repository
git diff --check
```

- **离线测试**：`pnpm test` 无需账号、后端或数据库即可运行。
- **浏览器与 PostgreSQL 专项检查**：配置与运行方式见 [测试说明](tests/README.md)。
- **仓库检查**：`pnpm check:repository` 默认检查工作区与暂存区；提交后可用 `pnpm check:push` 或 `pnpm check:repository --range <base>..<head>` 核验提交范围。
- **CI 工作流**：详见 [Checks 工作流](.github/workflows/checks.yml)。在 Linux 和 Windows 上基于同一份 `pnpm-lock.yaml` 构建，Linux 额外执行 Chromium 契约检查，工作流不执行部署。直接 push 触发分支为 `main` 和 `codex/**`，其他分支可通过指向 `main` 的 PR 或 **Actions → Checks → Run workflow** 手动触发；纯 `README.md`、`DEVELOP.md` 或 `docs/` Markdown 变动仅跑快速检查。

## 打包与发布

### 本地验证 ECS 打包

在任意平台上构建并生成一个独立 ECS 发布包（选择尚未存在的 `outputs/` 子目录，不会上传）：

```bash
pnpm build
node scripts/build/package-ecs.ts outputs/ecs-check
tar -czf outputs/ecs-check.tar.gz -C outputs/ecs-check .
```

Windows PowerShell 可直接运行 `pnpm deploy:check`。生成的发布包包含前端 `dist/`、编译后的服务端、`@atlas/server` 生产依赖与 [ops/ecs/release-files.json](ops/ecs/release-files.json) 清单中的运维文件，零软链接，解包后可直接由 Node 启动（无需仓库、pnpm store、TypeScript 编译器或 loader）。

### 正式发布

- **ECS 发布**：获准发布时，在具备 Workbench CLI 与 ECS 权限的 Windows PowerShell 运行 `pnpm deploy`。脚本会上传 release、原子切换 `current` 并执行健康检查，失败时自动回滚至旧版本；生产配置与数据库保持原位，日常发布不传账户重置参数。详细运维、日志排查、备份与回滚见 [ECS 运维说明](apps/server/README.md)。
- **Cloudflare Worker**：两份 Wrangler 原始配置（主站与旧站 308 跳转）的本地 dry-run 与发布见 [Worker 说明](apps/worker/README.md)。

## 跨电脑协作

每台电脑独立克隆个人私有 fork、安装依赖并配置本机 `.env*`；将个人 fork 设为 `origin`，组织主仓设为 `upstream`：

```bash
git clone https://github.com/<你的用户名>/nicokara-atlas.git
cd nicokara-atlas
git remote add upstream https://github.com/KARAOKE-MASTER-ZJU/nicokara-atlas.git
git config --local remote.pushDefault origin
git fetch upstream
git switch --no-track -c refactor/my-task upstream/main
```

任务分支按工作主题命名。跨电脑接续时，在获准推送后执行 `git fetch origin` 与 `git switch --track origin/<任务分支>` 同步（已有同名分支先核对差异再快进）。Git 不同步本地配置、浏览器数据、数据库、备份与凭据。

## 相关文档

| 文档                                    | 内容                                          |
| --------------------------------------- | --------------------------------------------- |
| [架构导航](docs/architecture.md)        | 全仓模块分工、依赖关系与入口定位              |
| [重构设计](docs/redesign.md)            | 数据模型、审核、收录流水线与实施步骤          |
| [ECS 运维说明](apps/server/README.md)   | 线上进程、日志、发布前后检查与回滚            |
| [备份与恢复](docs/ecs-backups.md)       | 加密分片备份、定时任务与独立空库恢复演练      |
| [Worker 说明](apps/worker/README.md)    | Cloudflare Edge 入口、Wrangler 配置与本地验证 |
| [KTV 点歌](apps/server/KTV.md)          | 点歌平台接口、单首与分批点歌、测试说明        |
| [企划导入](docs/importer.md)            | 导入程序、工作程序协议、目录与导入            |
| [人声检测](apps/vocal-worker/README.md) | 人声检测工作程序、模型与运行                  |
| [工作程序服务](ops/workers/README.md)   | 两个工作程序的 systemd 安装与升级             |
| [测试说明](tests/README.md)             | 离线、浏览器与本地启动检查入口                |
