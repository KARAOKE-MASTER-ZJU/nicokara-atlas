import test from "node:test";
import assert from "node:assert/strict";
import { diff } from "@atlas/shared/rules/library-changes";
import { createTestApp } from "../../../../tests/helpers/server-api.mjs";
import { saveLibraryChanges } from "../../dist/domains/library/service.js";
import { recordActivity } from "../../dist/domains/accounts/repository.js";
function fixture() {
  const store = {
    data: {
      tags: [
        {
          id: "unrecorded",
          name: "未收录",
          scope: "track",
          category: "收录状态",
        },
      ],
      tracks: [
        { id: "t", title: "Before", aliases: [], tagIds: ["unrecorded"] },
      ],
      versions: [],
      videos: [],
    },
    version: "v1",
    audit: [],
  };
  let snapshot,
    failAudit = false;
  const query = async (sql, args = []) => {
    if (sql === "BEGIN") {
      snapshot = structuredClone(store);
      return { rows: [] };
    }
    if (sql === "ROLLBACK") {
      Object.assign(store, snapshot);
      return { rows: [] };
    }
    if (sql === "COMMIT") return { rows: [] };
    if (sql.includes("JOIN profiles"))
      return {
        rows: args[0]
          ? [
              {
                id: "verified-user",
                username: "Alice",
                must_change_password: false,
              },
            ]
          : [],
      };
    if (sql.includes("JOIN admins")) return { rows: [] };
    if (sql.startsWith("SELECT data"))
      return {
        rows: [structuredClone({ data: store.data, version: store.version })],
      };
    if (sql.startsWith("UPDATE library_state")) {
      store.data = structuredClone(args[0]);
      store.version = args[1];
      return {
        rows: [structuredClone({ data: store.data, version: store.version })],
      };
    }
    if (sql.startsWith("INSERT INTO account_activity")) {
      if (failAudit) throw Error("audit unavailable");
      store.audit.push({
        actorId: args[1],
        actorName: args[2],
        kind: args[3],
        action: args[4],
        details: JSON.parse(args[5]),
      });
      return { rows: [] };
    }
    if (
      sql.startsWith("INSERT INTO library_history") ||
      sql.startsWith("DELETE FROM library_history")
    )
      return { rows: [] };
    throw Error("Unexpected query " + sql);
  };
  return {
    store,
    query,
    connect: async () => ({ query, release() {} }),
    failAudit: () => {
      failAudit = true;
    },
  };
}
const request = (route, method = "POST", data = {}, cookie = true) => ({
  url: "https://atlas.test/api" + route,
  method,
  headers: {
    "Content-Type": "application/json",
    ...(cookie ? { Cookie: "__Host-atlas_session=valid-token" } : {}),
  },
  ...(method === "GET" ? {} : { payload: JSON.stringify(data) }),
});
test("anonymous writes remain blocked even with public-edit enabled; browsing remains public", async () => {
  const pool = fixture(),
    api = createTestApp(pool, { allowPublicEdit: true });
  for (const [route, method] of [
    ["/library", "PATCH"],
    ["/library", "PUT"],
    ["/resource-jobs", "POST"],
    ["/vocal-jobs", "POST"],
    ["/vocal-jobs", "GET"],
    ["/import-reviews", "POST"],
    ["/import-reviews", "GET"],
    ["/favorites", "POST"],
    ["/library?version=v1", "GET"],
  ])
    assert.equal(
      (await api.inject(request(route, method, {}, false))).statusCode,
      401,
      route,
    );
  assert.equal(
    (await api.inject(request("/library", "GET", {}, false))).statusCode,
    200,
  );
  assert.equal(pool.store.audit.length, 0);
});
test("cookie-authenticated edits record the verified account and changes, ignoring supplied actor", async () => {
  const pool = fixture(),
    api = createTestApp(pool);
  const next = structuredClone(pool.store.data);
  next.tracks[0].title = "After";
  const response = await api.inject(
    request("/library", "PATCH", {
      changes: diff(pool.store.data, next),
      actor: { id: "forged", username: "Mallory" },
    }),
  );
  assert.equal(response.statusCode, 200);
  assert.equal(pool.store.data.tracks[0].title, "After");
  assert.equal(pool.store.audit.length, 1);
  assert.equal(pool.store.audit[0].actorId, "verified-user");
  assert.equal(pool.store.audit[0].actorName, "Alice");
  assert.equal(pool.store.audit[0].details.previousVersion, "v1");
  assert(pool.store.audit[0].details.changes);
});
test("failed audit insertion rolls back the edit and its version", async () => {
  const pool = fixture(),
    next = structuredClone(pool.store.data);
  next.tracks[0].title = "After";
  pool.failAudit();
  await assert.rejects(
    saveLibraryChanges(pool, diff(pool.store.data, next), {
      actor: { id: "u", username: "Alice" },
    }),
    /audit unavailable/,
  );
  assert.equal(pool.store.data.tracks[0].title, "Before");
  assert.equal(pool.store.version, "v1");
  assert.equal(pool.store.audit.length, 0);
});
test("activity stores no session tokens and ignores missing historic actors", async () => {
  const pool = fixture();
  await recordActivity(pool, null, "legacy", {});
  assert.equal(pool.store.audit.length, 0);
  await recordActivity(pool, { id: "u", username: "Alice" }, "import.submit", {
    jobId: "j",
  });
  assert.equal(pool.store.audit[0].action, "import.submit");
  assert.equal(pool.store.audit[0].details.jobId, "j");
});

test("library writes commit without waiting for history pruning", async () => {
  const pool = fixture(),
    queries = [];
  const connect = pool.connect;
  pool.connect = async () => {
    const client = await connect();
    return {
      ...client,
      query: async (sql, args) => {
        queries.push(sql);
        if (sql.startsWith("DELETE FROM library_history"))
          throw Error("History cleanup must not block a save");
        return client.query(sql, args);
      },
    };
  };
  const next = structuredClone(pool.store.data);
  next.tracks[0].title = "Saved promptly";
  const saved = await saveLibraryChanges(pool, diff(pool.store.data, next));
  assert.equal(saved.data.tracks[0].title, "Saved promptly");
  assert.ok(queries.includes("COMMIT"));
  assert.ok(
    !queries.some((sql) => sql.startsWith("DELETE FROM library_history")),
  );
});
