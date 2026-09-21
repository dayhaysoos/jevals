import { test } from "node:test";
import assert from "node:assert/strict";
import { metrics } from "../src/questions.js";
import { seed } from "../src/seed.js";
import {
  RunHistoryWorkflow,
  type RunHistoryReadAdapter,
} from "../src/run-history-workflow.js";
import type {
  NoulQualityHistory,
  RunHistoryPage,
  RunSummary,
  RunView,
} from "../src/types.js";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function run(id: string, sequence: number, datasetKey = "same"): RunView {
  return {
    id,
    evaluationId: "evaluation",
    createdAt: new Date(2026, 0, 1, 0, 0, sequence).toISOString(),
    datasetKey,
    status: "complete",
    suite: structuredClone(seed),
    results: [],
  };
}

function summary(
  id: string,
  sequence: number,
  datasetKey = "same",
): RunSummary {
  const view = run(id, sequence, datasetKey);
  const value = metrics(view);
  return {
    id,
    evaluationId: "evaluation",
    name: id,
    model: view.suite.model,
    createdAt: view.createdAt,
    status: view.status,
    outcome: "complete",
    datasetKey,
    sequence,
    definition: { membership: "same", questions: {} },
    questions: view.suite.questions.map(({ id, name, type }) => ({
      id,
      name,
      type,
    })),
    metrics: value,
    questionMetrics: { judgment: value },
  };
}

function quality(runId: string): NoulQualityHistory {
  return {
    question: { id: "judgment", name: "Judgment", type: "noul" },
    datasetKey: "same",
    runs: [
      {
        runId,
        sequence: 1,
        createdAt: "",
        datasetKey: "same",
        outcome: "complete",
        threshold: 0.5,
        accuracy: 1,
        meanBrier: 0.01,
        cases: [],
      },
    ],
  };
}

function fixture() {
  const pages: RunHistoryPage[] = [];
  const views = new Map<string, RunView>();
  const qualityReads: NoulQualityHistory[] = [];
  const adapter: RunHistoryReadAdapter = {
    async historyPage() {
      return pages.shift() ?? { runs: [], nextCursor: null };
    },
    async runView(_evaluationId, runId) {
      const value = views.get(runId);
      if (!value) throw Error(`Missing ${runId}`);
      return structuredClone(value);
    },
    async noulQuality() {
      const value = qualityReads.shift();
      if (!value) throw Error("Missing quality");
      return structuredClone(value);
    },
  };
  return {
    adapter,
    pages,
    views,
    qualityReads,
    workflow: new RunHistoryWorkflow(adapter),
  };
}

async function settle() {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

test("complete history loads before baseline and Noul evidence", async () => {
  const f = fixture();
  f.pages.push({ runs: [summary("old", 1)], nextCursor: null });
  f.views.set("old", run("old", 1));
  f.qualityReads.push(quality("selected"));
  f.workflow.open({
    evaluationId: "evaluation",
    runs: [summary("selected", 2)],
    cursor: 2,
    run: run("selected", 2),
    selectedQuestionId: "judgment",
  });
  assert.equal(f.workflow.snapshot().baseline.status, "pending-history");
  await settle();
  const state = f.workflow.snapshot();
  assert.deepEqual(
    state.runs.map((item) => item.id),
    ["old", "selected"],
  );
  assert.equal(state.historyStatus, "ready");
  assert.equal(state.baseline.status, "ready");
  assert.equal(state.noulQuality.status, "ready");
});

test("history failure is terminal until explicit retry", async () => {
  const f = fixture();
  let attempts = 0;
  f.adapter.historyPage = async () => {
    attempts++;
    if (attempts === 1) throw Error("offline");
    return { runs: [], nextCursor: null };
  };
  f.qualityReads.push(quality("selected"));
  f.workflow.open({
    evaluationId: "evaluation",
    runs: [summary("selected", 1)],
    cursor: 1,
    run: run("selected", 1),
  });
  await settle();
  assert.equal(attempts, 1);
  assert.equal(f.workflow.snapshot().historyStatus, "error");
  assert.deepEqual(f.workflow.snapshot().failures, [
    { target: "history", detail: "offline", retryable: true },
  ]);
  await settle();
  assert.equal(attempts, 1);
  await f.workflow.send({ type: "retry", target: "history" });
  assert.equal(attempts, 2);
  assert.equal(f.workflow.snapshot().historyStatus, "ready");
});

test("newer Run selection wins and keeps the current Run visible while pending", async () => {
  const f = fixture();
  const older = deferred<RunView>();
  f.adapter.runView = async (_evaluationId, runId) => {
    if (runId === "older") return older.promise;
    return run(runId, runId === "newer" ? 3 : 1);
  };
  f.qualityReads.push(quality("current"), quality("newer"));
  f.workflow.open({
    evaluationId: "evaluation",
    runs: [summary("current", 1), summary("older", 2), summary("newer", 3)],
    cursor: null,
    run: run("current", 1),
  });
  await settle();
  const first = f.workflow.send({ type: "select-run", runId: "older" });
  assert.equal(f.workflow.snapshot().run?.id, "current");
  assert.equal(f.workflow.snapshot().pendingRunId, "older");
  const second = await f.workflow.send({ type: "select-run", runId: "newer" });
  older.resolve(run("older", 2));
  assert.equal((await first).status, "ignored");
  assert.equal(second.status, "committed");
  assert.equal(f.workflow.snapshot().run?.id, "newer");
});

test("opening another Jeval makes late evidence inert", async () => {
  const f = fixture();
  const pending = deferred<NoulQualityHistory>();
  f.adapter.noulQuality = async () => pending.promise;
  f.workflow.open({
    evaluationId: "first",
    runs: [summary("first", 1)],
    cursor: null,
    run: run("first", 1),
  });
  f.workflow.open({
    evaluationId: "second",
    runs: [],
    cursor: null,
    run: null,
  });
  pending.resolve(quality("first"));
  await settle();
  assert.equal(f.workflow.snapshot().evaluationId, "second");
  assert.equal(f.workflow.snapshot().noulQuality.status, "idle");
});

test("Question and Run intents clear Case evidence by rule", async () => {
  const f = fixture();
  const selected = run("selected", 2);
  selected.suite.questions.push({
    id: "score",
    name: "Score",
    type: "score",
    instructions: "Score it",
    criteria: ["No", "Yes"],
  });
  f.views.set("other", run("other", 1));
  f.qualityReads.push(quality("selected"));
  f.workflow.open({
    evaluationId: "evaluation",
    runs: [summary("other", 1), summary("selected", 2)],
    cursor: null,
    run: selected,
  });
  await settle();
  await f.workflow.send({
    type: "select-case",
    runId: "selected",
    caseId: "case",
  });
  assert.equal(f.workflow.snapshot().selectedCase?.caseId, "case");
  await f.workflow.send({ type: "select-question", questionId: "score" });
  assert.equal(f.workflow.snapshot().selectedCase, null);
  assert.equal(f.workflow.snapshot().noulQuality.status, "idle");
  await f.workflow.send({ type: "select-run", runId: "other" });
  assert.equal(f.workflow.snapshot().selectedCase, null);
});

test("refresh preserves expanded history only when the new head overlaps", async () => {
  const f = fixture();
  f.pages.push({ runs: [summary("one", 1)], nextCursor: null });
  f.views.set("three", run("three", 3));
  f.qualityReads.push(quality("three"), quality("three"));
  f.workflow.open({
    evaluationId: "evaluation",
    runs: [summary("three", 3), summary("two", 2)],
    cursor: 2,
    run: run("three", 3),
  });
  await settle();
  f.pages.push({
    runs: [summary("four", 4), summary("three", 3)],
    nextCursor: 3,
  });
  await f.workflow.send({ type: "refresh" });
  assert.deepEqual(
    f.workflow.snapshot().runs.map((item) => item.id),
    ["one", "two", "three", "four"],
  );
  assert.equal(f.workflow.snapshot().cursor, null);
  const olderPage = deferred<RunHistoryPage>();
  let refreshReads = 0;
  f.adapter.historyPage = async () => {
    refreshReads++;
    if (refreshReads === 1)
      return {
        runs: [summary("thirty", 30), summary("twenty-nine", 29)],
        nextCursor: 29,
      };
    return olderPage.promise;
  };
  f.views.set("three", run("three", 3));
  await f.workflow.send({ type: "refresh" });
  assert.deepEqual(
    f.workflow.snapshot().runs.map((item) => item.id),
    ["twenty-nine", "thirty"],
  );
  assert.equal(f.workflow.snapshot().cursor, 29);
  await f.workflow.send({ type: "close" });
  olderPage.resolve({ runs: [], nextCursor: null });
});

test("a newer Run selection cancels an older polling refresh", async () => {
  const f = fixture();
  const refreshedHead = deferred<RunHistoryPage>();
  f.adapter.historyPage = async () => refreshedHead.promise;
  f.views.set("current", run("current", 1));
  f.views.set("selected", run("selected", 2));
  f.qualityReads.push(quality("current"), quality("selected"));
  f.workflow.open({
    evaluationId: "evaluation",
    runs: [summary("current", 1), summary("selected", 2)],
    cursor: null,
    run: run("current", 1),
  });
  await settle();
  const refreshing = f.workflow.send({ type: "refresh" });
  await settle();
  const selecting = await f.workflow.send({
    type: "select-run",
    runId: "selected",
  });
  refreshedHead.resolve({
    runs: [summary("current", 1), summary("selected", 2)],
    nextCursor: null,
  });
  assert.equal((await refreshing).status, "ignored");
  assert.equal(selecting.status, "committed");
  assert.equal(f.workflow.snapshot().run?.id, "selected");
});

test("refresh classifies selected Run failure without discarding valid history", async () => {
  const f = fixture();
  f.pages.push({ runs: [summary("current", 1)], nextCursor: null });
  f.qualityReads.push(
    quality("current"),
    quality("current"),
    quality("current"),
  );
  f.adapter.runView = async () => {
    throw Error("run unavailable");
  };
  f.workflow.open({
    evaluationId: "evaluation",
    runs: [summary("current", 1)],
    cursor: null,
    run: run("current", 1),
  });
  await settle();
  const refreshed = await f.workflow.send({ type: "refresh" });
  assert.equal(refreshed.status, "failed");
  assert.equal(f.workflow.snapshot().historyStatus, "ready");
  assert.equal(f.workflow.snapshot().run?.id, "current");
  assert.deepEqual(f.workflow.snapshot().failures, [
    { target: "run", detail: "run unavailable", retryable: true },
  ]);
  f.pages.push({ runs: [summary("current", 1)], nextCursor: null });
  f.adapter.runView = async () => run("current", 1);
  const retried = await f.workflow.send({ type: "retry", target: "run" });
  assert.equal(retried.status, "committed");
  assert.equal(f.workflow.snapshot().failures.length, 0);
});

test("published snapshots are stable and deeply frozen", async () => {
  const f = fixture();
  f.qualityReads.push(quality("current"));
  f.workflow.open({
    evaluationId: "evaluation",
    runs: [summary("current", 1)],
    cursor: null,
    run: run("current", 1),
  });
  await settle();
  const snapshot = f.workflow.snapshot();
  assert.equal(snapshot, f.workflow.snapshot());
  assert.equal(Object.isFrozen(snapshot), true);
  assert.equal(Object.isFrozen(snapshot.runs), true);
  assert.equal(Object.isFrozen(snapshot.run?.suite), true);
  assert.throws(() => snapshot.runs.push(summary("injected", 2)));
  assert.deepEqual(
    f.workflow.snapshot().runs.map((item) => item.id),
    ["current"],
  );
});

test("a failed head refresh can retry after complete history was loaded", async () => {
  const f = fixture();
  let historyReads = 0;
  f.adapter.historyPage = async () => {
    historyReads++;
    if (historyReads === 1) throw Error("head unavailable");
    return { runs: [summary("current", 1)], nextCursor: null };
  };
  f.views.set("current", run("current", 1));
  f.qualityReads.push(
    quality("current"),
    quality("current"),
    quality("current"),
  );
  f.workflow.open({
    evaluationId: "evaluation",
    runs: [summary("current", 1)],
    cursor: null,
    run: run("current", 1),
  });
  await settle();
  const failed = await f.workflow.send({ type: "refresh" });
  assert.equal(failed.status, "failed");
  assert.equal(f.workflow.snapshot().historyStatus, "error");
  const retried = await f.workflow.send({ type: "retry", target: "history" });
  assert.equal(retried.status, "committed");
  assert.equal(historyReads, 2);
  assert.equal(f.workflow.snapshot().historyStatus, "ready");
});

test("refresh selects the newest Run when an empty history becomes populated", async () => {
  const f = fixture();
  f.pages.push({
    runs: [summary("newer", 2), summary("older", 1)],
    nextCursor: null,
  });
  f.views.set("newer", run("newer", 2));
  f.qualityReads.push(quality("newer"));
  f.workflow.open({
    evaluationId: "evaluation",
    runs: [],
    cursor: null,
    run: null,
  });
  const refreshed = await f.workflow.send({ type: "refresh" });
  assert.equal(refreshed.status, "committed");
  assert.equal(f.workflow.snapshot().run?.id, "newer");
  assert.equal(f.workflow.snapshot().selectedQuestionId, "judgment");
});

test("a failed refresh cancels older pagination before it can restore ready history", async () => {
  const f = fixture();
  const olderPage = deferred<RunHistoryPage>();
  let historyReads = 0;
  f.adapter.historyPage = async () => {
    historyReads++;
    if (historyReads === 1) return olderPage.promise;
    throw Error("head unavailable");
  };
  f.views.set("current", run("current", 2));
  f.qualityReads.push(quality("current"));
  f.workflow.open({
    evaluationId: "evaluation",
    runs: [summary("current", 2)],
    cursor: 2,
    run: run("current", 2),
  });
  await settle();
  const refreshed = await f.workflow.send({ type: "refresh" });
  assert.equal(refreshed.status, "failed");
  olderPage.resolve({ runs: [summary("older", 1)], nextCursor: null });
  await settle();
  assert.equal(f.workflow.snapshot().historyStatus, "error");
  assert.deepEqual(f.workflow.snapshot().failures, [
    { target: "history", detail: "head unavailable", retryable: true },
  ]);
});

test("a failed comparison baseline can be retried explicitly", async () => {
  const f = fixture();
  let baselineReads = 0;
  f.adapter.runView = async (_evaluationId, runId) => {
    baselineReads++;
    if (baselineReads === 1) throw Error("baseline unavailable");
    return run(runId, 1);
  };
  f.qualityReads.push(quality("current"));
  f.workflow.open({
    evaluationId: "evaluation",
    runs: [summary("older", 1), summary("current", 2)],
    cursor: null,
    run: run("current", 2),
  });
  await settle();
  assert.equal(f.workflow.snapshot().baseline.status, "error");
  const retried = await f.workflow.send({
    type: "retry",
    target: "baseline",
  });
  assert.equal(retried.status, "committed");
  assert.equal(f.workflow.snapshot().baseline.status, "ready");
  assert.equal(baselineReads, 2);
});

test("suspending cancels reads while retaining Run and Question selection", async () => {
  const f = fixture();
  const pendingQuality = deferred<NoulQualityHistory>();
  f.adapter.noulQuality = async () => pendingQuality.promise;
  f.workflow.open({
    evaluationId: "evaluation",
    runs: [summary("current", 1)],
    cursor: null,
    run: run("current", 1),
    selectedQuestionId: "judgment",
  });
  const suspended = await f.workflow.send({ type: "suspend" });
  assert.equal(suspended.snapshot.run?.id, "current");
  assert.equal(suspended.snapshot.selectedQuestionId, "judgment");
  assert.equal(suspended.snapshot.noulQuality.status, "idle");
  pendingQuality.resolve(quality("current"));
  await settle();
  assert.equal(f.workflow.snapshot().noulQuality.status, "idle");
});
