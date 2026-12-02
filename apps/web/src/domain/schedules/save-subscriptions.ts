export async function saveSubscriptionSources(
  inputs: readonly string[],
  save: (input: string) => Promise<unknown>,
) {
  const sources = [
    ...new Set(inputs.map((input) => input.trim()).filter(Boolean)),
  ];
  const pending: string[] = [],
    problems = new Set<string>();
  let saved = 0;
  for (const input of sources) {
    try {
      await save(input);
      saved++;
    } catch (error) {
      pending.push(input);
      problems.add(error instanceof Error ? error.message : String(error));
    }
  }
  return { saved, pending, problems: [...problems] };
}
