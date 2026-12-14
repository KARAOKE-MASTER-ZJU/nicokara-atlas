// pnpm test [目录或文件…]：不带参数跑全部离线测试，带参数只跑这些目录下的 *.check.mjs 和点名的文件。
// 用 run() 直接传文件清单：命令行的 node --test 会把路径里的方括号当通配符。
import { globSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { run } from "node:test";
import { spec } from "node:test/reporters";

function selectFiles(input) {
  const stat = statSync(input, { throwIfNoEntry: false });
  if (stat?.isFile()) return [resolve(input)];
  if (stat?.isDirectory())
    return globSync("**/*.check.mjs", {
      cwd: input,
      withFileTypes: true,
      exclude: (entry) => entry.name === "node_modules",
    })
      .filter((entry) => entry.isFile())
      .map((entry) => resolve(entry.parentPath, entry.name));
  throw new Error(`找不到测试目录或文件：${input}`);
}

try {
  const inputs = process.argv.slice(2);
  const files = inputs.length
    ? inputs.flatMap(selectFiles)
    : globSync("{apps/*/test,packages/*/test,scripts}/**/*.check.mjs");
  if (!files.length) throw new Error("所选目录里没有 *.check.mjs 测试文件");

  const results = run({
    files: [...new Set(files)].sort(),
    concurrency: true,
    timeout: 30000,
    execArgv: ["--import", "./tests/helpers/web-source-alias.mjs"],
  });
  results.on("test:summary", ({ success }) => {
    if (!success) process.exitCode = 1;
  });
  results.compose(spec).pipe(process.stdout);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
