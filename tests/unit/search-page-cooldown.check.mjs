import test from "node:test";
import assert from "node:assert/strict";
import { waitForNextSearchPage } from "@atlas/bilibili";
test("page cooldown is randomized between half a second and one and a half seconds", async () => {
  const delays = [];
  for (const random of [() => 0, () => 0.5, () => 0.999999])
    await waitForNextSearchPage(undefined, {
      random,
      sleep: async (ms) => delays.push(ms),
    });
  assert.deepEqual(delays, [500, 1000, 1500]);
});
test("cancellation interrupts page cooldown", async () => {
  const controller = new AbortController();
  const waiting = waitForNextSearchPage(controller.signal);
  controller.abort();
  await assert.rejects(waiting, { name: "AbortError" });
});
