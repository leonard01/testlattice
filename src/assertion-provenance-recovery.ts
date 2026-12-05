/**
 * Recover omitted assertion provenance in model drafts only. "inferred" is
 * deliberately conservative: absence of metadata is not proof that the
 * expectation came from the tester. Never alter an existing provenance,
 * assertion kind, target, expected value or comparison. Strict schema
 * validation and ordinary review still apply to the resulting draft.
 */
export function recoverMissingAssertionProvenance(value: unknown): {value: unknown; repairs: string[]} {
  const record = (v: unknown): v is Record<string, unknown> =>
    !!v && typeof v === "object" && !Array.isArray(v);
  if (!record(value) || !Array.isArray(value.steps)) return {value, repairs: []};
  const repairs: string[] = [];
  const steps = value.steps.map((step: unknown, index: number) => {
    if (!record(step) || !record(step.action)) return step;
    const action = step.action;
    if (!["assert-visible", "assert-text", "assert-count", "assert-url"].includes(String(action.kind)) ||
        Object.hasOwn(action, "provenance")) return step;
    repairs.push("missing-assertion-provenance-inferred:steps[" + index + "].action");
    return {...step, action: {...action, provenance: "inferred"}};
  });
  return {value: repairs.length ? {...value, steps} : value, repairs};
}
