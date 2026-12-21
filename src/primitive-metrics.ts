import type { Question, RunSummary } from "./types.js";

type Measures = Pick<
  RunSummary["metrics"],
  "accuracy" | "brier" | "meanAbsoluteError"
>;

/** Presentation order is independent of Best run ranking. Keep missing
 * measurements distinct from a measured zero, including for added Primitives. */
export function primitiveMetrics(
  type: Question["type"] | null,
  value?: Measures | null,
) {
  const score = type === "score";
  const primaryLabel = score ? ("pass rate" as const) : ("accuracy" as const);
  return {
    primaryLabel,
    primary: value?.accuracy ?? null,
    secondaryLabel: score
      ? "Mean absolute error"
      : type === "choice"
        ? "Multiclass Brier"
        : "Brier error",
    secondary: (score ? value?.meanAbsoluteError : value?.brier) ?? null,
  };
}

export function metricTitle(
  label: ReturnType<typeof primitiveMetrics>["primaryLabel"],
) {
  return label[0].toUpperCase() + label.slice(1);
}

/** Use the same precision for a Case, its history cells and aggregate error. */
export function metricDelta(before: number, after: number) {
  const change = after - before;
  return Math.abs(change) < 1e-9 ? 0 : change;
}

function delta(before: number | null, after: number | null) {
  return before === null || after === null ? null : metricDelta(before, after);
}

type MetricEvidence = { values: Measures; caseIds: ReadonlySet<string> };

export function comparePrimitiveMetrics(
  type: Question["type"],
  before: MetricEvidence | null,
  after: MetricEvidence,
) {
  const previous = primitiveMetrics(type, before?.values);
  const selected = primitiveMetrics(type, after.values);
  const sameCases =
    before !== null &&
    before.caseIds.size === after.caseIds.size &&
    [...before.caseIds].every((id) => after.caseIds.has(id));
  return {
    primaryLabel: metricTitle(selected.primaryLabel),
    primaryBefore: previous.primary,
    primaryAfter: selected.primary,
    primaryDelta: sameCases ? delta(previous.primary, selected.primary) : null,
    secondaryLabel: selected.secondaryLabel,
    secondaryBefore: previous.secondary,
    secondaryAfter: selected.secondary,
    secondaryDelta: sameCases
      ? delta(previous.secondary, selected.secondary)
      : null,
  };
}

export function metricChangeClass(
  measure: "primary" | "secondary",
  change: number | null,
) {
  if (change === null || change === 0) return "";
  const improved = measure === "primary" ? change > 0 : change < 0;
  return improved ? "good" : "bad";
}
