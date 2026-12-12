import test from "node:test";
import assert from "node:assert/strict";
import { createBilibiliClient } from "@atlas/bilibili";
import { withVisitor } from "../../../tests/helpers/bilibili-visitor.mjs";

test("卡片读取保留原签名与等级，UID 不存在与上游读取失败可以区分", async () => {
  const mid = "123";
  const read = (body, status = 200) =>
    createBilibiliClient({
      policy: { run: (operation) => operation() },
      fetcher: withVisitor(async (url, init) => {
        const endpoint = new URL(url);
        if (
          endpoint.pathname !== "/x/web-interface/card" ||
          endpoint.searchParams.get("mid") !== mid ||
          !new Headers(init.headers).get("user-agent")
        )
          return new Response(null, { status: 400 });
        return Response.json(body, { status });
      }),
    }).readUserCard(mid);
  const card = {
    mid,
    name: "昵称",
    sign: "保留原签名 nk-12ab34",
    level_info: { current_level: 4 },
  };
  assert.deepEqual(await read({ code: 0, data: { card } }), {
    mid,
    name: card.name,
    sign: card.sign,
    level: 4,
  });
  assert.equal(await read({ code: -404 }), null);
  await assert.rejects(read({}, 503));
  await assert.rejects(read({ code: -352 }));
  await assert.rejects(
    read({ code: 0, data: { card: { ...card, mid: "456" } } }),
  );
});
