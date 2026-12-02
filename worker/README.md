# Cloudflare 入口

- [index.js](index.js) 接入 Cloudflare 的缓存、`waitUntil` 和静态资源绑定。要修改 B 站搜索、来源或视频读取，请改 [@atlas/bilibili](../packages/bilibili/src/)，Node 和边缘共用这一份。
- [legacy-redirect.js](legacy-redirect.js) 保留旧站 308 跳转。ECS 的 PostgreSQL 搜索状态和缓存由 [search-runtime](../server/src/domains/resources/search-runtime.ts) 接入，不依赖这两个入口。

本地检查使用仓库根的 `wrangler.jsonc` 与 `wrangler.redirect.jsonc`。先构建根 `dist/`。从仓库根运行 `pnpm --filter=@atlas/worker exec` 时，注意配置和输出路径相对于 Worker 包。也可直接从根运行以下命令，做不发布的打包检查。

```sh
node worker/node_modules/wrangler/bin/wrangler.js deploy --dry-run --config wrangler.jsonc --outdir outputs/worker-check
node worker/node_modules/wrangler/bin/wrangler.js deploy --dry-run --config wrangler.redirect.jsonc --outdir outputs/worker-redirect-check
```

主配置中的静态资产路径保留现有 Windows 形式。Linux 本地验收使用隔离的临时配置指定 `dist/`，不用改仓库配置。线上发布目标见 [ECS 运维说明](../server/README.md)。
