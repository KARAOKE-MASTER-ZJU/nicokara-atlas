# Cloudflare 入口

[index.js](src/index.js) 接入 Cloudflare 缓存、`waitUntil` 和静态资源绑定。B 站的搜索、来源和视频逻辑改在 [@atlas/bilibili](../../packages/bilibili/src/)，Node 与 Worker 共用。`legacy-redirect.js` 保留旧站 308 跳转，ECS 不运行这两个入口。[ECS 运维](../server/README.md)

在仓库根安装 workspace 后运行下面的命令。主配置读取同一个根 `dist/`，Linux 和 Windows 都直接使用仓库里的配置。两条 dry-run 都不会发布。

```sh
pnpm --filter=@atlas/web run build
node apps/worker/node_modules/wrangler/bin/wrangler.js deploy --dry-run --config wrangler.jsonc --outdir outputs/worker-check
node apps/worker/node_modules/wrangler/bin/wrangler.js deploy --dry-run --config wrangler.redirect.jsonc --outdir outputs/worker-redirect-check
```
