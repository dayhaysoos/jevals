import { noulDecision } from "./noul-decision.js";
import { resourceChanges } from "./run-resources.js";
import { comparePrimitiveMetrics, metricDelta } from "./primitive-metrics.js";
import { caseAnswer, metricEvidence, type CaseAnswer } from "./questions.js";
import { orderedRunSummaries } from "./run-history.js";
import type { BaselineState } from "./run-history-workflow.js";
import {
  questionDefinitionChanges,
  type QuestionDefinitionChange,
} from "./question-definition.js";
import type { Answer, Case, Question, RunSummary, RunView } from "./types.js";

export type DefinitionChange =
  | QuestionDefinitionChange
  | {
      kind: "model";
      label: string;
      questionId?: undefined;
      before: string;
      after: string;
    };

export type CaseTransition =
  | "improved"
  | "regressed"
  | "unchanged"
  | "newly-errored"
  | "recovered"
  | "pending"
  | "unavailable";

export interface CaseChange {
  caseId: string;
  caseName: string;
  questionId: string;
  questionName: string;
  transition: CaseTransition;
  before: string;
  after: string;
}

export interface MetricChange extends ReturnType<
  typeof comparePrimitiveMetrics
> {
  questionId: string;
  questionName: string;
  type: Question["type"];
}

export type { RunResources as ResourceChange } from "./run-resources.js";

export interface RunComparison {
  comparable: boolean;
  reason: string | null;
  definitions: DefinitionChange[];
  metrics: MetricChange[];
  cases: CaseChange[];
  resources: ReturnType<typeof resourceChanges> | null;
}

function definitionChanges(before: RunView, after: RunView) {
  const changes: DefinitionChange[] = questionDefinitionChanges(
    before.suite,
    after.suite,
  );
  if (before.suite.model !== after.suite.model)
    changes.unshift({
      kind: "model",
      label: "Model changed",
      before: before.suite.model,
      after: after.suite.model,
    });
  return changes;
}

function answerValue({ status, answer }: CaseAnswer, question: Question) {
  if (status === "pending") return "Pending";
  if (status === "unavailable") return "Unavailable";
  if (status === "failed") return answer?.error ?? "No usable answer";
  if (answer.type === "noul") {
    if (question.type !== "noul") return "Unavailable";
    const decision = noulDecision(answer.probability, question.threshold);
    return `${answer.correct ? "Correct" : "Incorrect"} · ${decision.yes} yes`;
  }
  if (answer.type === "choice")
    return `${answer.correct ? "Correct" : "Incorrect"} · ${answer.choice}`;
  return `${answer.correct ? "Within tolerance" : "Outside tolerance"} · ${answer.score}`;
}

function transition(
  question: Question,
  prior: CaseAnswer,
  current: CaseAnswer,
  expected: unknown,
): CaseTransition {
  if (current.status === "pending" || prior.status === "pending")
    return "pending";
  if (current.status === "unavailable" || prior.status === "unavailable")
    return "unavailable";
  if (prior.status === "failed")
    return current.status === "usable" ? "recovered" : "unchanged";
  if (current.status === "failed") return "newly-errored";
  const before = prior.answer,
    after = current.answer;
  if (
    question.type === "score" &&
    before.type === "score" &&
    after.type === "score"
  ) {
    const target = Number(expected);
    const oldError = Math.abs(before.score! - target);
    const newError = Math.abs(after.score! - target);
    const change = metricDelta(oldError, newError);
    if (change < 0) return "improved";
    if (change > 0) return "regressed";
    return "unchanged";
  }
  if (!before.correct && after.correct) return "improved";
  if (before.correct && !after.correct) return "regressed";
  return "unchanged";
}

export function previousComparableRun(
  runs: RunSummary[],
  selectedId: string,
): RunSummary | undefined {
  const ordered = orderedRunSummaries(runs);
  const index = ordered.findIndex((run) => run.id === selectedId);
  if (index < 0) return undefined;
  const selected = ordered[index];
  for (let i = index - 1; i >= 0; i--)
    if (ordered[i].datasetKey === selected.datasetKey) return ordered[i];
  return undefined;
}

export function qualityError(
  question: Question,
  c: Case,
  answer?: Answer,
): number | null {
  if (!answer || answer.error) return null;
  const expected = c.expectations[question.id]?.value;
  if (
    answer.type === "score" &&
    typeof expected === "number" &&
    answer.score !== null
  )
    return Math.abs(answer.score - expected);
  if (
    answer.type === "noul" &&
    typeof expected === "boolean" &&
    answer.probability !== null
  )
    return (answer.probability - Number(expected)) ** 2;
  if (
    answer.type === "choice" &&
    typeof expected === "string" &&
    answer.probabilities
  )
    return Object.entries(answer.probabilities).reduce(
      (sum, [label, p]) => sum + (p - Number(label === expected)) ** 2,
      0,
    );
  return null;
}

export function compatibleQuestion(a: Question, b?: Question): boolean {
  if (!b || a.type !== b.type) return false;
  if (a.type === "score" && b.type === "score")
    return JSON.stringify(a.criteria) === JSON.stringify(b.criteria);
  if (a.type === "choice" && b.type === "choice")
    return (
      JSON.stringify(Object.entries(a.criteria).sort()) ===
      JSON.stringify(Object.entries(b.criteria).sort())
    );
  return (
    a.type === "noul" &&
    b.type === "noul" &&
    a.yes === b.yes &&
    a.no === b.no &&
    a.threshold === b.threshold
  );
}

export type ErrorChange =
  | { kind: "incompatible" | "baseline" | "unavailable" | "unchanged" }
  | { kind: "improved" | "regressed"; delta: number };

type HistoryAnswer = CaseAnswer & {
  question: Question;
  item: Case;
};

function answerAt(
  run: RunView,
  questionId: string,
  caseId: string,
): HistoryAnswer | undefined {
  const question = run.suite.questions.find((q) => q.id === questionId);
  const item = run.suite.cases.find((c) => c.id === caseId);
  if (!question || !item) return;
  return { question, item, ...caseAnswer(run, caseId, questionId) };
}

/** Every column uses the selected Run's baseline. Error deltas require matching
 * criteria even when a change in correctness is meaningful to the inspector. */
export function compareAnswerHistory(
  selected: RunView,
  summaries: RunSummary[],
  loaded: ReadonlyMap<string, RunView>,
  evidence?: BaselineState,
) {
  // Standalone completed histories carry their own snapshots. During live
  // review only the workflow can authorize a comparison, even on cache hits.
  const baseline =
    evidence === undefined
      ? previousComparableRun(summaries, selected.id)
      : evidence.status === "ready"
        ? summaries.find((item) => item.id === evidence.run.id)
        : undefined;
  const prior =
    evidence?.status === "ready"
      ? evidence.run
      : baseline && loaded.get(baseline.id);

  function change(
    run: RunView,
    reference: Question,
    cell: HistoryAnswer,
  ): ErrorChange {
    const { question, item, answer } = cell;
    if (
      run.datasetKey !== selected.datasetKey ||
      !compatibleQuestion(reference, question)
    )
      return { kind: "incompatible" };
    if (run.id === baseline?.id) return { kind: "baseline" };
    if (!prior || prior.datasetKey !== run.datasetKey)
      return { kind: "unavailable" };
    const previous = answerAt(prior, question.id, item.id);
    if (!previous || !compatibleQuestion(question, previous.question))
      return { kind: "unavailable" };
    const before = qualityError(
      previous.question,
      previous.item,
      previous.answer,
    );
    const after = qualityError(question, item, answer);
    if (before === null || after === null) return { kind: "unavailable" };
    const delta = metricDelta(before, after);
    if (delta === 0) return { kind: "unchanged" };
    return { kind: delta < 0 ? "improved" : "regressed", delta };
  }
  return {
    baseline,
    compare(run: RunView, reference: Question, caseId: string) {
      const cell = answerAt(run, reference.id, caseId);
      if (!cell) return;
      return { ...cell, change: change(run, reference, cell) };
    },
  };
}

export function compareRuns(before: RunView, after: RunView): RunComparison {
  const definitions = definitionChanges(before, after);
  if (before.datasetKey !== after.datasetKey)
    return {
      comparable: false,
      reason: "These runs use different case sets or answer keys.",
      definitions,
      metrics: [],
      cases: [],
      resources: null,
    };
  const priorQuestions = new Map(before.suite.questions.map((q) => [q.id, q]));
  const metricChanges: MetricChange[] = [];
  const caseChanges: CaseChange[] = [];
  for (const question of after.suite.questions) {
    const oldQuestion = priorQuestions.get(question.id);
    const comparableQuestion = oldQuestion?.type === question.type;
    const oldMetric = comparableQuestion
      ? metricEvidence(before, question.id)
      : null;
    const newMetric = metricEvidence(after, question.id);
    metricChanges.push({
      questionId: question.id,
      questionName: question.name,
      type: question.type,
      ...comparePrimitiveMetrics(question.type, oldMetric, newMetric),
    });
    if (!comparableQuestion) continue;
    for (const currentCase of after.suite.cases) {
      const previousCase = before.suite.cases.find(
        (item) => item.id === currentCase.id,
      );
      if (!previousCase) continue;
      const oldAnswer = caseAnswer(before, currentCase.id, question.id);
      const newAnswer = caseAnswer(after, currentCase.id, question.id);
      caseChanges.push({
        caseId: currentCase.id,
        caseName: currentCase.name,
        questionId: question.id,
        questionName: question.name,
        transition: transition(
          question,
          oldAnswer,
          newAnswer,
          currentCase.expectations[question.id]?.value,
        ),
        before: answerValue(oldAnswer, oldQuestion),
        after: answerValue(newAnswer, question),
      });
    }
  }
  return {
    comparable: true,
    reason: null,
    definitions,
    metrics: metricChanges,
    cases: caseChanges,
    resources: resourceChanges(before, after),
  };
}
