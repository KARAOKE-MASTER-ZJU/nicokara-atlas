import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import type { Plugin, PreviewServer, UserConfig, ViteDevServer } from "vite";
import vue from "@vitejs/plugin-vue";

const webRoot = fileURLToPath(new URL("./", import.meta.url));
const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const dist = fileURLToPath(new URL("../../dist", import.meta.url));

async function localServer(serving: "dev" | "build") {
  const { localHost, localPort, localUpstream } =
    await import("../../scripts/dev/local-config.ts");
  const allowAnyHost = localHost !== "127.0.0.1";
  // Load the Node-only proxy outside Vite's config bundle.
  const proxyModule = new URL(
    "../../scripts/dev/local-routes.ts",
    import.meta.url,
  );
  const proxy: typeof import("../../scripts/dev/local-routes.ts") =
    await import(proxyModule.href);
  const { localRoutes, localRouteError, sendLocalResponse } = proxy;

  const register = (server: ViteDevServer | PreviewServer) => {
    const handle = localRoutes({
      upstream: localUpstream,
      serving,
      allowAnyHost,
    });
    server.middlewares.use(async (request, response, next) => {
      const head = request.method === "HEAD";
      try {
        const result = await handle(request);
        if (result) await sendLocalResponse(result, response, head);
        else next();
      } catch (error) {
        await sendLocalResponse(localRouteError(error), response, head);
      }
    });
  };
  const routes: Plugin = {
    name: "atlas-local-api",
    configureServer: register,
    configurePreviewServer: register,
  };
  return { localHost, localPort, allowAnyHost, routes };
}

export default defineConfig(async ({ command, isPreview }) => {
  const local =
    command === "serve"
      ? await localServer(isPreview ? "build" : "dev")
      : undefined;
  const port = local?.localPort;
  return {
    root: webRoot,
    envDir: repoRoot,
    base: "/",
    // 构建预览按文件路径响应，缺失的路径返回 404。
    appType: isPreview ? "mpa" : "spa",
    resolve: {
      alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
    },
    plugins: [vue(), local?.routes],
    server: {
      host: local?.localHost,
      allowedHosts: local?.allowAnyHost ? true : undefined,
      port,
      strictPort: true,
      watch: { ignored: ["**/outputs/**"] },
    },
    preview: {
      port,
      headers: { "Cache-Control": "no-store" },
    },
    build: { outDir: dist, emptyOutDir: true },
  } satisfies UserConfig;
});
