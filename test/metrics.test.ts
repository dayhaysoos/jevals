import { test } from "node:test";
import assert from "node:assert/strict";
import type { Run, Result, RunSummary } from "../src/types.js";
import { metrics } from "../src/questions.js";
import { latestResultMarkup } from "../src/question-presentation.js";
import {
  primitiveMetrics,
  metricTitle,
  comparePrimitiveMetrics,
  metricChangeClass,
} from "../src/primitive-metrics.js";

test("Primitive measurements share labels, improvement direction and preserve measured zeros", () => {
  const before = {
    values: { accuracy: 0, brier: 0.3, meanAbsoluteError: 0.6 },
    caseIds: new Set(["a", "b"]),
  };
  const after = {
    values: { accuracy: 0.25, brier: 0, meanAbsoluteError: 0 },
    caseIds: new Set(["b", "a"]),
  };
  for (const [type, title, error, initial] of [
    ["noul", "Accuracy", "Brier error", 0.3],
    ["choice", "Accuracy", "Multiclass Brier", 0.3],
    ["score", "Pass rate", "Mean absolute error", 0.6],
  ] as const) {
    const measurement = primitiveMetrics(type, before.values);
    const comparison = comparePrimitiveMetrics(type, before, after);
    assert.equal(metricTitle(measurement.primaryLabel), title);
    assert.equal(comparison.primaryLabel, title);
    assert.equal(comparison.secondaryLabel, error);
    assert.equal(comparison.primaryBefore, 0);
    assert.equal(comparison.secondaryBefore, initial);
    assert.equal(comparison.secondaryAfter, 0);
    assert.equal(comparison.primaryDelta, 0.25);
    assert.equal(comparison.secondaryDelta, -initial);
    const added = comparePrimitiveMetrics(type, null, after);
    assert.equal(added.primaryDelta, null);
    assert.equal(added.secondaryDelta, null);
    const reversed = comparePrimitiveMetrics(type, after, before);
    for (const measure of ["primary", "secondary"] as const) {
      const key = measure === "primary" ? "primaryDelta" : "secondaryDelta";
      assert.equal(metricChangeClass(measure, comparison[key]), "good");
      assert.equal(metricChangeClass(measure, reversed[key]), "bad");
      assert.equal(metricChangeClass(measure, 0), "");
      assert.equal(metricChangeClass(measure, null), "");
    }
  }
});
const c = {
  id: "a",
  name: "A",
  state: "x",
  expectations: { judgment: { value: true, rationale: "known" } },
};
function run(results: Result[]): Run {
  return {
    id: "r",
    createdAt: "",
    datasetKey: "",
    status: "complete",
    suite: {
      name: "x",
      questions: [
        {
          id: "judgment",
          name: "Judgment",
          type: "noul",
          instructions: "x",
          yes: "",
          no: "",
          threshold: 0.5,
        },
      ],
      model: "x",
      cases: [c],
    },
    results,
  };
}
const result: Result = {
  case: c,
  answers: {
    judgment: { type: "noul", probability: 0.8, correct: true, error: null },
  },
  latencyMs: 10,
  request: {},
  response: {},
  error: null,
  inputTokens: 20,
  outputTokens: 3,
  cost: 0.00001,
};
test("Home selects a metric only when the saved Run had one Primitive", () => {
  const noul = { ...metrics(run([result])), accuracy: 0 };
  const score = { ...noul, type: "score" as const, accuracy: 1 };
  const latest = {
    id: "r",
    status: "complete" as const,
    outcome: "complete" as const,
    createdAt: "",
    metrics: score,
  };
  const show = (questionMetrics: RunSummary["questionMetrics"]) =>
    latestResultMarkup({ ...latest, questionMetrics });
  assert.equal(show({ score }), "100% pass rate");
  assert.equal(show({ noul }), "0% accuracy");
  assert.match(show({ score, noul }), /Complete.*View primitives/);
  assert.doesNotMatch(show({ score, noul }), /100%/);
  assert.equal(latestResultMarkup(null), "Not run yet");
});

test("Brier error measures probability correctness rather than confidence", () => {
  assert.ok(Math.abs(metrics(run([result])).brier! - 0.04) < 1e-10);
  assert.equal(metrics(run([result])).accuracy, 1);
  assert.equal(
    metrics(
      run([
        {
          ...result,
          answers: {
            judgment: {
              type: "noul",
              probability: 0.2,
              correct: false,
              error: null,
            },
          },
        },
      ]),
    ).falseNegative,
    1,
  );
});
test("failed requests never masquerade as perfect accuracy or free cost", () => {
  const m = metrics(
    run([
      {
        ...result,
        answers: {
          judgment: {
            type: "noul",
            probability: null,
            correct: null,
            error: "timeout",
          },
        },
        error: "timeout",
        cost: null,
      },
    ]),
  );
  assert.equal(m.accuracy, null);
  assert.equal(m.cost, null);
  assert.equal(m.brier, null);
});
