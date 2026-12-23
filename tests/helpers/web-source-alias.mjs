import { registerHooks } from "node:module";

// Node tests import browser TypeScript directly, outside Vite.
const webSource = new URL("../../apps/web/src/", import.meta.url);
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      specifier.startsWith("@/") &&
      context.parentURL?.startsWith(webSource.href)
    ) {
      return nextResolve(new URL(specifier.slice(2), webSource).href, context);
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    // Vite's `?url` imports give the file's address, not its content.
    if (url.endsWith("?url"))
      return {
        format: "module",
        shortCircuit: true,
        source: `export default ${JSON.stringify(url)};`,
      };
    return nextLoad(url, context);
  },
});
