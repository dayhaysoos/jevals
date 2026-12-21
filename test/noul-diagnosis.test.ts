import { test } from "node:test";
import assert from "node:assert/strict";
import { prepareNoulDiagnosis } from "../src/noul-diagnosis.js";
import type { NoulCaseQuality, NoulRunQuality } from "../src/types.js";

function item(
  id: string,
  probability: number,
  correct = true,
): NoulCaseQuality {
  return {
    caseId: id,
    caseName: id,
    expected: !correct,
    probability,
    correct,
    expectedSupport: correct ? 1 - probability : probability,
    brier: (probability - Number(!correct)) ** 2,
    error: null,
  };
}
function run(
  id: string,
  threshold: number,
  ...cases: NoulCaseQuality[]
): NoulRunQuality {
  return {
    runId: id,
    threshold,
    cases,
    createdAt: "",
    sequence: Number(id),
    datasetKey: "d",
    outcome: "complete",
    accuracy: null,
    meanBrier: null,
  };
}

test("Noul diagnosis uses saved thresholds without rounding scores or changing misses", () => {
  const a = run("1", 0.7, item("a", 0.6));
  const b = run(
    "2",
    0.8,
    item("a", 0.7),
    item("b", 0.699999),
    item("c", 0.799, false),
  );
  const result = prepareNoulDiagnosis([a, b], { runId: "2", caseId: "a" });
  assert.equal(result.previous?.state, "near");
  assert.equal(result.selected?.state, "near");
  assert.equal(result.selected?.cell.brier, 0.7 ** 2);
  assert.equal(result.find("2", "b")?.state, "strong");
  assert.equal(result.nextIssue?.state, "miss");
  assert.equal(result.previousIssue?.run.runId, "1");
});

test("the saved Case set distinguishes missing historical evidence from a pending request", () => {
  const previous = run("1", 0.7, item("a", 0.3));
  const live = run("2", 0.7, item("a", 0.3));
  live.outcome = "running";
  const saved = ["b", "a"].map((id) => ({
    id,
    name: "Case " + id,
    state: id,
    expectations: { q: { value: false, rationale: "Absent" } },
  }));
  const diagnosis = prepareNoulDiagnosis([previous, live], {
    runId: "2",
    caseId: "b",
  });
  const rows = diagnosis.rows(saved, "q");
  assert.deepEqual(
    rows.map((row) => row.caseName),
    ["Case b", "Case a"],
  );
  assert.deepEqual(
    rows[0].cells.map((c) => c.state),
    ["unavailable", "pending"],
  );
  assert.deepEqual(
    rows[1].cells.map((c) => c.state),
    ["strong", "strong"],
  );
  assert.equal(diagnosis.nextIssue, null);
  assert.equal(live.cases.length, 1);
});

test("a missing Case retains the nearest comparable Run and its availability", () => {
  const first = run("1", 0.5, item("a", 0.4));
  const previous = run("2", 0.5);
  const latest = run("3", 0.5, item("a", 0.7, false));
  const quality = [first, previous, latest];
  const inspect = (runId: string) =>
    prepareNoulDiagnosis(quality, { runId, caseId: "a" }).previous;
  assert.equal(inspect("1"), null);
  previous.outcome = "failed";
  assert.equal(inspect("3")?.run, previous);
  assert.equal(inspect("3")?.state, "unavailable");
  previous.outcome = "running";
  assert.equal(inspect("3")?.state, "pending");
});

test("issue navigation skips unavailable answers, wraps in Run order and never points to itself", () => {
  const missing = { ...item("bad", 0.45), error: "no answer" };
  const a = run("1", 0.5, item("a", 0.4), missing, item("b", 0.1));
  const b = run("2", 0.5, item("b", 0.1, false));
  const selection = { runId: "1", caseId: "a" };
  const single = prepareNoulDiagnosis([a], selection);
  assert.equal(single.find("1", "bad")?.state, "unavailable");
  assert.equal(single.nextIssue, null);
  assert.equal(single.previousIssue, null);
  const pair = prepareNoulDiagnosis([a, b], selection);
  assert.equal(pair.previousIssue?.run.runId, "2");
  assert.equal(pair.nextIssue?.run.runId, "2");
  const strong = prepareNoulDiagnosis([a, b], { runId: "1", caseId: "b" });
  assert.equal(strong.previousIssue, null);
  assert.equal(strong.nextIssue?.cell.caseId, "a");
});
