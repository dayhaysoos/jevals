import type { Evaluation, EvaluationSummary } from "./types.js";

/** List reads and confirmed writes describe the same saved revision.
 * Run activity is tracked independently of definition revisions. */
export function savedDefinition(
  e: Evaluation,
): Omit<EvaluationSummary, "latestRun"> {
  return {
    id: e.id,
    archivedAt: e.archivedAt ?? null,
    name: e.suite.name,
    questionCount: e.suite.questions.length,
    questionTypes: [...new Set(e.suite.questions.map((q) => q.type))],
    caseCount: e.suite.cases.length,
    updatedAt: e.updatedAt,
    revision: e.revision,
  };
}

export function reconcileList(
  previous: EvaluationSummary[],
  incoming: EvaluationSummary[] | Evaluation,
) {
  if (!Array.isArray(incoming)) {
    const saved = savedDefinition(incoming);
    return previous.map((row) =>
      row.id === saved.id && row.revision <= saved.revision
        ? { ...row, ...saved }
        : row,
    );
  }
  const known = new Map(previous.map((row) => [row.id, row]));
  return incoming.map((row) => {
    const current = known.get(row.id);
    return current && current.revision > row.revision
      ? { ...current, latestRun: row.latestRun }
      : row;
  });
}
