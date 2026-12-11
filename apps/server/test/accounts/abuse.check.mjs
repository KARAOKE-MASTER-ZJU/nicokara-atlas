// 防捣乱的行为检查：按账号限流、状态页的修改统计、停用账号。数据库用 PGlite，只看接口结果。
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Server } from "node:net";
import { main } from "../../dist/main.js";
import {
  hashPassword,
  tokenHash,
} from "../../dist/modules/accounts/credentials.js";
import { editQuota, forgetQuota } from "../../dist/modules/catalog/quota.js";
import { forgetSiteStatus } from "../../dist/modules/status/service.js";
import { createTestApp } from "../../../../tests/helpers/server-api.mjs";
import {
  bindTestAccount,
  openTestDatabase,
} from "../../../../tests/helpers/database.mjs";

async function setup({ readers = {}, boundMember = true } = {}) {
  forgetQuota();
  const db = await openTestDatabase();
  const ids = {};
  for (const [name, role] of [
    ["admin", "admin"],
    ["member", "user"],
    ["curator", "trusted"],
  ]) {
    ids[name] = randomUUID();
    await db.query(
      "INSERT INTO profiles(id,username,password_hash,role) VALUES($1,$2,$3,$4)",
      [ids[name], name, await hashPassword("password-" + name), role],
    );
    await db.query(
      "INSERT INTO user_sessions VALUES($1,$2,now()+interval '1 hour')",
      [tokenHash(name + "-token"), ids[name]],
    );
  }
  if (boundMember) await bindTestAccount(db, "member");
  const api = createTestApp(db, { readers });
  const call = async (method, url, body, who = "admin") => {
    const response = await api.inject({
      method,
      url: "https://test.local/api" + url,
      headers: {
        ...(who ? { Cookie: "__Host-atlas_session=" + who + "-token" } : {}),
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      ...(body ? { payload: JSON.stringify(body) } : {}),
    });
    return { status: response.statusCode, body: response.json() };
  };
  const songs = (n, prefix) => ({
    changes: Array.from({ length: n }, (_, i) => ({
      type: "song.create",
      data: { title: prefix + i },
    })),
  });
  const status = async (who) => {
    forgetSiteStatus();
    return (await call("GET", "/status", undefined, who)).body;
  };
  return { db, ids, call, songs, status };
}

// 设计要求：普通账号每小时改动条数有上限（这里调成 5 条测），超出整批不生效；管理员不限
test("普通账号每小时改动条数有上限，超出的一批整批不生效；管理员不受限", async () => {
  const { db, call, songs } = await setup();
  const limit = editQuota.perHour;
  editQuota.perHour = 5;
  try {
    assert.equal(
      (await call("POST", "/changes", songs(3, "a"), "member")).status,
      200,
    );
    const over = await call("POST", "/changes", songs(3, "b"), "member");
    assert.equal(over.status, 429);
    assert.equal(over.body.code, "EDIT_QUOTA");
    assert.equal(
      (await call("POST", "/changes", songs(2, "c"), "member")).status,
      200,
      "没超出的还能改",
    );
    assert.equal(
      (await call("POST", "/changes", songs(8, "d"))).status,
      200,
      "管理员不限",
    );
    const titles = (await call("GET", "/library")).body.songs.map(
      (s) => s.title,
    );
    assert.equal(titles.filter((t) => t.startsWith("b")).length, 0);
    assert.equal(titles.length, 3 + 2 + 8);
  } finally {
    editQuota.perHour = limit;
    await db.end();
  }
});

// 设计要求：收录不占改动额度（它受 B 站限速和每次 5 个视频约束），额度留给之后的挂歌和编辑
test("收录资源不占每小时改动额度，给收录的资源挂歌才计数", async () => {
  const { db, call, songs } = await setup({
    readers: {
      async video(bvid) {
        return {
          bvid,
          title: "示例合集",
          parts: [1, 2, 3, 4].map((page) => ({
            page,
            cid: 1000 + page,
            part: "第 " + page + " 首",
            duration: 180,
          })),
        };
      },
    },
  });
  const limit = editQuota.perHour;
  editQuota.perHour = 4;
  try {
    assert.equal(
      (
        await call("POST", "/changes", {
          changes: [
            { type: "song.create", id: "s_quota", data: { title: "示例之歌" } },
          ],
        })
      ).status,
      200,
    );
    const submitted = await call(
      "POST",
      "/submissions",
      { links: ["BV1aa411c7mA"] },
      "member",
    );
    assert.equal(submitted.status, 200, JSON.stringify(submitted.body));
    const added = submitted.body.results;
    assert.deepEqual(
      added.map((item) => item.status),
      ["created", "created", "created", "created"],
    );
    const linked = await call(
      "POST",
      "/changes",
      {
        changes: added.map((item) => ({
          type: "video.update",
          id: item.id,
          expected: item.updatedAt,
          data: { songId: "s_quota" },
        })),
      },
      "member",
    );
    assert.equal(linked.status, 200, "收录没有用掉额度，四个都能挂上");
    const over = await call("POST", "/changes", songs(1, "x"), "member");
    assert.equal(over.status, 429, "挂歌用掉了额度");
    assert.equal(over.body.code, "EDIT_QUOTA");
  } finally {
    editQuota.perHour = limit;
    await db.end();
  }
});

test("状态页给管理员列出近 24 小时普通账号改了多少、有没有被限流；其他人看不到", async () => {
  const { db, call, songs, status } = await setup();
  const limit = editQuota.perHour;
  editQuota.perHour = 4;
  try {
    await call("POST", "/changes", songs(3, "a"), "member");
    await call("POST", "/changes", songs(3, "b"), "member");
    await call("POST", "/changes", songs(2, "c"));
    const [editor, ...others] = (await status("admin")).editors;
    assert.equal(others.length, 0, "管理员自己的修改不列");
    assert.equal(editor.username, "member");
    assert.equal(editor.changes, 3);
    assert.ok(editor.throttledAt, "标出被限流过");
    assert.equal(editor.disabled, false);
    assert.deepEqual((await status("member")).editors, []);
    assert.deepEqual((await status(null)).editors, []);
  } finally {
    editQuota.perHour = limit;
    await db.end();
  }
});

test("管理员按完整 UID 查到当前及曾经的持有人，历史排除当前 UID 并按最近解绑时间去重", async (t) => {
  const { db, ids, call } = await setup({ boundMember: false });
  t.after(() => db.end());
  const uid = "9007199254740993";
  await db.query(
    `INSERT INTO bilibili_bindings(profile_id,mid,name,bound_at,unbound_at) VALUES
     ($1,$3,'曾用昵称','2024-01-01','2024-01-02'),
     ($1,123,'另一昵称','2024-02-01','2024-02-02'),
     ($1,$3,'最近昵称','2024-03-01','2024-03-02'),
     ($1,456,'旧昵称','2024-04-01','2024-04-02'),
     ($1,456,'当前昵称','2024-05-01',null),
     ($2,$3,'持有人昵称','2024-06-01',null)`,
    [ids.member, ids.curator, uid],
  );
  const path = "/admin/users?q=" + uid;
  const { status, body } = await call("GET", path);
  assert.equal(status, 200);
  assert.equal(body.total, 2);
  const byName = Object.fromEntries(
    body.users.map((user) => [user.username, user]),
  );
  assert.equal(byName.member.bilibiliMid, "456");
  assert.equal(byName.member.bilibiliName, "当前昵称");
  assert.deepEqual(byName.member.bilibiliHistoryMids, [uid, "123"]);
  assert.equal(byName.curator.bilibiliMid, uid);
  assert.deepEqual(byName.curator.bilibiliHistoryMids, []);
  assert.equal((await call("GET", path.slice(0, -1))).body.total, 0);
  assert.equal((await call("GET", path, undefined, "member")).status, 403);
});

test("管理员可以停用普通账号：停用后已有会话失效、不能登录；恢复后可以登录。管理员账号不能停用", async () => {
  const { db, ids, call, songs } = await setup();
  try {
    assert.equal(
      (
        await call(
          "PATCH",
          "/admin/users/" + ids.admin,
          { disabled: true },
          "member",
        )
      ).status,
      403,
      "普通账号不能停用别人",
    );
    assert.equal(
      (await call("PATCH", "/admin/users/" + ids.admin, { disabled: true }))
        .status,
      404,
      "管理员账号不能停用",
    );
    const off = await call("PATCH", "/admin/users/" + ids.member, {
      disabled: true,
    });
    assert.equal(off.status, 200);
    assert.equal(
      (await call("POST", "/changes", songs(1, "x"), "member")).status,
      401,
      "会话失效",
    );
    const login = (password) =>
      call("POST", "/users/login", { username: "member", password }, null);
    assert.equal((await login("password-member")).status, 403);
    await call("PATCH", "/admin/users/" + ids.member, { disabled: false });
    assert.equal((await login("password-member")).status, 200);
  } finally {
    await db.end();
  }
});

// 设计要求（docs/redesign.md §7）：普通账号只能往曲库里补东西；改曲名演唱者、排除、删除、处理报错、
// 整理分类要受信任账号；撤回只给管理员。管理员可以把账号设为受信任
test("普通账号只能补充曲库，整理要受信任账号，撤回只给管理员；管理员可以设受信任", async () => {
  const { db, ids, call } = await setup();
  const change = (who, ...changes) =>
    call("POST", "/changes", { changes }, who);
  const denied = async (response, message) => {
    assert.equal(response.status, 403, message);
    assert.equal(response.body.code, "CURATE_FORBIDDEN", message);
  };
  try {
    const category = (
      await change("admin", { type: "category.create", data: { name: "企划" } })
    ).body.records[0].id;
    // 资源只能经收录接口（或管理员）新建；这里由管理员放一条机器收录的
    await change("admin", {
      type: "video.create",
      id: "v_member",
      data: {
        bvid: "BV1aa411c7mA",
        cid: 1001,
        title: "曲 卡拉OK",
        status: "unreviewed",
      },
    });
    const created = await change("member", {
      type: "song.create",
      id: "s_member",
      data: { title: "曲", artists: ["人"], categoryIds: [category] },
    });
    assert.equal(created.status, 200, "新建歌曲");
    await denied(
      await change("member", {
        type: "song.create",
        data: { title: "翻唱", groupId: "g_1" },
      }),
      "新建时设分组",
    );
    const song = async () =>
      (await call("GET", "/library")).body.songs.find(
        (s) => s.id === "s_member",
      );
    assert.equal(
      (
        await change("member", {
          type: "song.update",
          id: "s_member",
          data: {
            title: "曲",
            artists: [" 人 "],
            aliases: ["别名"],
            keywords: ["词"],
            note: "备注",
          },
        })
      ).status,
      200,
      "曲名和演唱者相同，允许改别名、关键词和备注",
    );
    assert.equal(
      (
        await change("member", {
          type: "video.update",
          id: "v_member",
          data: { songId: "s_member", vocal: "off", status: "reviewed" },
        })
      ).status,
      200,
      "挂歌、标人声、把未审核标为通过可以",
    );
    await denied(
      await change("member", {
        type: "song.update",
        id: "s_member",
        data: { title: "改名" },
      }),
      "改曲名",
    );
    await denied(
      await change("member", {
        type: "song.update",
        id: "s_member",
        data: { artists: ["别人"] },
      }),
      "改演唱者",
    );
    await denied(
      await change("member", {
        type: "video.update",
        id: "v_member",
        data: { status: "rejected" },
      }),
      "排除资源",
    );
    await denied(
      await change("member", { type: "video.delete", id: "v_member" }),
      "删除资源",
    );
    await denied(
      await change("member", {
        type: "category.create",
        data: { name: "新分类" },
      }),
      "新建分类",
    );
    await denied(
      await change("member", {
        type: "category.update",
        id: category,
        data: { name: "改" },
      }),
      "分类改名",
    );
    await denied(
      await change("member", {
        type: "category.reorder",
        parentId: null,
        ids: [category],
      }),
      "分类排序",
    );
    await denied(
      await change("member", { type: "category.delete", id: category }),
      "删除分类",
    );
    await denied(
      await call(
        "POST",
        "/reports/resolve",
        { videoIds: ["v_member"], resolution: "ignored" },
        "member",
      ),
      "处理报错",
    );
    assert.equal((await song()).title, "曲", "被拒的那批一条都没改");

    assert.equal(
      (
        await change("curator", {
          type: "song.update",
          id: "s_member",
          data: { title: "改名" },
        })
      ).status,
      200,
      "受信任账号可以改曲名",
    );
    assert.equal(
      (
        await change("curator", {
          type: "category.create",
          data: { name: "新分类" },
        })
      ).status,
      200,
      "受信任账号可以新建分类",
    );
    assert.equal(
      (
        await change("curator", {
          type: "video.update",
          id: "v_member",
          data: { status: "rejected" },
        })
      ).status,
      200,
      "受信任账号可以排除",
    );
    assert.equal(
      (
        await call(
          "POST",
          "/reports/resolve",
          { videoIds: ["v_member"], resolution: "ignored" },
          "curator",
        )
      ).status,
      200,
    );
    for (const who of ["member", "curator"]) {
      assert.equal(
        (await call("GET", "/admin/audit", undefined, who)).status,
        403,
      );
      assert.equal(
        (
          await call(
            "POST",
            "/admin/revert",
            { auditIds: ["1"], apply: true },
            who,
          )
        ).status,
        403,
      );
    }

    assert.equal(
      (
        await call(
          "PATCH",
          "/admin/users/" + ids.member,
          { role: "trusted" },
          "curator",
        )
      ).status,
      403,
      "受信任账号不能给别人升级",
    );
    assert.equal(
      (await call("PATCH", "/admin/users/" + ids.member, { role: "unknown" }))
        .status,
      400,
    );
    const up = await call("PATCH", "/admin/users/" + ids.member, {
      role: "trusted",
    });
    assert.equal(up.status, 200);
    assert.equal(up.body.role, "trusted");
    assert.equal(
      (
        await change("member", {
          type: "category.update",
          id: category,
          data: { name: "改" },
        })
      ).status,
      200,
      "设为受信任后马上生效",
    );
    await call("PATCH", "/admin/users/" + ids.member, { role: "user" });
    await denied(
      await change("member", {
        type: "category.update",
        id: category,
        data: { name: "再改" },
      }),
      "取消受信任后马上收回",
    );
  } finally {
    await db.end();
  }
});

test("管理员可通过用户管理页授予管理员身份，已有管理员的角色只能用命令修改", async (t) => {
  const { db, ids, call } = await setup();
  t.after(() => db.end());
  const member = "/admin/users/" + ids.member;
  for (const actor of ["member", "curator"]) {
    assert.equal(
      (await call("PATCH", member, { role: "admin" }, actor)).status,
      403,
    );
  }
  assert.equal(
    (await call("GET", "/admin/users", undefined, "member")).status,
    403,
  );
  const promoted = await call("PATCH", member, { role: "admin" });
  assert.equal(promoted.status, 200);
  assert.equal(promoted.body.role, "admin");
  assert.equal(
    (await call("GET", "/admin/users", undefined, "member")).status,
    200,
  );

  for (const role of ["user", "trusted", "admin"]) {
    assert.equal((await call("PATCH", member, { role })).status, 404);
    assert.equal(
      (await call("GET", "/users/session", undefined, "member")).body.role,
      "admin",
    );
  }

  const curator = "/admin/users/" + ids.curator;
  assert.equal((await call("PATCH", curator, { disabled: true })).status, 200);
  const restored = await call("PATCH", curator, {
    disabled: false,
    role: "admin",
  });
  assert.equal(restored.status, 200);
  const page = await call("GET", "/admin/users", undefined, "member");
  const user = page.body.users.find((row) => row.id === ids.curator);
  assert.equal(user.role, "admin");
  assert.equal(user.disabled, false);
});

test("角色命令即时改变原会话的权限，参数错误不改账号，全程不监听端口", async (t) => {
  const { db, call } = await setup();
  t.after(() => db.end());
  // 每次命令单独关闭连接池，测试站点继续使用同一个内存库。
  const run = (...args) =>
    main(args, () => ({ query: db.query, end: async () => {} }));
  const listen = t.mock.method(Server.prototype, "listen", () => {
    assert.fail("角色命令不应监听端口");
  });
  const output = t.mock.method(console, "log", () => {});
  const errors = t.mock.method(console, "error", () => {});
  const manage = () => call("GET", "/admin/users", undefined, "member");
  const roles = async () =>
    (await db.query("SELECT username,role FROM profiles ORDER BY username"))
      .rows;

  assert.equal((await manage()).status, 403);
  assert.equal(await run("role", " MeMbEr ", "admin"), 0);
  assert.match(output.mock.calls.at(-1).arguments[0], /member.*admin/);
  assert.equal((await manage()).status, 200);

  const before = await roles();
  for (const [args, hint] of [
    [["role", "未知账号", "user"], /未找到账号/],
    [["role", "member", "owner"], /admin.*trusted.*user/],
    [["role", "member"], /用户名.*admin/],
    [["role", "member", "user", "多余参数"], /用户名.*admin/],
  ]) {
    assert.notEqual(await run(...args), 0);
    assert.match(errors.mock.calls.at(-1).arguments[0], hint);
    assert.deepEqual(await roles(), before);
  }

  assert.equal(await run("role", "member", "user"), 0);
  assert.equal((await manage()).status, 403);
  assert.equal(await run("role", "member", "trusted"), 0);
  assert.equal(
    (await call("GET", "/users/session", undefined, "member")).body.role,
    "trusted",
  );
  assert.equal(listen.mock.callCount(), 0);
});

test("受信任账号的每小时改动上限比普通账号高", async () => {
  const { db, call, songs } = await setup();
  const { perHour, trustedPerHour } = editQuota;
  Object.assign(editQuota, { perHour: 2, trustedPerHour: 4 });
  try {
    assert.equal(
      (await call("POST", "/changes", songs(3, "a"), "member")).status,
      429,
    );
    assert.equal(
      (await call("POST", "/changes", songs(3, "b"), "curator")).status,
      200,
    );
    assert.equal(
      (await call("POST", "/changes", songs(2, "c"), "curator")).status,
      429,
    );
  } finally {
    Object.assign(editQuota, { perHour, trustedPerHour });
    await db.end();
  }
});

// 设计要求：用户管理页（管理员）按用户名找、按分级和停用筛选、排序、分页，列出每个账号的贡献
test("用户管理页列出账号与贡献：可以搜索、筛选、排序；只有管理员能看", async () => {
  const { db, ids, call } = await setup();
  try {
    await call(
      "POST",
      "/changes",
      { changes: [{ type: "song.create", id: "s_a", data: { title: "曲" } }] },
      "member",
    );
    // 资源只能经收录新建（这里没有 B 站）：管理员建好，再记到 member 名下
    await call("POST", "/changes", {
      changes: [
        {
          type: "video.create",
          id: "v_a",
          data: { bvid: "BV1aa411c7mA", cid: 1001, title: "a 卡拉OK" },
        },
        {
          type: "video.create",
          id: "v_b",
          data: { bvid: "BV1bb411c7mB", cid: 1001, title: "b 卡拉OK" },
        },
      ],
    });
    await db.query("UPDATE videos SET created_by=$1", ["user:" + ids.member]);
    await db.query("UPDATE audit_log SET actor=$1 WHERE entity='video'", [
      "user:" + ids.member,
    ]);
    await call("PATCH", "/videos/v_b", { status: "rejected" });
    await call("PATCH", "/admin/users/" + ids.curator, { disabled: true });
    assert.equal(
      (await call("GET", "/admin/users", undefined, "member")).status,
      403,
    );
    const list = async (query = "") =>
      (await call("GET", "/admin/users" + query)).body;
    const all = await list();
    assert.deepEqual(all.counts, {
      all: 3,
      trusted: 1,
      user: 1,
      admin: 1,
      disabled: 1,
    });
    assert.equal(all.total, 3);
    const member = all.users[0];
    assert.equal(member.username, "member", "默认按累计修改最多排");
    assert.deepEqual(
      [
        member.role,
        member.changes,
        member.songs,
        member.videos,
        member.excluded,
        member.throttled,
      ],
      ["user", 3, 1, 2, 1, false],
    );
    assert.equal(typeof member.createdAt, "string");
    assert.deepEqual(
      (await list("?filter=trusted")).users.map((u) => u.username),
      ["curator"],
    );
    assert.deepEqual(
      (await list("?filter=disabled")).users.map((u) => u.username),
      ["curator"],
    );
    assert.deepEqual(
      (await list("?filter=user")).users.map((u) => u.username),
      ["member"],
    );
    assert.deepEqual(
      (await list("?q=CUR")).users.map((u) => u.username),
      ["curator"],
      "不区分大小写",
    );
    assert.deepEqual((await list("?q=%25")).users, [], "% 按字面找");
    assert.equal((await list("?page=2")).users.length, 0);
  } finally {
    await db.end();
  }
});

// 设计要求：资源上程序读来的信息（标题、分 P 标题、时长、UP 主、优先级、可用）由收录与失效检查写，
// 人只有管理员能改；资源不能绕过收录接口直接新建
test("资源的标题、时长、可用等只有管理员能手动改；资源只能经收录新建", async () => {
  const { db, call } = await setup();
  const change = (who, ...changes) =>
    call("POST", "/changes", { changes }, who);
  try {
    for (const who of ["member", "curator"]) {
      const made = await change(who, {
        type: "video.create",
        data: { bvid: "BV1aa411c7mA", cid: 1001, title: "随便写" },
      });
      assert.equal(made.status, 403, who + " 不能直接新建资源");
      assert.equal(made.body.code, "COLLECTED_FIELDS");
    }
    assert.equal(
      (
        await change("admin", {
          type: "video.create",
          id: "v_x",
          data: {
            bvid: "BV1aa411c7mA",
            cid: 1001,
            title: "原标题",
            durationSec: 200,
          },
        })
      ).status,
      200,
    );
    for (const data of [
      { title: "改" },
      { partTitle: "改" },
      { durationSec: 1 },
      { uploaderMid: 1 },
      { priority: 9 },
      { available: false },
    ])
      for (const who of ["member", "curator"]) {
        const response = await change(who, {
          type: "video.update",
          id: "v_x",
          data,
        });
        assert.equal(response.status, 403, who + " " + JSON.stringify(data));
        assert.equal(response.body.code, "COLLECTED_FIELDS");
      }
    assert.equal(
      (
        await change("member", {
          type: "video.update",
          id: "v_x",
          data: { title: "原标题", vocal: "on", note: "备注" },
        })
      ).status,
      200,
      "值没变不算改；人声和备注照常能改",
    );
    assert.equal(
      (
        await change("admin", {
          type: "video.update",
          id: "v_x",
          data: { title: "管理员改的", available: false },
        })
      ).status,
      200,
      "管理员可以改",
    );
  } finally {
    await db.end();
  }
});
