import { test } from "node:test";
import assert from "node:assert/strict";
import { compareRuns, previousComparableRun } from "../src/run-comparison.js";
import { runHistoryChanges } from "../src/run-history.js";
import type { Answer, RunSummary, RunView, Suite } from "../src/types.js";

const suite: Suite = {
  name: "Mixed",
  model: "jev-a",
  questions: [
    {
      id: "refund",
      name: "Refund",
      type: "noul",
      instructions: "Is this a refund?",
      yes: "Yes",
      no: "No",
      threshold: 0.5,
    },
    {
      id: "severity",
      name: "Severity",
      type: "score",
      instructions: "Rate severity",
      criteria: ["Low", "Medium", "High"],
    },
  ],
  cases: [
    {
      id: "one",
      name: "First",
      state: "{}",
      expectations: {
        refund: { value: true, rationale: "Reviewed" },
        severity: { value: 2, tolerance: 0.5, rationale: "Reviewed" },
      },
    },
    {
      id: "two",
      name: "Second",
      state: "{}",
      expectations: {
        refund: { value: false, rationale: "Reviewed" },
        severity: { value: 0, tolerance: 0.5, rationale: "Reviewed" },
      },
    },
  ],
};

function view(
  id: string,
  answers: Record<string, Record<string, Answer>>,
  overrides: Partial<RunView> = {},
): RunView {
  return {
    id,
    evaluationId: "evaluation",
    createdAt: `2026-09-19T00:00:0${id}.000Z`,
    status: "complete",
    datasetKey: "same",
    suite: structuredClone(suite),
    results: suite.cases.map((item, index) => ({
      case: structuredClone(item),
      answers: answers[item.id],
      error: null,
      latencyMs: 100 + index,
      inputTokens: 10,
      outputTokens: 2,
      cost: 0.01,
    })),
    ...overrides,
  };
}

function noul(probability: number, correct: boolean): Answer {
  return { type: "noul", probability, correct, error: null };
}
function score(value: number, correct: boolean): Answer {
  return {
    type: "score",
    score: value,
    confidence: 0.8,
    probabilities: { "0": 0.1, "1": 0.2, "2": 0.7 },
    correct,
    error: null,
  };
}

test("mixed comparisons use correctness for Noul and absolute error for Score", () => {
  const before = view("1", {
    one: { refund: noul(0.2, false), severity: score(0, false) },
    two: { refund: noul(0.1, true), severity: score(0, true) },
  });
  const after = view("2", {
    one: { refund: noul(0.9, true), severity: score(1.5, true) },
    two: { refund: noul(0.7, false), severity: score(1, false) },
  });
  after.suite.model = "jev-b";
  after.suite.questions[0].instructions = "Is a refund explicitly requested?";
  const result = compareRuns(before, after);
  assert.equal(result.comparable, true);
  assert.deepEqual(
    result.cases.map((item) => [item.questionId, item.caseId, item.transition]),
    [
      ["refund", "one", "improved"],
      ["refund", "two", "regressed"],
      ["severity", "one", "improved"],
      ["severity", "two", "regressed"],
    ],
  );
  assert.deepEqual(
    result.definitions.map((item) => item.kind),
    ["model", "instructions"],
  );
  assert.equal(result.metrics[0].primaryDelta, 0);
  assert.equal(result.resources!.delta.totalTokens, 0);
});

test("errors remain distinct from quality transitions", () => {
  const failed: Answer = {
    type: "noul",
    probability: null,
    correct: null,
    error: "No answer",
  };
  const before = view("1", {
    one: { refund: failed, severity: score(2, true) },
    two: { refund: noul(0.1, true), severity: score(0, true) },
  });
  const after = view("2", {
    one: { refund: noul(0.9, true), severity: score(2, true) },
    two: { refund: failed, severity: score(0, true) },
  });
  const result = compareRuns(before, after);
  assert.equal(
    result.cases.find(
      (item) => item.questionId === "refund" && item.caseId === "one",
    )!.transition,
    "recovered",
  );
  assert.equal(
    result.cases.find(
      (item) => item.questionId === "refund" && item.caseId === "two",
    )!.transition,
    "newly-errored",
  );
});

test("different datasets refuse metric, case and resource deltas", () => {
  const answers = {
    one: { refund: noul(0.9, true), severity: score(2, true) },
    two: { refund: noul(0.1, true), severity: score(0, true) },
  };
  const result = compareRuns(
    view("1", answers),
    view("2", answers, { datasetKey: "different" }),
  );
  assert.equal(result.comparable, false);
  assert.deepEqual(result.metrics, []);
  assert.deepEqual(result.cases, []);
  assert.equal(result.resources, null);
});

function summary(id: string, sequence: number, datasetKey: string): RunSummary {
  return {
    id,
    evaluationId: "evaluation",
    name: id,
    model: "jev",
    createdAt: `2026-09-19T00:00:${String(sequence).padStart(2, "0")}.000Z`,
    status: "complete",
    outcome: "complete",
    datasetKey,
    sequence,
    definition: { membership: "same", questions: {} },
    questions: [],
    metrics: {
      type: null,
      correct: 0,
      total: 0,
      accuracy: null,
      brier: null,
      meanAbsoluteError: null,
      falsePositive: null,
      falseNegative: null,
      confusion: [],
      inputTokens: 0,
      outputTokens: 0,
      cost: 0,
      latencyMs: 0,
    },
    questionMetrics: {},
  };
}

test("baseline is the nearest earlier run on the same dataset", () => {
  const runs = [
    summary("new", 4, "a"),
    summary("other", 3, "b"),
    summary("prior", 2, "a"),
    summary("old", 1, "a"),
  ];
  assert.equal(previousComparableRun(runs, "new")?.id, "prior");
  assert.equal(previousComparableRun(runs, "old"), undefined);
});

test("chart and textual history share dataset and definition change labels", () => {
  const before = summary("before", 1, "a");
  const after = summary("after", 2, "b");
  before.model = "jev-a";
  after.model = "jev-b";
  before.definition.membership = "old";
  after.definition.membership = "new";
  assert.deepEqual(runHistoryChanges(before, after), {
    datasetChanged: true,
    labels: ["Case set changed", "Model changed", "Question set changed"],
  });
});
