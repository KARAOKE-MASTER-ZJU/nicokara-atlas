import test from "node:test";
import assert from "node:assert/strict";
import { AdaptiveSearchPolicy } from "@atlas/bilibili";
test("new search resets persisted failure counts without bypassing active cooldown", async () => {
  let saved;
  const policy = new AdaptiveSearchPolicy({
    now: () => 100,
    state: {
      recent: [false, false],
      tier: 4,
      rejectionStreak: 2,
      successStreak: 1,
      cooldownUntil: 1000,
      lastFinishedAt: 90,
    },
    save: async (s) => (saved = s),
  });
  await policy.resetFailures();
  assert.equal(saved.rejected, 0);
  assert.equal(saved.rejectionStreak, 0);
  assert.equal(saved.samples, 0);
  assert.equal(saved.cooldownUntil, 1000);
  assert.equal(saved.lastFinishedAt, 90);
  let waited = 0;
  policy.sleep = async (ms) => {
    waited = ms;
  };
  await policy.run(async () => {});
  assert.ok(waited >= 900);
});
