import assert from "node:assert/strict";
import test from "node:test";
import {
  defaultPrimitiveCaseId,
  friendlyResultLabel,
  primitiveResultsMarkup,
} from "../src/primitive-result-presentation.js";
import { metrics, questionResults } from "../src/questions.js";
import type { Answer, RunView } from "../src/types.js";

function run(type: "choice" | "score"): RunView {
  const question =
    type === "choice"
      ? {
          id: "kind",
          name: "Kind",
          type: "choice" as const,
          instructions: "Classify it",
          criteria: {
            required: "Required",
            mixed_or_unclear: "Mixed or unclear",
          },
        }
      : {
          id: "kind",
          name: "Severity",
          type: "score" as const,
          instructions: "Rate it",
          criteria: ["Low", "Medium", "High"],
        };
  const cases = [
    {
      id: "clear",
      name: "Clear case",
      state: JSON.stringify({ passage: "Clearly required" }),
      expectations: {
        kind: { value: type === "choice" ? "required" : 1, rationale: "Clear" },
      },
    },
    {
      id: "review",
      name: "Review case",
      state: JSON.stringify({ passage: "Ambiguous passage" }),
      expectations: {
        kind: {
          value: type === "choice" ? "mixed_or_unclear" : 1,
          tolerance: type === "score" ? 0.4 : undefined,
          rationale: "Ambiguous",
        },
      },
    },
  ];
  return {
    id: `${type}-run`,
    createdAt: "2026-09-20T00:00:00.000Z",
    status: "complete",
    datasetKey: "dataset",
    suite: { name: "Test", model: "jev", questions: [question], cases },
    results: cases.map((caseItem, index) => {
      const answer: Answer =
        type === "choice"
          ? {
              type: "choice",
              choice: "required",
              probabilities: index
                ? { required: 0.55, mixed_or_unclear: 0.45 }
                : { required: 0.9, mixed_or_unclear: 0.1 },
              confidence: index ? 0.4 : 0.8,
              correct: index === 0,
              error: null,
            }
          : {
              type: "score",
              score: index ? 1.7 : 1.1,
              probabilities: index
                ? { "0": 0, "1": 0.3, "2": 0.7 }
                : { "0": 0.1, "1": 0.7, "2": 0.2 },
              confidence: 0.6,
              correct: index === 0,
              error: null,
            };
      return {
        case: caseItem,
        latencyMs: 10,
        inputTokens: 1,
        outputTokens: 1,
        cost: 0.1,
        error: null,
        answers: { kind: answer },
      };
    }),
  };
}

test("Choice results lead with returned values and select the weakest case", () => {
  const value = run("choice");
  const rows = questionResults(value, "kind");
  assert.equal(defaultPrimitiveCaseId(rows, "choice"), "review");
  const markup = primitiveResultsMarkup(
    value,
    value.suite.questions[0] as Extract<
      (typeof value.suite.questions)[number],
      { type: "choice" }
    >,
    rows,
    metrics(value, "kind"),
    "review",
  );
  assert.match(markup, /Jev returned/);
  assert.match(markup, /Mixed or Unclear/);
  assert.match(markup, /55% selected/);
  assert.match(markup, /Expected-answer support/);
  assert.doesNotMatch(markup, /<th>Confidence<\/th>/);
});

test("Score results expose direction, tolerance, and the worst case", () => {
  const value = run("score");
  const rows = questionResults(value, "kind");
  assert.equal(defaultPrimitiveCaseId(rows, "score"), "review");
  const markup = primitiveResultsMarkup(
    value,
    value.suite.questions[0] as Extract<
      (typeof value.suite.questions)[number],
      { type: "score" }
    >,
    rows,
    metrics(value, "kind"),
    "review",
  );
  assert.match(markup, /0\.70 levels higher than expected/);
  assert.match(markup, /Expected ↔ Jev returned/);
  assert.match(markup, /Allowed range/);
  assert.match(markup, /Structured result/);
});

test("result labels turn stored identifiers into readable labels", () => {
  assert.equal(friendlyResultLabel("mixed_or_unclear"), "Mixed or Unclear");
});
