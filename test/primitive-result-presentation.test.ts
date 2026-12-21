import assert from "node:assert/strict";
import test from "node:test";
import {
  defaultPrimitiveCaseId,
  friendlyResultLabel,
  primitiveResultsMarkup,
} from "../src/primitive-result-presentation.js";
import { metrics, questionResults } from "../src/questions.js";
import {
  savedCaseMarkup,
  inputPreview,
} from "../src/saved-case-presentation.js";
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

test("saved State fields keep their labels and extra JSON in every inspector", () => {
  const saved = run("score");
  saved.suite.stateSchema = [
    {
      key: "text",
      label: "Customer <message>",
      type: "long-text",
      required: true,
      defaultValue: "",
    },
  ];
  const c = saved.suite.cases[0];
  c.state = JSON.stringify({
    extra: { ticket: 7 },
    text: "<help>",
    nested: [false, 0],
    active: false,
    count: 0,
  });
  assert.equal(inputPreview(c), "<help>");
  for (const view of ["diagnosis", "inspector"] as const) {
    const html = savedCaseMarkup(saved, c.state, view);
    assert.match(html, /Customer &lt;message&gt;/);
    assert.match(html, /&lt;help&gt;/);
    assert.match(html, /\{&quot;ticket&quot;:7\}/);
    assert.match(html, /\[false,0\]/);
    assert.match(html, /<dd>false<\/dd>/);
    assert.match(html, /<dd>0<\/dd>/);
    assert.match(
      savedCaseMarkup(saved, "Notes <here>", view),
      /Notes &lt;here&gt;/,
    );
    const long = savedCaseMarkup(
      saved,
      JSON.stringify({ text: "x".repeat(421) }),
      view,
    );
    assert.equal(long.includes("Show full value"), view === "inspector");
  }
});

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
  assert.match(markup, /Confusion counts/);
  assert.match(
    markup,
    /<td>mixed_or_unclear<\/td><td>required<\/td><td>1<\/td>/,
  );
  assert.doesNotMatch(markup, /<th>Confidence<\/th>/);
});

test("Choice summaries count all expected labels and separate pending from unavailable Cases", () => {
  const value = run("choice");
  const question = value.suite.questions[0];
  if (question.type !== "choice") throw Error("unexpected fixture");
  value.results.pop();
  value.suite.cases[1].expectations.kind.value = "required";
  const markup = () =>
    primitiveResultsMarkup(
      value,
      question,
      questionResults(value, "kind"),
      metrics(value, "kind"),
      "clear",
    );
  value.status = "running";
  assert.match(markup(), /1 case pending/);
  assert.match(markup(), /Cases to review<\/dt><dd>0</);
  value.status = "failed";
  assert.match(markup(), /Cases to review<\/dt><dd>1</);
  assert.match(markup(), /Required<\/th><td>2<\/td><td>1<\/td>/);
  assert.doesNotMatch(markup(), /Every classification was decisive/);
});

test("Choice options with matching display names retain their exact labels", () => {
  const value = run("choice");
  const question = value.suite.questions[0];
  if (question.type !== "choice") throw Error("unexpected fixture");
  question.criteria = { self_serve: "A", "self-serve": "B" };
  for (const row of value.results) {
    const answer = row.answers.kind;
    if (answer.type !== "choice") throw Error("unexpected fixture");
    answer.choice = "self_serve";
    answer.probabilities = { self_serve: 0.6, "self-serve": 0.4 };
    row.case.expectations.kind.value = answer.correct
      ? "self_serve"
      : "self-serve";
  }
  const markup = primitiveResultsMarkup(
    value,
    question,
    questionResults(value, "kind"),
    metrics(value, "kind"),
    "review",
  );
  assert.match(
    markup,
    /Jev returned self_serve .*expected answer was self-serve/,
  );
  assert.doesNotMatch(markup, /Self Serve/);
});

test("Choice runner-up labels render as text in the review table", () => {
  const value = run("choice");
  const question = value.suite.questions[0];
  const row = value.results[1];
  const answer = row.answers.kind;
  if (question.type !== "choice" || answer.type !== "choice")
    throw Error("unexpected fixture");
  question.criteria = { required: "Required", "<other>": "Other" };
  answer.probabilities = { required: 0.55, "<other>": 0.45 };
  row.case.expectations.kind.value = "<other>";
  const markup = primitiveResultsMarkup(
    value,
    question,
    questionResults(value, "kind"),
    metrics(value, "kind"),
    "review",
  );
  assert.match(markup, /&lt;other&gt; 45%/);
  assert.doesNotMatch(markup, /<other>/);
});

test("Score diagnosis and miss counts respect the saved verdict at the tolerance boundary", () => {
  const value = run("score");
  const question = value.suite.questions[0];
  if (question.type !== "score") throw Error("unexpected fixture");
  value.suite.cases[0].expectations.kind.tolerance = 0.1;
  const markup = primitiveResultsMarkup(
    value,
    question,
    questionResults(value, "kind"),
    metrics(value, "kind"),
    "clear",
  );
  assert.match(markup, /1.10, within the allowed/);
  assert.match(markup, /1 high · 0 low/);
});

test("Score review puts actual misses ahead of larger errors inside tolerance", () => {
  const value = run("score");
  const question = value.suite.questions[0];
  if (question.type !== "score") throw Error("unexpected fixture");
  const [clear, review] = value.suite.cases;
  clear.expectations.kind.tolerance = 0.05;
  review.expectations.kind.tolerance = 1;
  value.results[0].answers.kind.correct = false;
  value.results[1].answers.kind.correct = true;
  const rows = questionResults(value, "kind");
  assert.equal(defaultPrimitiveCaseId(rows, "score"), "clear");
  const markup = primitiveResultsMarkup(
    value,
    question,
    rows,
    metrics(value, "kind"),
    "clear",
  );
  assert.ok(
    markup.indexOf('data-result-case="clear"') <
      markup.indexOf('data-result-case="review"'),
  );
  assert.match(markup, /Worst miss ↓<\/dt><dd>0\.10 levels/);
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

test("explicit Score and Choice inspections wait for that Case without substituting a different row", () => {
  for (const kind of ["score", "choice"] as const) {
    const value = run(kind);
    const question = value.suite.questions[0];
    if (question.type === "noul") throw Error("unexpected fixture");
    const inspect = () =>
      primitiveResultsMarkup(
        value,
        question,
        questionResults(value, "kind"),
        metrics(value, "kind"),
        "review",
      );
    const later = value.results.pop()!;
    value.status = "running";
    assert.match(
      inspect(),
      /id="primitive-inspector-title">Review case<.*Waiting for this case/,
    );
    assert.doesNotMatch(inspect(), /selected-result-row/);
    value.status = "failed";
    assert.match(inspect(), /This case result is unavailable/);
    value.results.push(later);
    value.status = "complete";
    assert.match(inspect(), /id="primitive-inspector-title">Review case</);
    assert.doesNotMatch(inspect(), /Waiting for this case/);
  }
});
