# Nicokara Song Atlas

> **先看架构导航：[目录职责与开发速查](<docs/architecture.md>)**。前端见[Vue 源码](<apps/web/src/frontend/>)，后端见[ECS 与运维](<server/README.md>)；工具、测试、共享规则和边缘入口分别见[脚本](<scripts/README.md>)、[测试](<tests/README.md>)、[共享规则](<shared/README.md>)、[Worker](<worker/README.md>)。

歌曲 / Nicokara 资料库，支持曲库检索、多标签筛选、B 站资源搜索、账户收藏和点歌。

本项目按**私有仓库**协作；未添加开源许可证，也未完成曲库、图片及素材的公开授权审查。保留现有曲库、必要测试快照与素材，不应据此对外宣称开源。

组织主仓：[KARAOKE-MASTER-ZJU/nicokara-atlas](https://github.com/KARAOKE-MASTER-ZJU/nicokara-atlas)。项目关系与协作要求参考[组织飞书首页](https://jcntv1iqoo5s.feishu.cn/wiki/SG9vw1JOViCrQfkl9tbcNqClnXe)、[内部开发说明](https://jcntv1iqoo5s.feishu.cn/wiki/FozEw4uCki4Q2ik4vcYc1znknAe)及[点歌项目说明](https://jcntv1iqoo5s.feishu.cn/wiki/C8wvw4bGYi5cokkMFJDcAar3nZg)（2026-10-12 已核对；访问遵循飞书权限）。Nicokara Atlas 提供曲库检索、标签筛选和向房间提交资源；`ktv-song-web` 管理排队，`ktv-casting-android-app` / `ktv-casting` 负责投屏。连接房间使用 `https://ktv.starfreedomx.top/room?roomId=...`，投屏仍按现有工具教程操作。

生产入口：[nicokara-atlas.com](https://nicokara-atlas.com)。网站、账户和曲库由 ECS + PostgreSQL 提供，Supabase 仅用于加密备份。当前开发步骤如下；旧 Cloudflare/Supabase 建站、匿名写入等方案已移入[历史说明](docs/history/README-before-github.md)，不要按历史方案配置新电脑。

## 新电脑：克隆到启动

1. 安装 Git、Node.js **24.19.0** 和 [pnpm](https://pnpm.io/installation) **11.13.1**。`.node-version`、`package.json` 和 `pnpm-lock.yaml` 固定版本。使用同一个 GitHub 账户登录 GitHub CLI / Git Credential Manager；凭据由每台电脑单独保管。
2. 同一 NSH1RO 账户的每台电脑独立克隆[个人私有 fork](https://github.com/NSH1RO/nicokara-atlas)，再添加组织主仓；不要通过网盘同步整个工作目录。其他贡献者先创建自己的私有 fork，并替换下列 `NSH1RO`：

   ```bash
   git clone https://github.com/NSH1RO/nicokara-atlas.git
   cd nicokara-atlas
   git remote add upstream https://github.com/KARAOKE-MASTER-ZJU/nicokara-atlas.git
   git config --local remote.pushDefault origin
   git config --local push.default current
   git fetch upstream
   node --version
   pnpm --version
   pnpm install --frozen-lockfile
   pnpm start
   ```

3. 打开 <http://127.0.0.1:8787>。`pnpm start` 构建并启动本机服务，`pnpm run dev` 在同一地址提供 Vite 热更新。两者按 Ctrl+C 停止。Windows 也可双击 `start-local.bat`，它会在后台启动服务，日志位于 `outputs/local-server/`。已有旧服务或配置不一致时，先停止旧进程再启动；启动器不会复用不明配置的旧代理。

在仓库根目录安装依赖。Windows 的 `start-local.bat` 仍直接调用 Node 启动器。安装完成后，已有的 `npm start` 和 `npm run …` 命令也可继续用。不要同步 `node_modules`，依赖变更时更新所属包的 `package.json` 和根 `pnpm-lock.yaml`。

## 开发配置与数据隔离

新克隆无需任何生产凭据。默认读取仓库曲库，数据保存在当前浏览器；账户登录、云端收藏和后台任务需要独立后端。B 站搜索仍可能访问公开上游接口，但不会连接生产账户和数据库。

| 文件 / 环境变量 | 用途 |
| --- | --- |
| `.env.local.example` → `.env.local` | 可选本地 API 代理配置；默认留空，`pnpm start` 和 `pnpm run dev` 均读取 |
| `.env.server.example` → `.env.server.local` | 可选本机 PostgreSQL 后端配置 |
| `.env.test.example` → `.env.test.local` | 可选一次性测试数据库配置 |
| `config/deploy.example.ps1` → `config/deploy.local.ps1` | 可选本机 Workbench 路径和 ECS 实例覆盖 |
| `NICOKARA_PYTHON` | 可选人声检测 Python 3.12 可执行文件 |

本机配置、凭据和生成结果不进 Git。浏览器从同源 `/src/runtime-config.json` 读取公开配置。静态构建默认是 `isolated`，本机代理和 ECS 打包才提供 `ecs`，API 使用同源 `/api`。配置文件独立于 Vite 哈希资产，只能放公开设置。

需要完整账户 / 后台功能时，安装 PostgreSQL 17，在**本机**创建独立角色与 `atlas_dev` 数据库，角色只拥有该库权限。复制并编辑 `.env.server.local`，将 `server/schema.sql` 应用到这个开发数据库，然后：

```bash
pnpm run dev:backend
```

在 `.env.local` 设置 `NICOKARA_API_UPSTREAM=http://127.0.0.1:8788`，重启前端。后端启动会创建兼容附加表。不要把生产备份导入 Git 或测试环境；本地使用仓库曲库和合成账户。该开发入口仅接受 loopback 地址的 `atlas_dev` 数据库。

生产配置留在 ECS 的 `/etc/nicokara-atlas/app.env`，由 systemd 加载，开发启动和 CI 不读取它。只有明确需要线上调试时，才同时设置远程 `NICOKARA_API_UPSTREAM` 与 `NICOKARA_ALLOW_REMOTE_API=true`；此模式的操作会作用于真实线上数据，不用于自动化测试。

## 构建与检查包

`pnpm run build` 将前端构建到根 `dist/`，并将服务端 TypeScript 编译到 `server/dist/`。开发和检查命令会按需编译。直接用 Node 运行服务端入口、运维脚本或独立 PG 检查前，先执行 `pnpm run build:server`。需要直接运行已有构建时用 `pnpm run start:server`。开发和构建产物都通过 HTTP 使用，不直接打开本地 HTML。

安装依赖并构建后，运行 `node scripts/build/package-ecs.mjs outputs/ecs-check` 在本机打包。目标必须是新目录。打包替换独立运行时配置，不改哈希资源或账户数据，也不会发布。

## 检查

```bash
pnpm run typecheck
pnpm test
pnpm run lint
pnpm run build
pnpm run test:local
pnpm run check:repository
```

`check:repository` 默认分别检查工作区和 Git 暂存区的实际内容；可用 `pnpm run check:repository --staged` 或 `pnpm run check:repository --worktree` 单独检查。提交后、推送前运行 `pnpm run check:push`，检查 `origin/main..HEAD` 中每个提交的文件快照，包含后来被删除或修正的内容及合并提交。先同步 `origin/main`；需要不同基准时运行 `pnpm run check:repository --range <base>..<head>`。缺失引用或浅克隆会检查失败，不会跳过。CI 使用事件的提交范围；新分支和手动运行扫描完整可达历史。输出只报告位置和敏感信息类型，不打印值；规则覆盖之外的数据仍需人工审阅。

`pnpm test` 使用 Node 测试运行器，递归发现 [scripts](<scripts/README.md>)、[server](<server/README.md>)、[worker](<worker/README.md>)、[B 站库测试](<packages/bilibili/test/>)、[tests](<tests/README.md>) 下的自动化 `*.check.mjs`，不会扫描 `outputs/` 中的旧副本。浏览器、数据库、启动集成检查和依赖历史输出的工具明确排除；可用 `pnpm run test:list` 查看实际清单。默认测试使用固定快照 / 模拟接口，不需要数据库和生产凭据。`typecheck` 检查 Vue 单文件组件、TypeScript、构建配置和已接入检查的服务端模块。

修改前端直接编辑 [apps/web/src/frontend](apps/web/src/frontend/)。客户端、服务端和 Worker 共用 [shared/rules](shared/README.md)。[内置曲库 JSON](src/imported-data.json) 是默认离线数据，构建不会覆盖 ECS 数据库。

GitHub Actions 的完整检查在 Windows 和 Linux 上运行锁文件安装、仓库检查、离线测试、Lint、构建及本地启动检查；类型检查包含在构建中，不再单独重复执行。曲库与公共弹窗的浏览器契约只在 Linux 运行。Actions 只有读取仓库权限，无生产 Secrets，无部署步骤；推送或合并不会自动部署。ECS 发布仍使用 `scripts/deploy-ecs.ps1`，保留构建、健康检查、失败自动回滚，以及发布后的线上资产验证。

个人 fork 的 `main` / `codex/**` 推送、主仓 `main` 推送和目标为 `main` 的 PR 执行检查。主仓 `codex/**` 推送只产生跳过的工作流，不执行完整检查，由随后创建的主仓内部 PR 检查合并结果，避免重复运行。个人 fork 首次使用时，必须在 Actions 页面确认 **I understand my workflows, go ahead and enable them**；仅看到 API 的 `enabled: true` 或工作流 `active`，不能证明已经完成这一步。2026-10-20 已为 `NSH1RO/nicokara-atlas` 完成启用。

仅修改 `README.md` 或 `docs/` 下 Markdown 文件时走快速检查：仍执行仓库安全检查和差异空白检查，跳过安装依赖及两平台完整检查。其他 Markdown（包括 `AGENTS.md`、运行说明和技能）、工作流、配置及混合改动均执行完整检查。PR 比较整个任务分支与目标分支的共同祖先，重命名同时检查旧路径；新建分支、无法读取比较历史和手动补跑一律执行完整检查。

组织主仓的私有 fork PR 仍被组织策略禁止运行 Actions（2026-10-20 核验）。当前账户具有仓库管理员权限，但不是组织所有者。需要自动 PR 检查时，由有写权限的维护者在获准提交主仓后，将已检查的分支推送到主仓 `codex/**`，再建立**主仓内分支 → main** 的 PR。不要使用 `pull_request_target` 执行未审查的 PR 代码来绕过限制。若要直接从 fork 提 PR，需组织所有者先允许 `Run workflows from fork pull requests`，再由仓库启用；保持写令牌、Secrets / 变量传递关闭，无写权限贡献者的运行需审批。

工作流也支持 **Actions → Checks → Run workflow** 手动补跑；可填写完整 commit SHA / ref，留空则检查所选分支。PR 默认检查 GitHub 的合并结果，手动补跑则检查指定版本。代码 PR 合并前确认 `scope`、Linux 和 Windows 检查均为 `success`，且对应当前 PR 最新版本；纯文档 PR 要求 `scope` 成功，两平台检查按条件跳过。无运行记录、仍在运行或取消均不算通过；主仓分支 push 的跳过记录不能作为合并依据。

可选浏览器检查：

```bash
pnpm --filter=@atlas/web exec playwright install chromium
pnpm run test:browser
```

浏览器契约以实际交互结果为准。其他一次性功能与视觉验证留在验收环境，见[测试入口](tests/README.md)。

真实 PostgreSQL 检查是独立选项：先创建仅本机可访问、专用角色拥有的一次性 `atlas_test` 数据库，填写 `.env.test.local`，再运行例如：

```bash
node --env-file=.env.test.local server/library/history.pg-check.mjs
node --env-file=.env.test.local server/accounts/account-access.pg-check.mjs
```

所有 `*.pg-check.mjs` 及两项数据库集成脚本只接受 `ATLAS_TEST_DATABASE_URL`，忽略继承的 `DATABASE_URL`，拒绝远程地址、非测试库名及连接 query 覆盖。两项集成检查另需唯一的 `ATLAS_TEST_SCHEMA=atlas_test_...`。这些脚本会创建临时表 / schema 并写测试数据；只有独立测试库才可运行，不能使用指向生产的隧道。`server/restore-check.mjs` 属于人工备份恢复演练，不属于测试集。未配置 PostgreSQL 时不运行这些检查。

## 多电脑协作

每台电脑独立克隆、独立安装依赖、独立配置登录信息。组织主仓的 `main` 为稳定分支。按照飞书内部说明，日常开发在**自己的私有 fork** 中进行；同一账户在多台电脑上克隆同一个 fork，不同任务使用不同的 `codex/` 分支，通过 PR 合并回组织主仓。

**当前状态（2026-10-12）**：组织及本仓库已允许私有 fork，个人 fork `NSH1RO/nicokara-atlas` 已建立，组织主仓和个人 fork 均保持私有。

| 本地远端 | 地址 | 用途 |
| --- | --- | --- |
| `origin` | `https://github.com/NSH1RO/nicokara-atlas.git` | 个人 fork，推送任务分支、在自己的电脑间接续工作 |
| `upstream` | `https://github.com/KARAOKE-MASTER-ZJU/nicokara-atlas.git` | 组织主仓，拉取已合并的稳定版本、接收 PR |

新电脑按上面的“克隆到启动”步骤配置一次即可。已有电脑若仍将组织仓库命名为 `origin`，先运行 `git status` 和 `git remote -v` 核对；**仅当 `origin` 确实指向组织主仓且没有 `upstream` 时**，执行以下转换。它只调整远端及跟踪关系，不替换工作区文件：

```bash
git remote rename origin upstream
git remote add origin https://github.com/NSH1RO/nicokara-atlas.git
git fetch origin
git branch --set-upstream-to=origin/main main
git config --local remote.pushDefault origin
git config --local push.default current
git remote -v
```

已经配置好的电脑无需重复转换。默认推送目标是个人 `origin`；组织主仓通过 PR 更新。`main` 只用于同步稳定版本，开发改动提交到 `codex/` 任务分支。

开始工作前：

```bash
git status
# 有未提交修改时先提交到当前任务分支，或明确暂存到 stash；不要覆盖它们。
git switch main
git pull --ff-only origin main
git fetch upstream
git merge --ff-only upstream/main
git push origin main
git switch -c codex/my-task
pnpm install --frozen-lockfile
```

结束工作、换电脑之前，先完成检查，再：

```bash
git status --short
git diff
git add <本次需要提交的文件>
git diff --cached --stat
pnpm run check:repository
git commit -m "说明本次修改"
pnpm run check:push
git push -u origin codex/my-task
```

统一流程为：同步稳定 `main` → 创建 `codex/` 任务分支 → 检查、提交并推送个人 fork → 获准后创建主仓内部 PR → 合并后同步个人 fork `main`。不再从个人 `main` 开发或提任务 PR。

默认仍只向个人 fork 推送。用户授权提交主仓时，有主仓写权限的维护者额外执行 `git push upstream codex/my-task`，再从 **`KARAOKE-MASTER-ZJU/nicokara-atlas:codex/my-task`** 向同仓库 **`main`** 建立 PR，核对差异及上述 CI 结果后合并。直接从 **`NSH1RO/nicokara-atlas:codex/my-task`** 向主仓提 PR 仍受上述组织策略限制。`codex/my-task` 是示例名称，每个任务换一个分支名。合并后，两台电脑分别重新执行上面的 `main` 同步步骤；个人 fork 不会仅因组织主仓合并了 PR 就自动同步。快进同步失败时先排查两边独有提交；在任务分支解决差异，不强推或反复创建同步 PR。

另一台电脑接续尚未合并的任务时，先保存当前工作，再运行：

```bash
git fetch origin
git switch --track origin/codex/my-task
pnpm install --frozen-lockfile
```

如果该电脑已存在同名本地分支，改用 `git switch codex/my-task`、`git pull --ff-only origin codex/my-task`。不要重新创建同一任务分支，避免两台电脑同时推送同一分支。新建分支前及换电脑前都要确认需要同步的修改已提交并推送。

出现冲突时，先保存当前工作，`git fetch upstream`，在任务分支执行 `git merge upstream/main`；逐文件处理冲突标记，保留两边需要的改动，运行相关检查后 `git add`、提交合并并推送。需要暂缓解决时用 `git merge --abort` 返回合并前状态。不要使用 `git reset --hard` 或强推来解决不明差异。

按组织约定，个人 fork 的开发 release tag 使用 `vA.B.C-dev(.name)(.description)`，开发 tag 不推送至组织主仓。组织主仓正式 / 预发布 tag 使用 `vA.B.C`、`vA.B.C-alpha` 等 SemVer 形式。本次首次导入不建立 release 或 tag。

Git **只同步已提交且推送的文件**。未提交修改、stash、浏览器 LocalStorage / IndexedDB / 登录状态、收藏草稿、运行数据库、备份、缓存、日志、Cookie 和凭据都不会随 Git 同步。线上数据库也不会因 `git pull` 被下载。本机浏览器数据需要应用内导出 / 导入；凭据通过安全渠道单独配置，不能贴进提交、Issue 或 PR。

## 部署

按 [AGENTS.md](AGENTS.md) 确认发布范围并完成检查后，使用现有 ECS 脚本。不重置账户或数据库，不执行破坏性迁移。

在 Windows PowerShell 安装并独立认证阿里云 Workbench CLI，凭据保留在该电脑的 `~/.workbench/config.json`。CLI 从 PATH / `NICOKARA_WORKBENCH_CLI` 查找，兼容旧 `.tools/workbench/` 路径。需要覆盖配置时先 `. ./config/deploy.local.ps1`。然后：

```bash
pnpm run deploy:check
pnpm run deploy
```

也可直接执行 `powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/deploy-ecs.ps1`。脚本构建并打包，上传新 release，原子切换 `current`，执行健康检查，失败自动回滚旧代码；正常发布不覆盖生产配置和数据库。不要使用账户重置参数。发布后检查 <https://nicokara-atlas.com/api/health> 及本次变更的实际线上资产。更详细的服务、备份恢复和数据库说明见 [ECS 运维说明](server/README.md)。

`config/runtime-files.json` 明确列出发布所需的服务端、采集和共享源码，测试、历史报告与一次性修复不会打入生产包。添加运行时模块或文件依赖时同步更新清单，`pnpm test` 会校验静态依赖。发布包包含编译后的 `server/dist/`，不需要 TypeScript 编译器或 loader。打包用 pnpm 的内建 deploy 从 `@atlas/server` 取生产依赖（包括 `@atlas/bilibili`，不含 Worker 入口和 Wrangler），服务器启动不需要 pnpm 或 workspace。打包目录必须是新目录。公开 JSON 单独替换，`/assets/` 中的哈希文件保持不变。

## 项目结构

从[架构导航](docs/architecture.md)查页面装配、组件、业务逻辑、数据访问或服务端模块的修改位置。静态图标放在 [apps/web/public/icons](apps/web/public/icons/)，生产运行时文件登记在 [config/runtime-files.json](config/runtime-files.json)。

曲库采用 `Track → SongVersion → Video`。标签按所属层级匹配，多个资源标签须由同一可用资源满足。专项操作见[元数据采集](scripts/metadata/README.md)、[点歌](server/KTV.md)和[人声检测](server/VOCAL.md)。
