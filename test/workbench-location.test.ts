import assert from "node:assert/strict";
import test from "node:test";
import {
  readRoute,
  resultsPath,
  selectionPath,
} from "../src/workbench-location.js";
import { seed } from "../src/seed.js";

test("Results links round-trip escaped identities and legacy links in either query order", () => {
  const id = "j +/?";
  const url = new URL(
    resultsPath(id, "a & b", "x=y", "#a/b"),
    "https://example.test",
  );
  assert.deepEqual(readRoute(url), {
    id,
    tab: "results",
    legacy: false,
    runId: "a & b",
    questionId: "x=y",
    traceCase: "#a/b",
  });
  assert.deepEqual(
    readRoute({
      pathname: "/evaluations/a/runs",
      search: "?question=x&trace=y&run=z",
    }),
    {
      id: "a",
      tab: "results",
      legacy: true,
      runId: "z",
      questionId: "x",
      traceCase: "y",
    },
  );
});

test("Run-only links identify the first Primitive and trace links name it explicitly", () => {
  const run = {
    id: "r",
    datasetKey: "d",
    suite: seed,
    status: "complete" as const,
    results: [],
    createdAt: "",
  };
  const selection = {
    evaluationId: "j",
    run,
    selectedQuestionId: seed.questions[0].id,
  };
  const base = "/evaluations/j/results";
  assert.equal(selectionPath(selection, null, false), base);
  assert.equal(selectionPath(selection), base + "?run=r");
  assert.equal(
    selectionPath(selection, "a"),
    base + "?run=r&trace=a&question=" + selection.selectedQuestionId,
  );
  assert.equal(
    selectionPath({ ...selection, selectedQuestionId: "other" }),
    base + "?run=r&question=other",
  );
});
