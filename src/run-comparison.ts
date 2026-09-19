import { metrics } from "./questions.js";
import { orderedRunSummaries } from "./run-history.js";
import type { Answer, Question, RunSummary, RunView } from "./types.js";

export type ChangeKind =
  | "model"
  | "membership"
  | "name"
  | "type"
  | "instructions"
  | "criteria"
  | "options"
  | "rubric"
  | "threshold";

export interface DefinitionChange {
  kind: ChangeKind;
  label: string;
  questionId?: string;
  before?: string;
  after?: string;
}

export type CaseTransition =
  "improved" | "regressed" | "unchanged" | "newly-errored" | "recovered";

export interface CaseChange {
  caseId: string;
  caseName: string;
  questionId: string;
  questionName: string;
  transition: CaseTransition;
  before: string;
  after: string;
}

export interface MetricChange {
  questionId: string;
  questionName: string;
  type: Question["type"];
  primaryLabel: string;
  primaryBefore: number | null;
  primaryAfter: number | null;
  primaryDelta: number | null;
  secondaryLabel: string;
  secondaryBefore: number | null;
  secondaryAfter: number | null;
  secondaryDelta: number | null;
}

export interface ResourceChange {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  latencyMs: number;
  cost: number | null;
}

export interface RunComparison {
  comparable: boolean;
  reason: string | null;
  definitions: DefinitionChange[];
  metrics: MetricChange[];
  cases: CaseChange[];
  resources: {
    before: ResourceChange;
    after: ResourceChange;
    delta: ResourceChange;
  } | null;
}

function stringify(value: unknown) {
  if (Array.isArray(value)) return value.join(" · ");
  if (value && typeof value === "object")
    return Object.entries(value)
      .map(([key, item]) => `${key}: ${item}`)
      .join(" · ");
  return String(value);
}

function choiceLabels(question: Extract<Question, { type: "choice" }>) {
  return Object.keys(question.criteria).sort();
}

function choiceDescriptions(
  question: Extract<Question, { type: "choice" }>,
  labelsChanged: boolean,
) {
  const labels = choiceLabels(question);
  return labelsChanged
    ? Object.values(question.criteria).sort()
    : labels.map((label) => question.criteria[label]);
}

function definitionChanges(before: RunView, after: RunView) {
  const changes: DefinitionChange[] = [];
  if (before.suite.model !== after.suite.model)
    changes.push({
      kind: "model",
      label: "Model changed",
      before: before.suite.model,
      after: after.suite.model,
    });
  const previous = new Map(before.suite.questions.map((q) => [q.id, q]));
  const current = new Map(after.suite.questions.map((q) => [q.id, q]));
  const added = after.suite.questions.filter((q) => !previous.has(q.id));
  const removed = before.suite.questions.filter((q) => !current.has(q.id));
  if (added.length || removed.length)
    changes.push({
      kind: "membership",
      label: "Question set changed",
      before: removed.length
        ? `Removed ${removed.map((q) => q.name).join(", ")}`
        : undefined,
      after: added.length
        ? `Added ${added.map((q) => q.name).join(", ")}`
        : undefined,
    });
  for (const question of after.suite.questions) {
    const old = previous.get(question.id);
    if (!old) continue;
    if (old.name !== question.name)
      changes.push({
        kind: "name",
        label: `${question.name}: name changed`,
        questionId: question.id,
        before: old.name,
        after: question.name,
      });
    if (old.type !== question.type) {
      changes.push({
        kind: "type",
        label: `${question.name}: primitive changed`,
        questionId: question.id,
        before: old.type,
        after: question.type,
      });
      continue;
    }
    if (old.instructions !== question.instructions)
      changes.push({
        kind: "instructions",
        label: `${question.name}: instructions changed`,
        questionId: question.id,
        before: old.instructions,
        after: question.instructions,
      });
    if (old.type === "choice" && question.type === "choice") {
      const oldLabels = choiceLabels(old);
      const newLabels = choiceLabels(question);
      const labelsChanged =
        JSON.stringify(oldLabels) !== JSON.stringify(newLabels);
      if (labelsChanged)
        changes.push({
          kind: "options",
          label: `${question.name}: option labels changed`,
          questionId: question.id,
          before: oldLabels.join(" · "),
          after: newLabels.join(" · "),
        });
      const oldDescriptions = choiceDescriptions(old, labelsChanged);
      const newDescriptions = choiceDescriptions(question, labelsChanged);
      if (JSON.stringify(oldDescriptions) !== JSON.stringify(newDescriptions))
        changes.push({
          kind: "criteria",
          label: `${question.name}: option descriptions changed`,
          questionId: question.id,
          before: stringify(oldDescriptions),
          after: stringify(newDescriptions),
        });
    } else if (old.type === "score" && question.type === "score") {
      if (JSON.stringify(old.criteria) !== JSON.stringify(question.criteria))
        changes.push({
          kind: "rubric",
          label: `${question.name}: rubric changed`,
          questionId: question.id,
          before: stringify(old.criteria),
          after: stringify(question.criteria),
        });
    } else if (
      old.type === "noul" &&
      question.type === "noul" &&
      (old.yes !== question.yes || old.no !== question.no)
    )
      changes.push({
        kind: "criteria",
        label: `${question.name}: criteria changed`,
        questionId: question.id,
        before: stringify({ yes: old.yes, no: old.no }),
        after: stringify({ yes: question.yes, no: question.no }),
      });
    if (
      old.type === "noul" &&
      question.type === "noul" &&
      old.threshold !== question.threshold
    )
      changes.push({
        kind: "threshold",
        label: `${question.name}: threshold changed`,
        questionId: question.id,
        before: String(old.threshold),
        after: String(question.threshold),
      });
  }
  return changes;
}

function valid(answer: Answer | undefined) {
  return !!answer && !answer.error && answer.correct !== null;
}

function answerValue(answer: Answer | undefined) {
  if (!valid(answer)) return answer?.error ?? "No usable answer";
  if (answer!.type === "noul")
    return `${answer!.correct ? "Correct" : "Incorrect"} · ${Math.round(answer!.probability! * 100)}% yes`;
  if (answer!.type === "choice")
    return `${answer!.correct ? "Correct" : "Incorrect"} · ${answer!.choice}`;
  return `${answer!.correct ? "Within tolerance" : "Outside tolerance"} · ${answer!.score}`;
}

function transition(
  question: Question,
  before: Answer | undefined,
  after: Answer | undefined,
  expected: unknown,
): CaseTransition {
  if (!valid(before) && valid(after)) return "recovered";
  if (valid(before) && !valid(after)) return "newly-errored";
  if (!valid(before) || !valid(after)) return "unchanged";
  if (
    question.type === "score" &&
    before!.type === "score" &&
    after!.type === "score"
  ) {
    const target = Number(expected);
    const oldError = Math.abs(before!.score! - target);
    const newError = Math.abs(after!.score! - target);
    if (newError < oldError) return "improved";
    if (newError > oldError) return "regressed";
    return "unchanged";
  }
  if (!before!.correct && after!.correct) return "improved";
  if (before!.correct && !after!.correct) return "regressed";
  return "unchanged";
}

function resource(run: RunView): ResourceChange {
  const value = metrics(run);
  return {
    inputTokens: value.inputTokens,
    outputTokens: value.outputTokens,
    totalTokens: value.inputTokens + value.outputTokens,
    latencyMs: value.latencyMs,
    cost: value.cost,
  };
}

function subtract(after: ResourceChange, before: ResourceChange) {
  return {
    inputTokens: after.inputTokens - before.inputTokens,
    outputTokens: after.outputTokens - before.outputTokens,
    totalTokens: after.totalTokens - before.totalTokens,
    latencyMs: after.latencyMs - before.latencyMs,
    cost:
      after.cost === null || before.cost === null
        ? null
        : after.cost - before.cost,
  };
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
    const oldMetric = comparableQuestion ? metrics(before, question.id) : null;
    const newMetric = metrics(after, question.id);
    const score = question.type === "score";
    const secondaryBefore = score
      ? (oldMetric?.meanAbsoluteError ?? null)
      : (oldMetric?.brier ?? null);
    const secondaryAfter = score
      ? newMetric.meanAbsoluteError
      : newMetric.brier;
    metricChanges.push({
      questionId: question.id,
      questionName: question.name,
      type: question.type,
      primaryLabel: score ? "Pass rate" : "Accuracy",
      primaryBefore: oldMetric?.accuracy ?? null,
      primaryAfter: newMetric.accuracy,
      primaryDelta:
        oldMetric?.accuracy === null ||
        oldMetric?.accuracy === undefined ||
        newMetric.accuracy === null
          ? null
          : newMetric.accuracy - oldMetric.accuracy,
      secondaryLabel: score
        ? "Mean absolute error"
        : question.type === "choice"
          ? "Multiclass Brier"
          : "Brier error",
      secondaryBefore,
      secondaryAfter,
      secondaryDelta:
        secondaryBefore === null || secondaryAfter === null
          ? null
          : secondaryAfter - secondaryBefore,
    });
    if (!comparableQuestion) continue;
    for (const currentCase of after.suite.cases) {
      const previousCase = before.suite.cases.find(
        (item) => item.id === currentCase.id,
      );
      if (!previousCase) continue;
      const oldResult = before.results.find(
        (item) => item.case.id === currentCase.id,
      );
      const newResult = after.results.find(
        (item) => item.case.id === currentCase.id,
      );
      const oldAnswer = oldResult?.answers[question.id];
      const newAnswer = newResult?.answers[question.id];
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
        before: answerValue(oldAnswer),
        after: answerValue(newAnswer),
      });
    }
  }
  const oldResources = resource(before);
  const newResources = resource(after);
  return {
    comparable: true,
    reason: null,
    definitions,
    metrics: metricChanges,
    cases: caseChanges,
    resources: {
      before: oldResources,
      after: newResources,
      delta: subtract(newResources, oldResources),
    },
  };
}
