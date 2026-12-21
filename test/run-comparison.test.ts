import { test } from "node:test";
import assert from "node:assert/strict";
import { tokenAmount, measuredResource } from "../src/run-resources.js";
import { compareRuns, previousComparableRun } from "../src/run-comparison.js";
import {
  fingerprintDefinitionChanges,
  questionDefinitionChanges,
} from "../src/question-definition.js";
import { definitionFingerprint } from "../src/run-definition.js";
import {
  historyQuestionRows,
  prepareRunHistory,
} from "../src/run-history-presentation.js";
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

test("equidistant fractional Scores do not imply a change in error", () => {
  function scored(value: number) {
    const run = view("1", {
      one: {
        severity: {
          type: "score",
          score: value,
          confidence: 0.7,
          probabilities: { 0: 1 - value, 1: value, 2: 0 },
          correct: true,
          error: null,
        },
      },
      two: {},
    });
    run.suite.cases[0].expectations.severity.value = 0.5;
    run.results[0].case = run.suite.cases[0];
    return run;
  }
  for (const [a, b] of [
    [0.3, 0.7],
    [0.7, 0.3],
  ]) {
    const comparison = compareRuns(scored(a), scored(b));
    assert.equal(comparison.cases[2].transition, "unchanged");
    assert.equal(comparison.metrics[1].secondaryDelta, 0);
  }
  const improvement = compareRuns(scored(0.3), scored(0.6));
  assert.equal(improvement.cases[2].transition, "improved");
  assert.ok(improvement.metrics[1].secondaryDelta! < 0);
});

test("error changes require the same usable Cases for each Primitive", () => {
  const before = view("1", {
    one: { refund: noul(0.25, false), severity: score(1.6, true) },
    two: { severity: score(1.6, false) },
  });
  const after = structuredClone(before);
  after.results.reverse();
  after.results[0].answers.refund = noul(0.5, false);
  delete after.results[1].answers.refund;
  const disjoint = compareRuns(before, after);
  const [refund, severity] = disjoint.metrics;
  assert.equal(refund.secondaryBefore, 0.5625);
  assert.equal(refund.secondaryAfter, 0.25);
  assert.equal(refund.secondaryDelta, null);
  assert.equal(severity.secondaryDelta, 0);
  assert.deepEqual(
    disjoint.cases.slice(0, 2).map((c) => c.transition),
    ["newly-errored", "recovered"],
  );

  after.results[1].answers.refund = noul(0.75, true);
  assert.equal(compareRuns(before, after).metrics[0].secondaryDelta, null);
  assert.equal(compareRuns(after, before).metrics[0].secondaryDelta, null);
  delete after.results[0].answers.refund;
  const matched = compareRuns(before, after).metrics[0];
  assert.equal(matched.primaryDelta, null);
  assert.equal(matched.secondaryDelta, -0.5);
});

test("an interrupted Run has no cost or latency change until every request is recorded", () => {
  const before = view("1", { one: {}, two: {} });
  const after = structuredClone(before);
  const requests = after.results.splice(0);
  for (const status of ["failed", "running"] as const) {
    after.status = status;
    for (const row of requests) {
      const { delta, after: usage } = compareRuns(before, after).resources!;
      for (const key of ["cost", "latencyMs"] as const) {
        assert.equal(delta[key], null);
        assert.equal(measuredResource(usage, key), null);
        assert.equal(compareRuns(after, before).resources!.delta[key], null);
      }
      after.results.push({ ...row, cost: 0, latencyMs: 0 });
    }
    const measured = compareRuns(before, after).resources!;
    assert.equal(measured.delta.cost, -0.02);
    assert.equal(measured.delta.latencyMs, -201);
    after.results = [];
  }
});

test("only measured request usage can change against the baseline", () => {
  const before = view("1", { one: {}, two: {} });
  const after = structuredClone(before);
  after.id = "2";
  after.status = "failed";
  const request = after.results[1];
  request.error = "Invalid answer";
  request.inputTokens = 0;
  request.outputTokens = 0;
  const compare = () => compareRuns(before, after).resources!;
  assert.equal(compare().delta.totalTokens, -12);
  request.outputTokens = null;
  assert.equal(compare().delta.inputTokens, -10);
  assert.equal(compare().delta.outputTokens, null);
  assert.equal(compare().delta.totalTokens, null);
  assert.equal(measuredResource(compare().after, "totalTokens"), null);
  request.inputTokens = null;
  request.cost = null;
  const partial = compare();
  assert.equal(partial.after.totalTokens, 12);
  assert.equal(
    tokenAmount(partial.after, "totalTokens"),
    "12 reported (1 of 2 cases measured)",
  );
  assert.equal(partial.delta.cost, null);
  assert.equal(partial.delta.latencyMs, 0);
  assert.equal(compareRuns(after, before).resources!.delta.inputTokens, null);
  after.results[0].inputTokens = null;
  assert.equal(tokenAmount(compare().after, "inputTokens"), "Unavailable");
  after.results[0].inputTokens = 0;
  assert.match(tokenAmount(compare().after, "inputTokens"), /^0 reported/);
  after.results.pop();
  after.status = "running";
  assert.equal(compare().delta.outputTokens, null);
});

test("new and primitive-changed questions keep selected metrics without deltas", () => {
  const before = view("1", {
    one: { refund: noul(0.9, true), severity: score(2, true) },
    two: { refund: noul(0.1, true), severity: score(0, true) },
  });
  const after = structuredClone(before);
  after.id = "2";
  after.suite.questions.push({
    id: "department",
    name: "Department",
    type: "choice",
    instructions: "Choose a department",
    criteria: { returns: "Returns", billing: "Billing" },
  });
  for (const [index, result] of after.results.entries()) {
    result.case.expectations.department = {
      value: index === 0 ? "returns" : "billing",
      rationale: "Reviewed",
    };
    result.answers.department = {
      type: "choice",
      choice: index === 0 ? "returns" : "billing",
      confidence: 0.8,
      probabilities:
        index === 0
          ? { returns: 0.8, billing: 0.2 }
          : { returns: 0.2, billing: 0.8 },
      correct: true,
      error: null,
    };
  }
  const added = compareRuns(before, after).metrics.find(
    (item) => item.questionId === "department",
  )!;
  assert.equal(added.primaryBefore, null);
  assert.equal(added.primaryAfter, 1);
  assert.equal(added.primaryDelta, null);
  assert.equal(added.secondaryLabel, "Multiclass Brier");

  const changed = structuredClone(after);
  changed.suite.questions[0] = {
    id: "refund",
    name: "Refund",
    type: "score",
    instructions: "Score refund likelihood",
    criteria: ["No", "Yes"],
  };
  for (const result of changed.results)
    result.answers.refund = {
      type: "score",
      score: 1,
      confidence: 1,
      probabilities: { "0": 0, "1": 1 },
      correct: true,
      error: null,
    };
  const changedMetric = compareRuns(after, changed).metrics.find(
    (item) => item.questionId === "refund",
  )!;
  assert.equal(changedMetric.primaryBefore, null);
  assert.equal(changedMetric.primaryAfter, 1);
  assert.equal(changedMetric.primaryDelta, null);

  const wordingChanged = structuredClone(after);
  const choice = wordingChanged.suite.questions.find(
    (question) => question.id === "department",
  );
  if (choice?.type !== "choice") assert.fail("Expected Choice fixture");
  choice.criteria = { support: "Returns", billing: "Invoices" };
  const choiceChanges = compareRuns(after, wordingChanged).definitions.filter(
    (change) => change.questionId === "department",
  );
  assert.deepEqual(
    choiceChanges.map((change) => change.kind),
    ["options", "criteria"],
  );
  assert.deepEqual(
    choiceChanges.map((change) => change.label),
    [
      "Department: option labels changed",
      "Department: option descriptions changed",
    ],
  );

  const rubricChanged = structuredClone(after);
  const severity = rubricChanged.suite.questions.find(
    (question) => question.id === "severity",
  );
  if (severity?.type !== "score") assert.fail("Expected Score fixture");
  severity.criteria[1] = "Moderate";
  assert.ok(
    compareRuns(after, rubricChanged).definitions.some(
      (change) =>
        change.kind === "rubric" && change.label === "Severity: rubric changed",
    ),
  );
});

test("primitive changes do not masquerade as question membership changes", () => {
  const beforeSuite = structuredClone(suite);
  const afterSuite = structuredClone(suite);
  afterSuite.questions[0] = {
    id: "refund",
    name: "Refund",
    type: "score",
    instructions: "Score refund likelihood",
    criteria: ["No", "Yes"],
  };
  const before = summary("before-type", 1, "same");
  const after = summary("after-type", 2, "same");
  before.definition = definitionFingerprint(beforeSuite);
  after.definition = definitionFingerprint(afterSuite);
  before.questions = beforeSuite.questions.map(({ id, name, type }) => ({
    id,
    name,
    type,
  }));
  after.questions = afterSuite.questions.map(({ id, name, type }) => ({
    id,
    name,
    type,
  }));
  assert.deepEqual(runHistoryChanges(before, after).labels, [
    "Refund: primitive changed",
  ]);
});

test("summary annotations distinguish option labels, descriptions, and rubrics", () => {
  const beforeSuite = structuredClone(suite);
  beforeSuite.questions.push({
    id: "department",
    name: "Department",
    type: "choice",
    instructions: "Choose",
    criteria: { returns: "Returns", billing: "Billing" },
  });
  const afterSuite = structuredClone(beforeSuite);
  const choice = afterSuite.questions.find(
    (question) => question.id === "department",
  );
  if (choice?.type !== "choice") assert.fail("Expected Choice fixture");
  choice.criteria = { support: "Returns", billing: "Invoices" };
  const scoreQuestion = afterSuite.questions.find(
    (question) => question.id === "severity",
  );
  if (scoreQuestion?.type !== "score") assert.fail("Expected Score fixture");
  scoreQuestion.criteria[1] = "Moderate";
  const before = summary("before-wording", 1, "same");
  const after = summary("after-wording", 2, "same");
  before.definition = definitionFingerprint(beforeSuite);
  after.definition = definitionFingerprint(afterSuite);
  before.questions = beforeSuite.questions.map(({ id, name, type }) => ({
    id,
    name,
    type,
  }));
  after.questions = afterSuite.questions.map(({ id, name, type }) => ({
    id,
    name,
    type,
  }));
  assert.deepEqual(runHistoryChanges(before, after).labels, [
    "Department: option labels changed",
    "Department: option descriptions changed",
    "Severity: rubric changed",
  ]);
});

test("a pending request has no quality transition until the Case arrives", () => {
  const answers = {
    one: { refund: noul(0.9, true), severity: score(2, true) },
    two: { refund: noul(0.1, true), severity: score(0, true) },
  };
  const before = view("1", answers);
  const current = view("2", answers, { status: "running" });
  const late = current.results.pop()!;
  const changes = () =>
    compareRuns(before, current)
      .cases.filter((c) => c.caseId === "two")
      .map((c) => c.transition);
  assert.deepEqual(changes(), ["pending", "pending"]);
  current.status = "failed";
  assert.deepEqual(changes(), ["unavailable", "unavailable"]);
  current.status = "running";
  current.results.push({
    ...late,
    error: "Partial request",
    answers: { severity: answers.two.severity },
  });
  assert.deepEqual(changes(), ["newly-errored", "unchanged"]);
  current.results[1] = late;
  current.status = "complete";
  assert.deepEqual(changes(), ["unchanged", "unchanged"]);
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
    labels: ["Case set changed", "Model changed", "Primitive set changed"],
  });
});

test("history lanes split primitive changes instead of relabeling old metrics", () => {
  const before = summary("before", 1, "same");
  before.questions = [{ id: "quality", name: "Quality", type: "noul" }];
  before.questionMetrics.quality = { ...before.metrics, accuracy: 0.75 };
  const after = summary("after", 2, "same");
  after.questions = [{ id: "quality", name: "Quality", type: "score" }];
  after.questionMetrics.quality = { ...after.metrics, accuracy: 0.5 };

  const history = historyQuestionRows([before, after]);
  assert.deepEqual(history.lanes, [
    { key: "quality:noul", label: "Quality · noul · accuracy" },
    { key: "quality:score", label: "Quality · score · pass rate" },
  ]);
  assert.deepEqual(
    history.rows.map((row) => [row.runId, row.lane, row.value]),
    [
      ["before", "quality:noul", 0.75],
      ["after", "quality:score", 0.5],
    ],
  );
});

test("same-named questions keep separate chart lanes", () => {
  const run = summary("same-names", 1, "same");
  run.questions = [
    { id: "first", name: "Quality", type: "noul" },
    { id: "second", name: "Quality", type: "noul" },
  ];
  run.questionMetrics.first = { ...run.metrics, accuracy: 0.75 };
  run.questionMetrics.second = { ...run.metrics, accuracy: 0.5 };

  const history = historyQuestionRows([run]);
  assert.deepEqual(history.lanes, [
    { key: "first:noul", label: "Quality · noul · accuracy" },
    { key: "second:noul", label: "Quality · noul · accuracy" },
  ]);
  assert.deepEqual(
    history.rows.map((row) => [row.lane, row.value]),
    [
      ["first:noul", 0.75],
      ["second:noul", 0.5],
    ],
  );
});

test("prepared Run-history facts keep charts and the exact-values table aligned", () => {
  const older = summary("older", 1, "same");
  older.questions = [{ id: "quality", name: "Quality", type: "noul" }];
  older.questionMetrics.quality = {
    ...older.metrics,
    type: "noul",
    accuracy: 0.5,
    brier: 0.25,
  };
  older.metrics.inputTokens = 10;
  older.metrics.outputTokens = 2;

  const newer = structuredClone(older);
  newer.id = "newer";
  newer.sequence = 2;
  newer.createdAt = "2026-09-19T00:00:02.000Z";
  newer.model = "jev-next";
  newer.questionMetrics.quality.accuracy = 0.9;
  newer.questionMetrics.quality.brier = 0.1;
  newer.metrics.inputTokens = 20;
  newer.metrics.outputTokens = 4;

  const presentation = prepareRunHistory([newer, older], {
    selectedQuestionId: "quality",
    showBest: true,
  });

  assert.deepEqual(
    presentation.runs.map((run) => run.id),
    ["older", "newer"],
  );
  assert.deepEqual(
    presentation.selected.rows.map((row) => [row.runId, row.value, row.best]),
    [
      ["older", 0.5, false],
      ["newer", 0.9, true],
    ],
  );
  assert.deepEqual(presentation.markers, [
    { index: 2, dataset: false, label: "Model changed" },
  ]);
  assert.deepEqual(presentation.tableRows[1].changes, ["Model changed"]);
  assert.deepEqual(presentation.tableRows[1].bestQuestions, ["Quality"]);
  assert.equal(presentation.tableRows[1].questionValues["quality:noul"], 0.9);
  assert.equal(presentation.tableRows[1].resources.totalTokens, 24);
});

test("compact and detailed Question-definition adapters share change semantics", () => {
  const original: Suite = {
    name: "Definitions",
    model: "jev",
    questions: [
      {
        id: "binary",
        name: "Binary",
        type: "noul",
        instructions: "Judge it",
        yes: "Matches",
        no: "Does not match",
        threshold: 0.5,
      },
      {
        id: "choice",
        name: "Choice",
        type: "choice",
        instructions: "Choose one",
        criteria: { a: "First", b: "Second" },
      },
      {
        id: "score",
        name: "Score",
        type: "score",
        instructions: "Rate it",
        criteria: ["Low", "High"],
      },
    ],
    cases: [],
  };
  const changed = structuredClone(original);
  changed.questions.push({
    id: "added",
    name: "Added",
    type: "noul",
    instructions: "New",
    yes: "Yes",
    no: "No",
    threshold: 0.5,
  });
  const binary = changed.questions.find((question) => question.id === "binary");
  if (binary?.type !== "noul") assert.fail("Expected Noul fixture");
  binary.name = "Renamed binary";
  binary.instructions = "Judge carefully";
  binary.yes = "Definitely";
  binary.threshold = 0.7;
  const choice = changed.questions.find((question) => question.id === "choice");
  if (choice?.type !== "choice") assert.fail("Expected Choice fixture");
  choice.criteria = { a: "Primary", c: "Second" };
  const scoreQuestion = changed.questions.find(
    (question) => question.id === "score",
  );
  if (scoreQuestion?.type !== "score") assert.fail("Expected Score fixture");
  scoreQuestion.criteria = ["Low", "Medium", "High"];

  const detailed = questionDefinitionChanges(original, changed);
  const compact = fingerprintDefinitionChanges(
    definitionFingerprint(original),
    definitionFingerprint(changed),
    changed.questions,
  );
  assert.deepEqual(
    compact.map(({ kind, label, questionId }) => ({ kind, label, questionId })),
    detailed.map(({ kind, label, questionId }) => ({
      kind,
      label,
      questionId,
    })),
  );
});

test("renaming and changing a primitive reports both definition changes", () => {
  const before = structuredClone(suite);
  const after = structuredClone(suite);
  after.questions[0] = {
    id: "refund",
    name: "Refund likelihood",
    type: "score",
    instructions: "Score it",
    criteria: ["No", "Yes"],
  };
  const detailed = questionDefinitionChanges(before, after);
  const compact = fingerprintDefinitionChanges(
    definitionFingerprint(before),
    definitionFingerprint(after),
    after.questions,
  );
  const expected = [
    { kind: "name", label: "Refund likelihood: name changed" },
    { kind: "type", label: "Refund likelihood: primitive changed" },
  ];
  assert.deepEqual(
    detailed.map(({ kind, label }) => ({ kind, label })),
    expected,
  );
  assert.deepEqual(
    compact.map(({ kind, label }) => ({ kind, label })),
    expected,
  );
});
