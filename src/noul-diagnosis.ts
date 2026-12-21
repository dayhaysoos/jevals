import { unreceivedAnswer } from "./questions.js";
import type {
  Case,
  NoulCaseQuality,
  NoulRunQuality,
  RunView,
} from "./types.js";
import type {
  NoulQualityState,
  SelectedHistoryCase,
} from "./run-history-workflow.js";

function classify(cell: NoulCaseQuality, threshold: number) {
  if (cell.probability === null || cell.correct === null || cell.error)
    return "unavailable";
  if (!cell.correct) return "miss";
  // Decimal subtraction can put an exact ten-point gap just above 0.1.
  return Math.abs(cell.probability - threshold) <= 0.1 + Number.EPSILON
    ? "near"
    : "strong";
}

interface Diagnosis {
  run: NoulRunQuality;
  cell: NoulCaseQuality;
  state: ReturnType<typeof classify>;
}

/** Comparable Runs arrive in chronological order. Use each Run's saved threshold. */
export function prepareNoulDiagnosis(
  source: NoulQualityState | NoulRunQuality[],
  selection: SelectedHistoryCase | null,
) {
  // Already-loaded compact projections are ready by definition.
  const quality = Array.isArray(source)
    ? { status: "ready" as const, history: { runs: source } }
    : source;
  const runs = quality.status === "ready" ? quality.history.runs : [];
  const issues: Diagnosis[] = [];
  const byRun = new Map(
    runs.map((run) => {
      const cells = new Map<string, Diagnosis>();
      for (const cell of run.cases) {
        const state = classify(cell, run.threshold);
        const diagnosis: Diagnosis = { run, cell, state };
        cells.set(cell.caseId, diagnosis);
        if (state === "near" || state === "miss") issues.push(diagnosis);
      }
      return [run.runId, cells] as const;
    }),
  );
  const find = (runId: string, caseId: string) => byRun.get(runId)?.get(caseId);
  const evidence = (run: NoulRunQuality, caseId: string) =>
    find(run.runId, caseId) ?? {
      run,
      cell: null,
      state: unreceivedAnswer(run.outcome),
    };
  const selected = selection && find(selection.runId, selection.caseId);
  const index = selected ? runs.indexOf(selected.run) : -1;
  const previous =
    selected && index > 0
      ? evidence(runs[index - 1], selected.cell.caseId)
      : null;
  const issueIndex = selected ? issues.indexOf(selected) : -1;
  const neighbor = (direction: -1 | 1) => {
    if (issueIndex < 0) return direction === 1 ? (issues[0] ?? null) : null;
    if (issues.length === 1) return null;
    return issues[(issueIndex + direction + issues.length) % issues.length];
  };
  return {
    quality,
    find,
    // A returned request and the separate quality read can finish in either order.
    inspect(run: RunView) {
      if (!selection || selection.runId !== run.id)
        return { status: "empty" } as const;
      const item = run.suite.cases.find((c) => c.id === selection.caseId);
      const result = run.results.find((r) => r.case.id === selection.caseId);
      if (!item || !result)
        return {
          status: item ? unreceivedAnswer(run.status) : "unavailable",
          item,
        } as const;
      if (selected) return { status: "ready", result, ...selected } as const;
      if (quality.status === "error") return { status: "error", item } as const;
      return {
        status: quality.status === "ready" ? "missing" : "loading",
        item,
      } as const;
    },
    /** A compact projection only covers requests that have returned.
     * Retain the saved Case order without inventing results or issues. */
    rows(cases: readonly Case[], questionId: string) {
      return cases.map((item) => ({
        caseId: item.id,
        caseName: item.name,
        expected: item.expectations[questionId]?.value,
        cells: runs.map((run) => evidence(run, item.id)),
      }));
    },
    selected,
    previous,
    previousIssue: neighbor(-1),
    nextIssue: neighbor(1),
  };
}
export type NoulDiagnosis = ReturnType<typeof prepareNoulDiagnosis>;
