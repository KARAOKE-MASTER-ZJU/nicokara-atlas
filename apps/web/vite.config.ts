import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import type { Plugin } from "vite";
import vue from "@vitejs/plugin-vue";

const webRoot = fileURLToPath(new URL("./", import.meta.url));
const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const dist = fileURLToPath(new URL("../../dist", import.meta.url));

async function localDevelopment() {
  const { localPort, localUpstream } =
    await import("../../scripts/dev/local-config.ts");
  // Resolve the Node-only proxy at dev startup, outside Vite's config bundle.
  const proxyModule = new URL(
    "../../scripts/dev/local-routes.ts",
    import.meta.url,
  );
  const proxy: typeof import("../../scripts/dev/local-routes.ts") =
    await import(proxyModule.href);
  const { localRoutes, localRouteError, sendLocalResponse } = proxy;
  const routes: Plugin = {
    name: "atlas-local-api",
    configureServer(server) {
      const handle = localRoutes({ upstream: localUpstream, serving: "dev" });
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
    },
  };
  return { localPort, routes };
}

export default defineConfig(async ({ command, isPreview }) => {
  const development =
    command === "serve" && !isPreview ? await localDevelopment() : undefined;
  return {
    root: webRoot,
    envDir: repoRoot,
    base: "/",
    resolve: {
      alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
    },
    plugins: [vue(), ...(development ? [development.routes] : [])],
    server: {
      host: "127.0.0.1",
      port: development?.localPort ?? 8787,
      strictPort: true,
      watch: { ignored: ["**/outputs/**"] },
    },
    build: { outDir: dist, emptyOutDir: true },
  };
});
