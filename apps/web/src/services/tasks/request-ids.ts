export function createTaskRequestIds(makeId: () => string) {
  const unresolved = new Map<string, Map<string, string>>();

  function requestId(lane: string, intent: unknown) {
    const fingerprint = JSON.stringify(intent);
    const intents = unresolved.get(lane) ?? new Map<string, string>();
    const previous = intents.get(fingerprint);
    if (previous) return previous;
    const id = makeId();
    intents.set(fingerprint, id);
    unresolved.set(lane, intents);
    return id;
  }
  function acknowledge(lane: string, id: string) {
    const intents = unresolved.get(lane);
    if (!intents) return;
    for (const [fingerprint, pending] of intents) {
      if (pending !== id) continue;
      intents.delete(fingerprint);
      if (!intents.size) unresolved.delete(lane);
      return;
    }
  }
  return { requestId, acknowledge, clear: () => unresolved.clear() };
}
