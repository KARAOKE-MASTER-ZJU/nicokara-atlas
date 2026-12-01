# Nicokara Song Atlas

> **先看架构导航：[目录职责与开发速查](<docs/architecture.md>)**。前端见[浏览器源码](<src/app/README.md>)，后端见[ECS 与运维](<server/README.md>)；工具、测试、共享规则和上游接口分别见[脚本](<scripts/README.md>)、[测试](<tests/README.md>)、[共享规则](<shared/README.md>)、[Worker](<worker/README.md>)。本次仅重组目录和路径，npm 命令与业务行为不变。

歌曲 / Nicokara 资料库，支持曲库检索、多标签筛选、B 站资源搜索、账户收藏和点歌。

本项目按**私有仓库**协作；未添加开源许可证，也未完成曲库、图片及素材的公开授权审查。保留现有曲库、必要测试快照与素材，不应据此对外宣称开源。

组织主仓：[KARAOKE-MASTER-ZJU/nicokara-atlas](https://github.com/KARAOKE-MASTER-ZJU/nicokara-atlas)。项目关系与协作要求参考[组织飞书首页](https://jcntv1iqoo5s.feishu.cn/wiki/SG9vw1JOViCrQfkl9tbcNqClnXe)、[内部开发说明](https://jcntv1iqoo5s.feishu.cn/wiki/FozEw4uCki4Q2ik4vcYc1znknAe)及[点歌项目说明](https://jcntv1iqoo5s.feishu.cn/wiki/C8wvw4bGYi5cokkMFJDcAar3nZg)（2026-10-12 已核对；访问遵循飞书权限）。Nicokara Atlas 提供曲库检索、标签筛选和向房间提交资源；`ktv-song-web` 管理排队，`ktv-casting-android-app` / `ktv-casting` 负责投屏。连接房间使用 `https://ktv.starfreedomx.top/room?roomId=...`，投屏仍按现有工具教程操作。

生产入口：[nicokara-atlas.com](https://nicokara-atlas.com)。网站、账户和曲库由 ECS + PostgreSQL 提供，Supabase 仅用于加密备份。当前开发步骤如下；旧 Cloudflare/Supabase 建站、匿名写入等方案已移入[历史说明](docs/history/README-before-github.md)，不要按历史方案配置新电脑。

## 新电脑：克隆到启动

1. 安装 Git、Node.js **24.19.0**（含 npm；项目验证版本 **11.17.0**）。`.node-version`、`package.json` 和 `package-lock.json` 固定版本要求。使用同一个 GitHub 账户登录 GitHub CLI / Git Credential Manager；凭据由每台电脑单独保管。
2. 同一 NSH1RO 账户的每台电脑独立克隆[个人私有 fork](https://github.com/NSH1RO/nicokara-atlas)，再添加组织主仓；不要通过网盘同步整个工作目录。其他贡献者先创建自己的私有 fork，并替换下列 `NSH1RO`：

   ```bash
   git clone https://github.com/NSH1RO/nicokara-atlas.git
   cd nicokara-atlas
   git remote add upstream https://github.com/KARAOKE-MASTER-ZJU/nicokara-atlas.git
   git config --local remote.pushDefault origin
   git config --local push.default current
   git fetch upstream
   node --version
   npm --version
   npm ci
   npm start
   ```

3. 打开 <http://127.0.0.1:8787>。`npm start` / `npm run dev` 会构建并启动本地服务，按 Ctrl+C 停止。Windows 也可双击 `start-local.bat`，它会在后台启动服务，日志位于 `outputs/local-server/`。已有旧服务或配置不一致时，先停止旧进程再启动；启动器不会复用不明配置的旧代理。

标准 Node/npm 安装不依赖 Codex。根目录 `npm.cmd` 优先使用 Node 自带 npm，保留 `.tools/npm` 与旧运行库作为这台电脑的兼容回退。PowerShell 遇到 `npm.ps1` 执行策略限制时使用 `npm.cmd`（或 `./npm.cmd`）。不要同步 `node_modules`；依赖变更时同时提交 `package.json` 和锁文件，其余电脑重新 `npm ci`。

## 开发配置与数据隔离

新克隆无需任何生产凭据。默认读取仓库曲库，数据保存在当前浏览器；账户登录、云端收藏和后台任务需要独立后端。B 站搜索仍可能访问公开上游接口，但不会连接生产账户和数据库。`npm run dev:frontend` 提供 Vite 热更新，仅有前端功能。

| 文件 / 环境变量 | 用途 |
| --- | --- |
| `.env.local.example` → `.env.local` | 可选本地 API 代理配置；默认留空，`npm start` 自动读取 |
| `.env.server.example` → `.env.server.local` | 可选本机 PostgreSQL 后端配置 |
| `.env.test.example` → `.env.test.local` | 可选一次性测试数据库配置 |
| `config/deploy.example.ps1` → `config/deploy.local.ps1` | 可选本机 Workbench 路径和 ECS 实例覆盖 |
| `NICOKARA_PLAYWRIGHT_MODULE` / `NICOKARA_BROWSER_CHANNEL` | 可选自定义 Playwright 模块与浏览器（例如 `msedge`） |
| `NICOKARA_PYTHON` | 可选人声检测 Python 3.12 可执行文件 |

本机配置、凭据及生成结果已由 `.gitignore` 排除。浏览器可下载的 JS 配置中只能放公开连接设置，不能放数据库密码、API 私钥或 Cookie。`src/cloud-config.js` 默认关闭云端；ECS 发布打包时才替换为 `server/cloud-config.ecs.js`，使用网站同源 `/api`。

需要完整账户 / 后台功能时，安装 PostgreSQL 17，在**本机**创建独立角色与 `atlas_dev` 数据库，角色只拥有该库权限。复制并编辑 `.env.server.local`，将 `server/schema.sql` 应用到这个开发数据库，然后：

```bash
npm run dev:backend
```

在 `.env.local` 设置 `NICOKARA_API_UPSTREAM=http://127.0.0.1:8788`，重启 `npm start`。后端启动会创建兼容附加表。不要把生产备份导入 Git 或测试环境；本地使用仓库曲库和合成账户。该开发入口仅接受 loopback 地址的 `atlas_dev` 数据库。

生产配置留在 ECS 的 `/etc/nicokara-atlas/app.env`，由 systemd 加载，开发启动和 CI 不读取它。只有明确需要线上调试时，才同时设置远程 `NICOKARA_API_UPSTREAM` 与 `NICOKARA_ALLOW_REMOTE_API=true`；此模式的操作会作用于真实线上数据，不用于自动化测试。

## Vue 曲库预览

默认 `npm start` 仍启动现役前端。新曲库使用独立入口，可在同一台电脑上对照。

- `npm run dev:vue` 启动 Vite 热更新。默认使用仓库的内置曲库，不连远程。
- `npm run build:vue` 生成 `outputs/vue-preview/dist`。随后运行 `npm run start:vue`，打开 `http://127.0.0.1:8791` 可检查构建产物。显式配置本地 API 时沿用上文的 `NICOKARA_API_UPSTREAM`，账户、收藏与 KTV 仅在配置上游后可用。验收时请指向独立本地后端。
- `node scripts/build/package-ecs.mjs outputs/vue-preview/ecs-check --vue-preview` 在本地生成 ECS 形态的检查包。检查包不发布。预览和检查包都从同源 `/src/runtime-config.json` 读取配置。

## 检查

```bash
npm run typecheck
npm test
npm run lint
npm run build
npm run test:local
npm run check:repository
```

`check:repository` 默认分别检查工作区和 Git 暂存区的实际内容；可用 `-- --staged` 或 `-- --worktree` 单独检查。提交后、推送前运行 `npm run check:push`，检查 `origin/main..HEAD` 中每个提交的文件快照，包含后来被删除或修正的内容及合并提交。先同步 `origin/main`；需要不同基准时运行 `npm run check:repository -- --range <base>..<head>`。缺失引用或浅克隆会检查失败，不会跳过。CI 使用事件的提交范围；新分支和手动运行扫描完整可达历史。输出只报告位置和敏感信息类型，不打印值；规则覆盖之外的数据仍需人工审阅。

`npm test` 使用 Node 测试运行器，递归发现 [scripts](<scripts/README.md>)、[server](<server/README.md>)、[worker](<worker/README.md>)、[tests](<tests/README.md>) 下的自动化 `*.check.mjs`，不会扫描 `outputs/` 中的旧副本。浏览器、数据库、启动集成检查和依赖历史输出的工具明确排除；可用 `npm run test:list` 查看实际清单。默认测试使用固定快照 / 模拟接口，不需要数据库和生产凭据。`typecheck` 检查构建配置、共享类型，以及已接入检查的任务轮询和歌手标签模块；其余经典浏览器脚本由 ESLint 和回归测试检查。

`pretest` / `prelint` / 构建均从源文件生成浏览器入口、规则和内置曲库。请修改 [src/app](<src/app/README.md>) 下的源码（`src/app/**/*.js`）、[shared/rules](<shared/README.md>) 下的三份原始规则（`shared/rules/*-rules.mjs`）及 [src/imported-data.json](<src/imported-data.json>)，不要直接手改生成的 [standalone.js](<src/standalone.js>)、浏览器规则和 [imported-data.js](<src/imported-data.js>)；已跟踪的生成文件要随源码一起提交。内置 JSON 是默认本地曲库的唯一来源，构建或发布不会用它覆盖 ECS 数据库。

GitHub Actions 的完整检查在 Windows 和 Linux 上运行锁文件安装、仓库检查、离线测试、Lint、构建及本地启动检查；类型检查包含在构建中，不再单独重复执行。模拟点歌、主题和视口浏览器检查只在 Linux 运行。Actions 只有读取仓库权限，无生产 Secrets，无部署步骤；推送或合并不会自动部署。ECS 发布仍使用 `scripts/deploy-ecs.ps1`，保留构建、健康检查、失败自动回滚，以及发布后的线上资产验证。

个人 fork 的 `main` / `codex/**` 推送、主仓 `main` 推送和目标为 `main` 的 PR 执行检查。主仓 `codex/**` 推送只产生跳过的工作流，不执行完整检查，由随后创建的主仓内部 PR 检查合并结果，避免重复运行。个人 fork 首次使用时，必须在 Actions 页面确认 **I understand my workflows, go ahead and enable them**；仅看到 API 的 `enabled: true` 或工作流 `active`，不能证明已经完成这一步。2026-10-20 已为 `NSH1RO/nicokara-atlas` 完成启用。

仅修改 `README.md` 或 `docs/` 下 Markdown 文件时走快速检查：仍执行仓库安全检查和差异空白检查，跳过安装依赖及两平台完整检查。其他 Markdown（包括 `AGENTS.md`、运行说明和技能）、工作流、配置及混合改动均执行完整检查。PR 比较整个任务分支与目标分支的共同祖先，重命名同时检查旧路径；新建分支、无法读取比较历史和手动补跑一律执行完整检查。

组织主仓的私有 fork PR 仍被组织策略禁止运行 Actions（2026-10-20 核验）。当前账户具有仓库管理员权限，但不是组织所有者。需要自动 PR 检查时，由有写权限的维护者在获准提交主仓后，将已检查的分支推送到主仓 `codex/**`，再建立**主仓内分支 → main** 的 PR。不要使用 `pull_request_target` 执行未审查的 PR 代码来绕过限制。若要直接从 fork 提 PR，需组织所有者先允许 `Run workflows from fork pull requests`，再由仓库启用；保持写令牌、Secrets / 变量传递关闭，无写权限贡献者的运行需审批。

工作流也支持 **Actions → Checks → Run workflow** 手动补跑；可填写完整 commit SHA / ref，留空则检查所选分支。PR 默认检查 GitHub 的合并结果，手动补跑则检查指定版本。代码 PR 合并前确认 `scope`、Linux 和 Windows 检查均为 `success`，且对应当前 PR 最新版本；纯文档 PR 要求 `scope` 成功，两平台检查按条件跳过。无运行记录、仍在运行或取消均不算通过；主仓分支 push 的跳过记录不能作为合并依据。

可选浏览器检查：

```bash
npx playwright install chromium
npm run test:browser
npm run test:appearance
```

标准 Playwright 已锁定为开发依赖，默认使用 Chromium。外观检查覆盖两套主题、320/390/820/1440 像素视口和曲库、展开资源、备份、任务页；可给 `node tests/browser/appearance.browser.mjs <旧构建目录>` 传入基准，逐项对比最终样式和布局。其他 [scripts/verify](<scripts/verify/>) 下的 `verify-*.mjs` 包含历史布局检查、真实线上只读检查及依赖旧输出的工具，不属于默认 CI；运行前阅读各脚本的目标地址和模拟范围。一次性历史修复归档在 [scripts/legacy/](scripts/legacy/README.md)。[历史检查说明](docs/history/README-before-github.md)中的 Supabase 浏览器恢复检查也不适用于当前 ECS 模式。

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
npm ci
```

结束工作、换电脑之前，先完成检查，再：

```bash
git status --short
git diff
git add <本次需要提交的文件>
git diff --cached --stat
npm run check:repository
git commit -m "说明本次修改"
npm run check:push
git push -u origin codex/my-task
```

统一流程为：同步稳定 `main` → 创建 `codex/` 任务分支 → 检查、提交并推送个人 fork → 获准后创建主仓内部 PR → 合并后同步个人 fork `main`。不再从个人 `main` 开发或提任务 PR。

默认仍只向个人 fork 推送。用户授权提交主仓时，有主仓写权限的维护者额外执行 `git push upstream codex/my-task`，再从 **`KARAOKE-MASTER-ZJU/nicokara-atlas:codex/my-task`** 向同仓库 **`main`** 建立 PR，核对差异及上述 CI 结果后合并。直接从 **`NSH1RO/nicokara-atlas:codex/my-task`** 向主仓提 PR 仍受上述组织策略限制。`codex/my-task` 是示例名称，每个任务换一个分支名。合并后，两台电脑分别重新执行上面的 `main` 同步步骤；个人 fork 不会仅因组织主仓合并了 PR 就自动同步。快进同步失败时先排查两边独有提交；在任务分支解决差异，不强推或反复创建同步 PR。

另一台电脑接续尚未合并的任务时，先保存当前工作，再运行：

```bash
git fetch origin
git switch --track origin/codex/my-task
npm ci
```

如果该电脑已存在同名本地分支，改用 `git switch codex/my-task`、`git pull --ff-only origin codex/my-task`。不要重新创建同一任务分支，避免两台电脑同时推送同一分支。新建分支前及换电脑前都要确认需要同步的修改已提交并推送。

出现冲突时，先保存当前工作，`git fetch upstream`，在任务分支执行 `git merge upstream/main`；逐文件处理冲突标记，保留两边需要的改动，运行相关检查后 `git add`、提交合并并推送。需要暂缓解决时用 `git merge --abort` 返回合并前状态。不要使用 `git reset --hard` 或强推来解决不明差异。

按组织约定，个人 fork 的开发 release tag 使用 `vA.B.C-dev(.name)(.description)`，开发 tag 不推送至组织主仓。组织主仓正式 / 预发布 tag 使用 `vA.B.C`、`vA.B.C-alpha` 等 SemVer 形式。本次首次导入不建立 release 或 tag。

Git **只同步已提交且推送的文件**。未提交修改、stash、浏览器 LocalStorage / IndexedDB / 登录状态、收藏草稿、运行数据库、备份、缓存、日志、Cookie 和凭据都不会随 Git 同步。线上数据库也不会因 `git pull` 被下载。本机浏览器数据需要应用内导出 / 导入；凭据通过安全渠道单独配置，不能贴进提交、Issue 或 PR。

## 部署

部署遵守 [AGENTS.md](AGENTS.md)：应用行为变更且检查通过后直接使用现有 ECS 脚本；仅文档、Git 或 CI 整理无需部署。不重置账户或数据库，不执行破坏性迁移。

在 Windows PowerShell 安装并独立认证阿里云 Workbench CLI，凭据保留在该电脑的 `~/.workbench/config.json`。CLI 从 PATH / `NICOKARA_WORKBENCH_CLI` 查找，兼容旧 `.tools/workbench/` 路径。需要覆盖配置时先 `. ./config/deploy.local.ps1`。然后：

```bash
npm run deploy:check
npm run deploy
```

也可直接执行 `powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/deploy-ecs.ps1`。脚本构建并打包，上传新 release，原子切换 `current`，执行健康检查，失败自动回滚旧代码；正常发布不覆盖生产配置和数据库。不要使用账户重置参数。发布后检查 <https://nicokara-atlas.com/api/health> 及本次变更的实际线上资产。更详细的服务、备份恢复和数据库说明见 [ECS 运维说明](server/README.md)。

`config/runtime-files.json` 明确列出发布所需的服务端、采集和共享源码，测试、历史报告与一次性修复不会打入生产包。添加运行时模块或文件依赖时同步更新清单，`npm test` 会校验静态依赖。运行依赖保留 npm 实际安装的嵌套版本与解析路径。打包目录必须是新目录；替换云端配置后会重新计算直出资产的缓存版本。

## 项目结构与业务说明

| 目录 | 内容 |
| --- | --- |
| [src/app](<src/app/README.md>) | `core`、`library`、`imports`、`sync`、`tasks`、`ktv` 六组浏览器源码；仍按清单拼接，共享经典脚本作用域 |
| [src/styles](<src/styles/>)、[src](<src/>) | 三份样式入口；其余前端适配器、类型、内置曲库与生成入口 |
| [server](<server/README.md>) | `http`、`db`、`accounts`、`library`、`resources`、`metadata`、`originals`、`ktv`、`schedules`、`tasks`、`vocal`、`tests`；顶层 31 个入口、运维及配套文件原位保留 |
| [worker](<worker/README.md>)、[shared](<shared/README.md>) | 搜索与上游接口、旧 Cloudflare 兼容入口；共享的三份规则源文件 |
| [scripts](<scripts/README.md>) | `build`、`dev`、`verify`、`diagnostics`、`maintenance`、`metadata` 分类；npm 与部署入口保留 |
| [tests](<tests/README.md>) | `unit`、`browser`、`integration`、`helpers`；[fixtures](<tests/fixtures/README.md>) 为无真实账户和会话的固定数据 |
| [config](<config/>) | 浏览器拼接顺序、运行时发布清单与本机配置示例 |
| [public](<public/>)、[assets](<assets/>) | 必要静态素材与不直接发布的原图；[图标脚本](<scripts/build-icons.ps1>) 生成图标到 [public/icons](<public/icons/>) |
| [supabase](<supabase/>)、[docs/history](<docs/history/>) | 历史迁移 SQL 与方案记录 |
| `.tools/`、`.cache/`、`outputs/`、`archives/` | 本机工具、缓存、输出与旧归档，均不上传 |

**路径与发现约定：** 文中的 `**` 表示递归子目录，不能再假设浏览器源码、服务端模块或检查脚本都在目录顶层。前端拼接只认 [config/browser-app.json](<config/browser-app.json>) 的显式顺序，不按目录名排序；测试发现按上述源码目录递归并排除人工检查；ECS 打包只认 [config/runtime-files.json](<config/runtime-files.json>) 的逐文件清单，不会按通配符自动收录新模块。新增或移动文件时同步检查动态读取、子进程路径及这些清单，步骤见[架构导航](<docs/architecture.md#新增模块步骤>)。

数据采用 `Track → SongVersion → Video` 三层模型；标签按所属层级匹配，多个视频标签必须由同一可用视频同时满足。同步冲突、备份恢复、曲库采集和点歌细节分别见 [浏览器源码说明](src/app/README.md)、[元数据采集](scripts/metadata/README.md)、[点歌](server/KTV.md)、[人声检测](server/VOCAL.md)。旧 `archives/original-project-20261006.zip` 仅在原电脑保留，新电脑日常启动不依赖它。
