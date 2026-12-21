import assert from "node:assert/strict";
import test from "node:test";
import {
  answerHistoryMarkup,
  compatibleQuestion,
  qualityError,
  runResultsMarkup,
  runPickerOptions,
} from "../src/results-workspace.js";
import { compareRuns } from "../src/run-comparison.js";
import { RequestTrace } from "../src/request-trace.js";
import { prepareRunHistory } from "../src/run-history-presentation.js";
import { noulDecision } from "../src/noul-decision.js";
import { metrics } from "../src/questions.js";
import { definitionFingerprint } from "../src/run-definition.js";
import type { RunView, RunSummary } from "../src/types.js";

function fixture(id = "r1", score = 0.8): RunView {
  const c = {
    id: "case",
    name: "Sample <case>",
    state: "Shared input",
    expectations: {
      depth: { value: 0, rationale: "No evidence", tolerance: 0.5 },
      yes: { value: false, rationale: "No" },
      kind: { value: "A", rationale: "A" },
    },
  };
  return {
    id,
    datasetKey: "same",
    status: "complete",
    createdAt: "2026-09-23T00:00:00Z",
    suite: {
      name: "Mixed",
      model: "jev",
      cases: [c],
      questions: [
        {
          id: "depth",
          name: "Depth",
          type: "score",
          instructions: "Rate",
          criteria: ["None", "Some", "Direct"],
        },
        {
          id: "yes",
          name: "Evidence?",
          type: "noul",
          instructions: "Assess",
          yes: "Yes",
          no: "No",
          threshold: 0.5,
        },
        {
          id: "kind",
          name: "Kind",
          type: "choice",
          instructions: "Classify",
          criteria: { A: "Alpha", B: "Beta" },
        },
      ],
    },
    results: [
      {
        case: c,
        answers: {
          depth: {
            type: "score",
            score,
            confidence: 0.9,
            probabilities: { "0": 1 - score, "1": score },
            correct: score <= 0.5,
            error: null,
          },
          yes: { type: "noul", probability: 0.1, correct: true, error: null },
          kind: {
            type: "choice",
            choice: "A",
            probabilities: { A: 0.8, B: 0.2 },
            confidence: 0.7,
            correct: true,
            error: null,
          },
        },
        error: null,
        cost: 0,
        latencyMs: 10,
        inputTokens: 10,
        outputTokens: 10,
      },
    ],
  };
}
function summary(run: RunView, sequence: number): RunSummary {
  return {
    id: run.id,
    evaluationId: "e",
    name: run.suite.name,
    model: run.suite.model,
    createdAt: run.createdAt,
    status: run.status,
    outcome: "complete",
    datasetKey: run.datasetKey,
    sequence,
    definition: definitionFingerprint(run.suite),
    questions: run.suite.questions,
    metrics: metrics(run),
    questionMetrics: Object.fromEntries(
      run.suite.questions.map((q) => [q.id, metrics(run, q.id)]),
    ),
  };
}
test("a linked trace waits only for its own Case and ignores late successes and failures", async () => {
  const run = fixture();
  const selection = { evaluationId: "e", run, selectedQuestionId: "depth" };
  const payload = {
    request: {},
    response: {},
    cost: 0,
    latencyMs: 1,
    error: null,
  };
  const reads: AbortSignal[] = [];
  let resolve!: (data: typeof payload) => void;
  let reject!: (error: Error) => void;
  let updates = 0;
  const trace = new RequestTrace(
    (_, __, signal) => {
      reads.push(signal);
      return new Promise<typeof payload>((yes, no) => {
        resolve = yes;
        reject = no;
      });
    },
    () => {
      updates++;
    },
  );
  const pending = {
    ...selection,
    run: { ...run, status: "running" as const, results: [] },
  };
  assert.equal(trace.open(pending, "case")?.status, "waiting");
  assert.equal(reads.length, 0);
  assert.equal(trace.sync(selection)?.status, "loading");
  trace.sync(selection);
  assert.equal(reads.length, 1);
  trace.sync({ ...selection, selectedQuestionId: "kind" });
  assert.ok(reads[0].aborted);
  resolve(payload);
  await Promise.resolve();
  assert.equal(trace.sync(selection), undefined);
  trace.open(selection, "case");
  trace.sync({ ...selection, run: fixture("other") });
  reject(Error("stale failure"));
  await Promise.resolve();
  assert.equal(updates, 0);
  trace.open(selection, "case");
  resolve(payload);
  await Promise.resolve();
  assert.equal(trace.sync(selection)?.status, "ready");
  assert.equal(updates, 1);
});

test("Run numbers span all datasets in Jeval order and are provisional until earlier pages load", () => {
  const input = [summary(fixture("b"), 105), summary(fixture("a"), 7)];
  input[0].datasetKey = "other";
  const pending = prepareRunHistory(input, {
    complete: false,
    showBest: false,
  });
  assert.equal(pending.numberFor("b"), "2*");
  assert.equal(pending.numberFor("older"), "…");
  assert.match(pending.statusRows[1].label, /Run 2\*/);
  const ready = prepareRunHistory([...input, summary(fixture("older"), 3)], {
    showBest: true,
  });
  assert.equal(ready.numberFor("b"), "3");
  assert.equal(ready.tableRows[2].run.sequence, 105);
  assert.equal(ready.numberFor("older"), "1");
  for (const picker of ["history", "results"] as const) {
    const selected = fixture("older");
    assert.match(
      runPickerOptions(pending, selected, picker),
      /value="older" selected>Selected run · .*position unavailable/,
    );
    const loaded = runPickerOptions(ready, selected, picker);
    assert.match(loaded, /value="older" selected>Run #1 ·/);
    assert.equal(loaded.match(/value="older"/g)?.length, 1);
  }
});

test("close Noul decisions use each saved threshold and retain full precision", () => {
  const before = fixture("before"),
    after = fixture("after");
  const old = before.suite.questions[1];
  if (old.type !== "noul") throw Error("Expected Noul");
  old.threshold = 0.5125;
  before.results[0].answers.yes = {
    type: "noul",
    probability: 0.513,
    correct: false,
    error: null,
  };
  after.results[0].answers.yes = {
    type: "noul",
    probability: 0.499,
    correct: true,
    error: null,
  };
  const comparison = compareRuns(before, after).cases.find(
    (c) => c.questionId === "yes",
  );
  assert.equal(comparison?.before, "Incorrect · 51.3% yes");
  assert.equal(comparison?.after, "Correct · 49.9% yes");
  assert.match(runResultsMarkup(after), /No · 49.9% yes/);
  assert.equal(noulDecision(0.5, 0.5).prediction, "Yes");
  assert.equal(noulDecision(0.5001, 0.5).yes, "50.01%");
  assert.equal(noulDecision(0.49999, 0.5).decimal, "0.49999");
  assert.equal(noulDecision(0.1, 0.5).decimal, "0.100");
  assert.equal(noulDecision(null, 0.5).prediction, "Unavailable");
  assert.match(noulDecision(0.5 - Number.EPSILON, 0.5).yes, /below 50%/);
  assert.equal(metrics(after, "yes").brier, 0.499 ** 2);
});

test("all mixed answers visible with shared input once and escaped names", () => {
  const run = fixture();
  const html = runResultsMarkup(run);
  assert.equal((html.match(/data-answer-question=/g) ?? []).length, 3);
  assert.equal((html.match(/Shared input<\/pre>/g) ?? []).length, 1);
  assert.match(html, /Sample &lt;case&gt;/);
  assert.match(html, /nearest level 1: Some/);
  assert.match(html, /10% yes/);
  assert.match(html, /Multiclass Brier: 0.080/);
});
test("lower scores improve when expected score is zero", () => {
  const old = fixture(),
    next = fixture("r2", 0.1);
  const html = answerHistoryMarkup(
    next,
    [summary(next, 2), summary(old, 1)],
    new Map([
      [old.id, old],
      [next.id, next],
    ]),
    new Map(),
  );
  assert.match(html, /Improved · 0.700 levels/);
  assert.equal(
    qualityError(
      next.suite.questions[0],
      next.suite.cases[0],
      next.results[0].answers.depth,
    ),
    0.1,
  );
});
test("changed case sets and rubrics do not receive comparable deltas", () => {
  const old = fixture(),
    next = fixture("r2", 0.1);
  old.datasetKey = "different";
  const html = answerHistoryMarkup(
    next,
    [summary(next, 2), summary(old, 1)],
    new Map([
      [old.id, old],
      [next.id, next],
    ]),
    new Map(),
  );
  assert.match(html, /Changed cases \/ criteria/);
  assert.doesNotMatch(html, /Improved/);
  const q = next.suite.questions[0];
  assert.equal(
    compatibleQuestion(q, {
      id: q.id,
      name: q.name,
      instructions: q.instructions,
      type: "score",
      criteria: ["Different", "Rubric"],
    }),
    false,
  );
});
test("missing answers, loading and failed history loads remain explicit", () => {
  const run = fixture();
  run.results = [];
  assert.match(runResultsMarkup(run), /Unavailable/);
  assert.doesNotMatch(runResultsMarkup(run), /Pending/);
  run.status = "running";
  assert.match(runResultsMarkup(run), /Pending/);
  assert.doesNotMatch(runResultsMarkup(run), /unavailable/i);
  const pending = answerHistoryMarkup(
    run,
    [summary(run, 1)],
    new Map([[run.id, run]]),
    new Map(),
  );
  assert.match(pending, /Pending/);
  assert.doesNotMatch(pending, /No comparable baseline/);
  assert.match(
    answerHistoryMarkup(run, [summary(run, 1)], new Map(), new Map()),
    /Loading…/,
  );
  assert.match(
    answerHistoryMarkup(
      run,
      [summary(run, 1)],
      new Map(),
      new Map([[run.id, "failure"]]),
    ),
    /Retry loading/,
  );
});

test("the grid uses the selected Run's earlier baseline even off page and separates Brier from correctness", () => {
  const before = fixture("before"),
    selected = fixture("selected"),
    newer = fixture("newer");
  before.results[0].answers.yes = {
    type: "noul",
    probability: 0.4,
    correct: true,
    error: null,
  };
  const baseline = { ...summary(before, 1), outcome: "partial" as const };
  const selectedSummary = summary(selected, 3);
  const different = { ...summary(newer, 2), datasetKey: "different" };
  const html = answerHistoryMarkup(
    selected,
    [selectedSummary],
    new Map([
      [before.id, before],
      [selected.id, selected],
    ]),
    new Map(),
    [selectedSummary, different, baseline],
  );
  assert.match(html, /relative to Run #1/);
  assert.match(html, /Improved · 0.150 Brier/);
  assert.equal(
    compareRuns(before, selected).cases.find((c) => c.questionId === "yes")
      ?.transition,
    "unchanged",
  );
});

test("cached columns cannot authorize a comparison while history or its baseline is unavailable", () => {
  const before = fixture("before"),
    selected = fixture("selected", 0.1);
  const summaries = [summary(before, 1), summary(selected, 2)];
  const loaded = new Map([
    [before.id, before],
    [selected.id, selected],
  ]);
  const display = (status: "pending-history" | "loading" | "error") =>
    answerHistoryMarkup(
      selected,
      summaries,
      loaded,
      new Map(),
      summaries,
      undefined,
      status === "error"
        ? {
            status,
            runId: before.id,
            failure: { target: "baseline", detail: "offline", retryable: true },
          }
        : { status },
    );
  for (const status of ["pending-history", "loading", "error"] as const) {
    const html = display(status);
    assert.match(html, /Within tolerance/);
    assert.doesNotMatch(
      html,
      /Improved|Regressed|Unchanged error|No comparable baseline/,
    );
    assert.match(
      html,
      status === "error"
        ? /Comparison baseline unavailable/
        : /Waiting for the comparison baseline/,
    );
  }
});

test("changing criteria suppresses grid deltas without hiding inspector outcomes", () => {
  const before = fixture("before"),
    next = fixture("next");
  const question = next.suite.questions[1];
  if (question.type !== "noul") throw Error("Expected a Noul");
  question.threshold = 0.05;
  next.results[0].answers.yes = {
    type: "noul",
    probability: 0.1,
    correct: false,
    error: null,
  };
  const html = answerHistoryMarkup(
    next,
    [summary(next, 2), summary(before, 1)],
    new Map([
      [before.id, before],
      [next.id, next],
    ]),
    new Map(),
  );
  assert.match(html, /Changed cases \/ criteria/);
  assert.match(html, /No comparable baseline/);
  assert.equal(
    compareRuns(before, next).cases.find((c) => c.questionId === "yes")
      ?.transition,
    "regressed",
  );
});

test("negligible error changes stay unchanged and answer failures have no delta", () => {
  const before = fixture("before"),
    next = fixture("next", 0.8 + 1e-12);
  next.results[0].answers.yes = {
    type: "noul",
    probability: null,
    correct: null,
    error: "Missing",
  };
  const html = answerHistoryMarkup(
    next,
    [summary(next, 2), summary(before, 1)],
    new Map([
      [before.id, before],
      [next.id, next],
    ]),
    new Map(),
  );
  assert.match(html, /Unchanged error/);
  assert.doesNotMatch(html, /Improved|Regressed/);
  assert.match(html, /Error: Missing[\s\S]*No comparable baseline/);
});
