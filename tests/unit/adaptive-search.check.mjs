import test from "node:test";
import assert from "node:assert/strict";
import { AdaptiveSearchPolicy, rejectionTier } from "@atlas/bilibili";
test("rolling rejection rates map to all five agreed intervals", () => {
  for (const [bad, tier] of [
    [0, 0],
    [1, 1],
    [2, 2],
    [3, 2],
    [4, 3],
    [5, 3],
    [6, 4],
  ])
    assert.equal(
      rejectionTier(Array.from({ length: 20 }, (_, i) => i >= bad)),
      tier,
    );
});
test("third rejection cools globally for three minutes; one success never accelerates", async () => {
  let clock = 1000;
  const waits = [];
  const p = new AdaptiveSearchPolicy({
    now: () => clock,
    random: () => 0,
    sleep: async (ms) => {
      waits.push(ms);
      clock += ms;
    },
  });
  const rejection = () => {
    throw Object.assign(new Error("verification"), { searchRejected: true });
  };
  for (let i = 0; i < 3; i++) await assert.rejects(p.run(rejection));
  assert.equal(p.snapshot().cooldownUntil, clock + 180000);
  await p.run(async () => []);
  assert.equal(waits.at(-1), 180000);
  assert.equal(p.snapshot().tier, 4);
  for (let i = 0; i < 29; i++) await p.run(async () => []);
  assert.equal(p.snapshot().tier, 1);
});
test("manual and background requests serialize, restored cooldown survives restart, ordinary errors are neutral", async () => {
  let clock = 1000,
    active = 0,
    maxActive = 0;
  const p = new AdaptiveSearchPolicy({
    now: () => clock,
    random: () => 0,
    state: { tier: 4, cooldownUntil: 181000 },
    sleep: async (ms) => {
      clock += ms;
    },
  });
  await Promise.all(
    [1, 2, 3].map(() =>
      p.run(async () => {
        active++;
        maxActive = Math.max(maxActive, active);
        await Promise.resolve();
        active--;
        return [];
      }),
    ),
  );
  assert.equal(maxActive, 1);
  assert.ok(clock >= 181000);
  const before = p.snapshot().samples;
  await assert.rejects(
    p.run(async () => {
      throw new Error("network");
    }),
  );
  assert.equal(p.snapshot().samples, before);
});
test("cancelling cooldown sends no request", async () => {
  const controller = new AbortController();
  let calls = 0;
  const p = new AdaptiveSearchPolicy({
    state: { cooldownUntil: Date.now() + 180000 },
    sleep: async (ms, signal) => {
      controller.abort();
      signal.throwIfAborted();
    },
  });
  await assert.rejects(
    p.run(async () => {
      calls++;
    }, controller.signal),
    { name: "AbortError" },
  );
  assert.equal(calls, 0);
});

test("fresh successful requests recover one tier at a time despite older persisted failures", async () => {
  const p = new AdaptiveSearchPolicy({
    state: { tier: 4, recent: Array(20).fill(false) },
  });
  for (let tier = 3; tier >= 0; tier--) {
    for (let i = 0; i < 9; i++) await p.record(true);
    assert.equal(p.snapshot().tier, tier + 1);
    await p.record(true);
    assert.equal(p.snapshot().tier, tier);
  }
});

test("in-flight successes during cooldown cannot lower the throttle tier", async () => {
  const p = new AdaptiveSearchPolicy({
    now: () => 1000,
    state: { tier: 4, cooldownUntil: 181000 },
  });
  for (let i = 0; i < 20; i++) await p.record(true);
  assert.equal(p.snapshot().tier, 4);
  assert.equal(p.snapshot().cooldownUntil, 181000);
});

test("a fresh rejection interrupts recovery and raises the tier when rejection rate warrants it", async () => {
  const p = new AdaptiveSearchPolicy({
    state: { tier: 2, recent: Array(20).fill(false) },
  });
  for (let i = 0; i < 9; i++) await p.record(true);
  await p.record(false);
  assert.equal(p.snapshot().tier, 4);
  assert.equal(p.snapshot().successStreak, 0);
  for (let i = 0; i < 9; i++) await p.record(true);
  assert.equal(p.snapshot().tier, 4);
  await p.record(true);
  assert.equal(p.snapshot().tier, 3);
});
