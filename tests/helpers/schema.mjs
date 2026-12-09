import { readFile } from "node:fs/promises";

const schemaFile = new URL(
  "../../apps/server/resources/schema.sql",
  import.meta.url,
);

/** 读取整份 schema.sql，与服务启动时执行的内容相同 */
export function readSchema() {
  return readFile(schemaFile, "utf8");
}
