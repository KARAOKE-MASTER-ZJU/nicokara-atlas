import { readFile } from "node:fs/promises";

const schemaFile = new URL(
  "../../apps/server/resources/schema.sql",
  import.meta.url,
);

/** 读取整份 schema.sql，与服务启动时执行的内容相同 */
export function readSchema() {
  return readFile(schemaFile, "utf8");
}

/**
 * 从 schema.sql 取出指定表的建表、改表与索引语句，并改成临时表，
 * 供只建部分表的数据库测试使用，保证测试与线上用同一份表定义
 * @param {...string} tables 表名
 * @returns {Promise<string>} 可直接执行的 SQL
 */
export async function temporarySchema(...tables) {
  const statements = (await readSchema())
    .replace(/--.*$/gm, "")
    .split(";")
    .map((statement) => statement.trim())
    .filter(Boolean);
  const target = (statement) =>
    statement.match(
      /^(?:create table if not exists|alter table|create (?:unique )?index if not exists \S+ on)\s+(\w+)/i,
    )?.[1];
  const picked = tables.flatMap((table) => {
    const found = statements.filter((statement) => target(statement) === table);
    if (!found.length) throw new Error("schema.sql 中没有表 " + table);
    return found;
  });
  return (
    picked
      .map((statement) =>
        statement.replace(/^create table if not exists/i, "create temp table"),
      )
      .join(";\n") + ";"
  );
}
