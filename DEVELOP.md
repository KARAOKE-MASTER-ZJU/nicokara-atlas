# 开发说明

## 工程结构

仓库使用 **pnpm workspace** 管理应用、共享包与运维配置。

```text
apps/
├── web/                  # Vue 3 + TypeScript + Vite 前端（源码在 src/，内置曲库在 data/）
├── server/               # Node.js 24 + Fastify 5 + TypeScript 主后端（含订阅、失效检查的后台循环）
├── importer/             # 企划导入工作程序（Node 直接跑 TS，不依赖 npm 包）
└── vocal-worker/         # 人声检测工作程序（Python + ONNX Runtime）
packages/
├── shared/               # 跨端纯业务规则（@atlas/shared/rules/*）与 Node 工具（@atlas/shared/node/*）
└── bilibili/             # 运行时无关的 B 站上游查询、分页、限速与缓存库
ops/
├── package/              # 站点发布包构建脚本、数据库 Compose、systemd 服务与 Nginx 示例
└── workers/              # 企划导入与人声检测发布包构建脚本、systemd 服务与部署说明
scripts/                  # 本地开发、构建与检查
tests/                    # 跨应用集成测试、共用夹具与测试工具
docs/                     # 架构与运维文档
```

修改后端业务时从[业务模块](apps/server/src/modules/)进入。数据库改动放在 [SQL 迁移目录](apps/server/resources/migrations/)。

下文命令均在仓库根目录执行。前端构建输出至根 `dist/`，服务端编译输出至 `apps/server/dist/`。

## 开发约定

在 `apps/web/src/` 和 `apps/server/src/` 中，导入同目录或子目录的模块用 `./`，向上跨目录用 `@/`，从各自应用的 `src/` 起写。服务端导入保留 `.js` 后缀。引用 `src/` 以外的文件（如前端内置曲库）用相对路径。

- **前端**：Vue 3 + Pinia + Vite，开启 strict TypeScript（`vue-tsc` 检查）。全局仅保留 `@layer`、设计 Token、双皮肤与基础基类，组件样式放在对应 SFC 中。
- **后端**：Node.js 24 + Fastify 5 + strict TypeScript（`NodeNext`），按 `http/routes`（路由与校验）→ `modules`（业务服务与 Repository）→ `infra/db`（连接池与显式 `PoolClient` 事务）分层，保留既有 PostgreSQL 表结构。
- **共享包** `packages/shared` 和 `packages/bilibili` 通过工作区链接供各应用使用。单独修改共享包时，运行 `pnpm -r --filter=@atlas/bilibili... run build` 更新 JavaScript 和类型声明。
- 构建产物中的 `/src/runtime-config.json` 使用同源 `/api`。直接预览 `dist/` 也会访问这个地址。要浏览只读示例曲库，使用默认配置运行 `pnpm dev` 或 `pnpm start`。

## 环境准备与本地运行

安装 Git、Node.js **24.19.0** 和 pnpm **11.13.1**（参考 [pnpm 安装说明](https://pnpm.io/installation)）。所有依赖统一在仓库根目录安装，不在子包单独安装，也不生成 npm 锁文件。

```bash
node --version
pnpm --version
pnpm install --frozen-lockfile
```

拉取新的锁文件后，照常运行 `pnpm dev` 或其他脚本，pnpm 会按锁文件更新本地依赖。手工修改 `package.json` 中的依赖后，运行 `pnpm install --no-frozen-lockfile` 更新 `pnpm-lock.yaml`，将两个文件一起提交。

### 前端预览（默认隔离模式）

```bash
pnpm dev
```

开发和预览默认使用 <http://127.0.0.1:8787>，端口被占用时会直接退出。在根目录 `.env.local` 设置 `NICOKARA_LOCAL_PORT=8790` 可改用其他空闲端口。`pnpm dev` 启动 Vite 热更新与本地 B 站代理，不需要预先编译服务端。

开发和预览默认只监听本机。如需从局域网访问，在根目录 `.env.local` 设置 `NICOKARA_LOCAL_HOST=0.0.0.0`，或填指定网卡的地址，然后重启。

默认模式只读加载示例曲库（`apps/web/data/sample-library.json`），不连接生产后端或数据库，也不能编辑。

### 本机后端与配置

联调账户、曲库编辑和点歌需要 PostgreSQL 17。

1. 准备数据库和拥有该库的角色。例如，可以用 Docker 在本机建立 `atlas_dev` 数据库。

```bash
docker run -d --name atlas-pg -e POSTGRES_USER=atlas_dev -e POSTGRES_PASSWORD=atlas_dev \
  -e POSTGRES_DB=atlas_dev -p 127.0.0.1:5432:5432 postgres:17
```

2. 复制 `.env.server.example` 为 `.env.server.local`，设置 `DATABASE_URL`。运行 `pnpm dev:backend` 时，后端默认在该地址指向的库上执行迁移，并监听 `127.0.0.1:8788`。

```bash
pnpm dev:backend
```

3. 复制 `.env.local.example` 为 `.env.local`，设置 `NICOKARA_API_UPSTREAM=http://127.0.0.1:8788`。如果改了后端的 `PORT`，将这个地址的端口也改成相同的值，再重启 `pnpm dev` 或 `pnpm start`。
4. 在网页上注册账号。在仓库根目录执行以下命令，将自己的账号设为管理员。把“你的用户名”换成注册时的用户名。

```bash
node --env-file=.env.server.local apps/server/dist/main.js role "你的用户名" admin
```

已登录时刷新页面即可看到管理入口。将最后一个参数换成 `trusted` 或 `user`，可分别设为受信任账号或普通账号。之后可在用户管理页把其他账号设为管理员，取消管理员身份仍用上述命令。

调试请使用合成账号和曲库，切勿导入生产备份。只有明确需要连远程服务时，才在 `.env.local` 中同时配置远程 `NICOKARA_API_UPSTREAM` 与 `NICOKARA_ALLOW_REMOTE_API=true`（自动化测试禁用远程代理）。

#### 重建本地开发库

首次上线前若修改了基线，或旧开发库已有业务表却没有迁移记录，先停止本机后端。需要保留开发数据时，另建空库并修改 `DATABASE_URL`。确认可以清空示例中的本地 `atlas_dev` 后，运行以下命令重建。

```bash
docker exec atlas-pg dropdb -U atlas_dev atlas_dev
docker exec atlas-pg createdb -U atlas_dev atlas_dev
pnpm dev:backend
```

#### 新增数据库迁移

在 [SQL 迁移目录](apps/server/resources/migrations/) 中取下一个连续的四位编号，后接小写英文、数字和下划线组成的名称，例如 `0002_add_song_refs.sql`。文件使用 UTF-8 和 LF。每份文件只写可在事务内执行的 SQL，建表和回填可放在一起，事务由服务统一开启和提交。上线后保持已执行文件的名称和内容，修订写入下一份迁移。

写完后运行 `pnpm test`，验证从空库按顺序执行。涉及已有数据时，在留有代表性数据的本地开发库运行 `pnpm dev:backend` 并检查升级结果。要验证发布包中的迁移，用 `ops/package/build.sh` 打包并在空库按发布包方式启动，再检查 `/api/health`。

#### 配置文件速查

| 示例文件                       | 使用位置                       | 用途                                                |
| ------------------------------ | ------------------------------ | --------------------------------------------------- |
| `.env.local.example`           | `.env.local`                   | 前端开发与本地服务的代理配置（从根目录读取）        |
| `.env.server.example`          | `.env.server.local`            | 本地 Fastify 后端与 PostgreSQL 连接配置             |
| `ops/package/site.env.example` | `/opt/nicokara-atlas/site.env` | 站点运行环境、数据库连接、允许的来源和 B 站等级门槛 |

## 常用命令

| 命令                                 | 用途                                                                       |
| ------------------------------------ | -------------------------------------------------------------------------- |
| `pnpm dev`                           | 启动前端 Vite 热更新预览与本地代理（`127.0.0.1:8787`，无需预编译后端）     |
| `pnpm start`                         | 构建站点后用 Vite 预览，并提供本地 API（`127.0.0.1:8787`）                 |
| `pnpm dev:backend`                   | 编译并启动本地 Fastify 5 后端（`127.0.0.1:8788`）                          |
| `pnpm build`                         | 按工作区依赖顺序运行各包的构建，生成根 `dist/` 和 `apps/server/dist/`      |
| `pnpm build:server`                  | 仅构建共享包与服务端 TypeScript                                            |
| `pnpm --filter=@atlas/web run build` | 检查前端类型并构建网页及所需的共享包                                       |
| `pnpm lint`                          | 运行全仓 ESLint 检查                                                       |
| `pnpm typecheck`                     | 运行服务端、共享包、工具脚本、企划导入程序与前端 `vue-tsc` 类型检查        |
| `pnpm test [目录或文件…]`            | 先编译服务端，再运行全部或指定范围的离线测试                               |
| `pnpm test:local`                    | 验证本地隔离模式、显式代理与构建产物的运行配置                             |
| `pnpm test:browser`                  | 运行 Chromium 根页与公共弹窗浏览器契约检查                                 |
| `pnpm check:repository`              | 检查工作区与暂存区的仓库安全与隐私规范                                     |
| `pnpm check:push`                    | 推送前检查 `origin/main..HEAD` 提交范围                                    |
| `pnpm server:backup`                 | 编译并执行加密数据库备份命令                                               |
| `pnpm server:restore-check`          | 编译并执行独立空库备份恢复校验                                             |
| `pnpm importer worker`               | 本机跑企划导入程序（要 `ATLAS_URL`、`ATLAS_API_KEY`，见 docs/importer.md） |

> 已安装 pnpm 依赖后，原有的 `npm start` / `npm run ...` 入口也可继续调用。直接运行编译后的服务端脚本或独立数据库检查前，请先执行 `pnpm build:server`。

## 测试与检查

开发时可按目录或文件只跑改动涉及的离线测试，目录和文件可以混着传：

```bash
pnpm test                                                       # 全部离线测试
pnpm test apps/server/test/catalog                              # 只跑该目录下的测试
pnpm test apps/web/test packages/shared/test/search-rules.check.mjs
```

合并前在根目录跑一次全量检查；改动共享规则（`packages/shared`）或数据库迁移会牵连其他模块，也应跑全量：

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm test:local
pnpm check:repository
git diff --check
```

- **离线测试**：`pnpm test` 无需账号、后端或数据库即可运行；各模块测试放在各自应用或共享包的 `test/` 目录（本地代理测试在 `scripts/dev/`）。
- **浏览器与启动检查**：配置与运行方式见 [测试说明](tests/README.md)。
- **仓库检查**：`pnpm check:repository` 默认检查工作区与暂存区；提交后可用 `pnpm check:push` 或 `pnpm check:repository --range <base>..<head>` 核验提交范围。
- **GitHub Actions**：只有 [发布包工作流](.github/workflows/site-package.yml)，在 PR 和推送时构建三个发布包并做启动检查。测试、lint、类型和浏览器检查都在本地运行。

## 打包与发布

[发布包工作流](.github/workflows/site-package.yml)会在推送到 `main` 分支、提交 PR 或推送 `v*` 标签时构建并检查站点、企划导入和人声检测三个发布包，打标签时一起附到 GitHub Releases。要在本地构建，或在服务器上手动部署、升级和回滚，站点按 [发布包部署说明](ops/package/README.md) 操作，两个工作程序按 [工作程序部署说明](ops/workers/README.md) 操作。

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

| 文档                                    | 内容                                       |
| --------------------------------------- | ------------------------------------------ |
| [架构导航](docs/architecture.md)        | 全仓模块分工、依赖关系与入口定位           |
| [重构设计](docs/redesign.md)            | 数据模型、审核、收录流水线与实施步骤       |
| [ECS 运维说明](apps/server/README.md)   | 线上进程、日志、发布前后检查与回滚         |
| [备份与恢复](docs/ecs-backups.md)       | 加密备份、定时任务、恢复到空库与恢复演练   |
| [KTV 点歌](apps/server/KTV.md)          | 点歌平台接口、单首与分批点歌、测试说明     |
| [企划导入](docs/importer.md)            | 导入程序、工作程序协议、目录与导入         |
| [人声检测](apps/vocal-worker/README.md) | 人声检测工作程序、模型与运行               |
| [工作程序部署](ops/workers/README.md)   | 企划导入与人声检测的独立发布包、安装与升级 |
| [测试说明](tests/README.md)             | 离线、浏览器与本地启动检查入口             |
