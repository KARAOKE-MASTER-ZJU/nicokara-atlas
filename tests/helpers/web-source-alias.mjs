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
});
