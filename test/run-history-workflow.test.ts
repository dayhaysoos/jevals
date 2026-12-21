import { test } from "node:test";
import assert from "node:assert/strict";
import { metrics } from "../src/questions.js";
import { seed } from "../src/seed.js";
import { ResultsView } from "../src/results-view.js";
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

test("selecting a Run during refresh keeps older pages and baseline loading", async () => {
  const f = fixture();
  const older = deferred<RunHistoryPage>();
  const refresh = deferred<RunHistoryPage>();
  f.adapter.historyPage = async (_, cursor) =>
    cursor === undefined ? refresh.promise : older.promise;
  f.views.set("old", run("old", 1));
  f.views.set("second", run("second", 2));
  f.views.set("latest", run("latest", 3));
  f.qualityReads.push(quality("second"));
  const head = [summary("latest", 3), summary("second", 2)];
  f.workflow.open({
    evaluationId: "evaluation",
    runs: head,
    cursor: 2,
    run: run("latest", 3),
  });
  const polling = f.workflow.send({ type: "refresh" });
  await f.workflow.send({ type: "select-run", runId: "second" });
  refresh.resolve({ runs: head, nextCursor: 2 });
  await polling;
  older.resolve({ runs: [summary("old", 1)], nextCursor: null });
  await settle();
  const state = f.workflow.snapshot();
  assert.equal(state.run?.id, "second");
  assert.equal(state.historyStatus, "ready");
  assert.equal(state.baseline.status, "ready");
  assert.equal(state.baseline.run.id, "old");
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

test("polling keeps slow evidence for unchanged Runs and refreshes the dataset when a Run arrives", async () => {
  const f = fixture();
  const rows = [summary("older", 1), summary("current", 2)];
  const older = deferred<RunView>(),
    qualityRead = deferred<NoulQualityHistory>();
  let baselines = 0,
    qualities = 0;
  f.adapter.runView = async (_, id) => {
    if (id === "current") return run("current", 2);
    baselines++;
    return older.promise;
  };
  f.adapter.noulQuality = async () =>
    ++qualities === 1 ? qualityRead.promise : quality("new");
  f.workflow.open({
    evaluationId: "evaluation",
    runs: rows,
    cursor: null,
    run: run("current", 2),
  });
  const head = {
    id: "evaluation",
    latestRun: rows[1],
    name: "Current",
    revision: 1,
    updatedAt: "",
    caseCount: 0,
    questionCount: 0,
    questionTypes: [],
  };
  assert.equal(f.workflow.needsRefresh([head]), false);
  for (let i = 0; i < 2; i++) {
    f.pages.push({ runs: rows, nextCursor: null });
    await f.workflow.send({ type: "refresh" });
  }
  assert.deepEqual([baselines, qualities], [1, 1]);
  older.resolve(run("older", 1));
  qualityRead.resolve(quality("current"));
  await settle();
  assert.equal(f.workflow.snapshot().baseline.status, "ready");
  assert.equal(f.workflow.snapshot().noulQuality.status, "ready");
  const latestRun = summary("new", 3);
  assert.equal(f.workflow.needsRefresh([{ ...head, latestRun }]), true);
  f.pages.push({ runs: [...rows, latestRun], nextCursor: null });
  await f.workflow.send({ type: "refresh" });
  await settle();
  assert.deepEqual([baselines, qualities], [1, 2]);
});

test("refreshing the displayed Run cannot dismiss Retry for a different failed selection", async () => {
  const f = fixture();
  const rows = [summary("older", 1, "other"), summary("current", 2)];
  f.qualityReads.push(quality("current"), quality("older"));
  f.workflow.open({
    evaluationId: "evaluation",
    runs: rows,
    cursor: null,
    run: run("current", 2),
  });
  await f.workflow.send({ type: "select-run", runId: "older" });
  for (const success of [false, true]) {
    if (success) f.views.set("current", run("current", 2));
    f.pages.push({ runs: rows, nextCursor: null });
    const result = await f.workflow.send({ type: "refresh" });
    assert.equal(result.status, success ? "committed" : "failed");
    assert.equal(
      f.workflow.snapshot().failures.find((x) => x.target === "run")?.detail,
      "Missing older",
    );
  }
  f.views.set("older", run("older", 1, "other"));
  const retried = await f.workflow.send({ type: "retry", target: "run" });
  assert.equal(retried.selection?.runId, "older");
  assert.equal(retried.snapshot.run?.id, "older");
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
  assert.equal(retried.selection, undefined);
  assert.equal(f.workflow.snapshot().failures.length, 0);
});

test("retry resumes an explicit answer selection, with no navigation on failure", async () => {
  const f = fixture();
  const current = run("current", 1);
  f.workflow.open({
    evaluationId: "evaluation",
    cursor: null,
    runs: [summary("current", 1)],
    run: current,
  });
  const intent = {
    type: "inspect-answer",
    runId: current.id,
    questionId: "judgment",
    caseId: current.suite.cases[0].id,
  } as const;
  const failed = await f.workflow.send(intent);
  assert.equal(failed.status, "failed");
  assert.equal(failed.selection, undefined);
  assert.equal(failed.snapshot.selectedCase, null);
  f.views.set(current.id, current);
  const retry = await f.workflow.send({ type: "retry", target: "run" });
  assert.deepEqual(retry.selection, intent);
  assert.equal(retry.snapshot.selectedCase?.caseId, intent.caseId);
  assert.equal(
    (await f.workflow.send({ type: "retry", target: "run" })).status,
    "ignored",
  );
});

test("Results restore scroll only in the same Jeval, dataset and Primitive", () => {
  const f = fixture();
  const view = new ResultsView(() => {});
  const first = {
    ...f.workflow.snapshot(),
    evaluationId: "a",
    run: run("1", 1),
    selectedQuestionId: "p",
  };
  const next = { ...first, run: run("2", 2) };
  view.beforeRender(first);
  view.beforeRender(next, 120);
  assert.equal(view.restore(next).left, 120);
  view.beforeRender(next);
  assert.equal(view.restore(next).left, 120);
  for (const other of [
    { ...next, evaluationId: "b" },
    { ...next, selectedQuestionId: "q" },
    { ...next, run: run("3", 3, "different") },
  ]) {
    view.beforeRender(next);
    view.beforeRender(other, 120);
    assert.equal(view.restore(other).left, 0);
  }
});

test("later answers cannot move automatic inspection and an explicit Case always wins", () => {
  const view = new ResultsView(() => {});
  const history = {
    ...fixture().workflow.snapshot(),
    evaluationId: "a",
    run: run("1", 1),
    selectedQuestionId: "score",
  };
  view.beforeRender(history);
  assert.equal(
    view.reviewCase(undefined, () => null),
    null,
  );
  assert.equal(
    view.reviewCase(undefined, () => "a"),
    "a",
  );
  view.beforeRender(history);
  assert.equal(
    view.reviewCase(undefined, () => "b"),
    "a",
  );
  assert.equal(
    view.reviewCase("c", () => "b"),
    "c",
  );
  view.beforeRender({ ...history, run: run("2", 2) });
  assert.equal(
    view.reviewCase(undefined, () => "b"),
    "b",
  );
  view.beforeRender({
    ...history,
    run: run("2", 2),
    selectedQuestionId: "choice",
  });
  assert.equal(
    view.reviewCase(undefined, () => "d"),
    "d",
  );
});

test("shared inputs and technical details survive remounts only for the same Run", () => {
  const view = new ResultsView(() => {});
  const history = {
    ...fixture().workflow.snapshot(),
    evaluationId: "a",
    run: run("1", 1),
  };
  const measured = {
    focusedOpen: true,
    left: 0,
    top: 0,
    openInputs: new Set(["b"]),
    technicalOpen: true,
  };
  view.beforeRender(history);
  view.beforeRender(history, undefined, measured);
  view.beforeRender(history);
  assert.ok(view.panelPosition.openInputs.has("b"));
  assert.equal(view.panelPosition.technicalOpen, true);
  view.beforeRender({ ...history, run: run("2", 2) }, undefined, measured);
  assert.equal(view.panelPosition.openInputs.size, 0);
  assert.equal(view.panelPosition.technicalOpen, false);
});

test("the history table stays open across Runs only in the current Jeval", () => {
  const view = new ResultsView(() => {});
  const first = {
    ...fixture().workflow.snapshot(),
    evaluationId: "a",
    run: run("1", 1),
  };
  const table = { focusedOpen: false, historyOpen: true, left: 0, top: 0 };
  view.beforeRender(first);
  view.beforeRender({ ...first, run: run("2", 2) }, undefined, table);
  assert.equal(view.panelPosition.historyOpen, true);
  view.beforeRender({ ...first, evaluationId: "b" }, undefined, table);
  assert.equal(view.panelPosition.historyOpen, false);
});

test("a deliberate focus move replaces the selection target through a delayed redraw", () => {
  const view = new ResultsView(() => {});
  const history = {
    ...fixture().workflow.snapshot(),
    evaluationId: "a",
    run: run("1", 1),
  };
  const pending = view.beginSelection();
  view.focusMoved("#resource-metric");
  pending.commit(history, "#all-results-run");
  view.beforeRender(history);
  assert.equal(
    view.restore({ ...history, baseline: { status: "loading" } }).selector,
    "#resource-metric",
  );
  view.focusMoved(".history-data > summary");
  assert.equal(view.restore(history).selector, ".history-data > summary");
  assert.equal(view.restore(history).selector, undefined);
});

test("Results focus belongs to the latest committed selection until evidence settles", () => {
  const f = fixture();
  let updates = 0;
  const view = new ResultsView(() => {
    updates++;
  });
  const history = {
    ...f.workflow.snapshot(),
    evaluationId: "a",
    run: run("1", 1),
  };
  const first = view.beginSelection();
  const next = view.beginSelection();
  view.changed();
  assert.equal(first.commit(history, "old"), false);
  first.cancel();
  assert.equal(updates, 0);
  assert.equal(next.commit(history, "new"), true);
  view.beforeRender(history);
  assert.equal(
    view.restore({ ...history, baseline: { status: "loading" } }).selector,
    "new",
  );
  assert.equal(view.restore(history).selector, "new");
  assert.equal(view.restore(history).selector, undefined);
  const failed = view.beginSelection();
  view.changed();
  view.changed();
  failed.cancel();
  assert.equal(updates, 1);
  const stale = view.beginSelection();
  view.navigate();
  assert.equal(stale.commit(history, "stale"), false);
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

test("selecting another Run during a failed history retry leaves Retry usable", async () => {
  const f = fixture();
  const retry = deferred<RunHistoryPage>();
  const runs = [summary("older", 1), summary("latest", 2)];
  let reads = 0;
  f.adapter.historyPage = async () => {
    if (++reads === 1) throw Error("offline");
    if (reads === 2) return retry.promise;
    return { runs, nextCursor: null };
  };
  f.views.set("latest", run("latest", 2));
  f.views.set("older", run("older", 1));
  f.qualityReads.push(quality("latest"), quality("older"));
  f.workflow.open({
    evaluationId: "evaluation",
    runs,
    cursor: null,
    run: run("latest", 2),
  });
  await settle();
  const action = { type: "retry", target: "history" } as const;
  await f.workflow.send({ type: "refresh" });
  const interrupted = f.workflow.send(action);
  await f.workflow.send({ type: "select-run", runId: "older" });
  retry.resolve({ runs, nextCursor: null });
  assert.equal((await interrupted).status, "ignored");
  assert.equal(f.workflow.snapshot().historyStatus, "error");
  assert.equal((await f.workflow.send(action)).status, "committed");
  assert.equal(f.workflow.snapshot().historyStatus, "ready");
  assert.equal(f.workflow.snapshot().run?.id, "older");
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

test("the grid and inspector wait for one explicit baseline retry, even across a poll", async () => {
  const f = fixture();
  const reads: string[] = [];
  const runs = [summary("older", 1), summary("current", 2)];
  f.adapter.runView = async (_, id) => {
    if (id === "current") return run(id, 2);
    reads.push(id);
    if (reads.length === 1) throw Error("try again");
    return run(id, 1);
  };
  f.qualityReads.push(quality("current"), quality("current"));
  f.workflow.open({
    evaluationId: "evaluation",
    runs,
    cursor: null,
    run: run("current", 2),
  });
  await settle();
  f.workflow.grid.show(true);
  await settle();
  assert.deepEqual(reads, ["older"]);
  assert.ok(f.workflow.grid.snapshot().errors.has("older"));
  f.pages.push({ runs, nextCursor: null });
  await f.workflow.send({ type: "refresh" });
  await settle();
  assert.deepEqual(reads, ["older"]);
  assert.equal(f.workflow.snapshot().baseline.status, "error");
  f.workflow.grid.retry("older");
  await settle();
  assert.equal(f.workflow.snapshot().baseline.status, "ready");
  assert.equal(f.workflow.grid.snapshot().loaded.get("older")?.id, "older");
  assert.equal(f.workflow.grid.snapshot().errors.size, 0);
  assert.deepEqual(reads, ["older", "older"]);
});

test("a visible grid leaves the baseline read to history during pagination", async () => {
  const f = fixture(),
    page = deferred<RunHistoryPage>();
  f.adapter.historyPage = () => page.promise;
  let reads = 0;
  f.adapter.runView = async (_, id) => {
    reads++;
    return run(id, 1);
  };
  f.qualityReads.push(quality("current"));
  f.workflow.open({
    evaluationId: "evaluation",
    runs: [summary("older", 1), summary("current", 2)],
    cursor: 1,
    run: run("current", 2),
  });
  f.workflow.grid.show(true);
  await settle();
  assert.equal(reads, 0);
  page.resolve({ runs: [], nextCursor: null });
  await settle();
  assert.equal(reads, 1);
  assert.equal(f.workflow.snapshot().baseline.status, "ready");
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

test("suspended history keeps a selected Run without keeping its activity alive", async () => {
  const { workflow } = fixture();
  for (const detail of [true, false]) {
    const row = summary("active", 1),
      selected = run("active", 1);
    if (detail) selected.status = "running";
    else row.status = "running";
    workflow.open({
      evaluationId: "evaluation",
      runs: [row],
      cursor: null,
      run: selected,
    });
    assert.equal(workflow.runningEvaluationId, "evaluation");
    await workflow.send({ type: "suspend" });
    assert.equal(workflow.runningEvaluationId, null);
    assert.equal(workflow.snapshot().run?.id, "active");
  }
});

test("Results resume only this Jeval's Primitive and explicit links take precedence", async () => {
  const { workflow } = fixture();
  const value = run("one", 1);
  const first = value.suite.questions[0];
  value.suite.questions.push({ ...first, id: "shared" });
  const initial = { evaluationId: "a", runs: [], cursor: null, run: value };
  workflow.open({ ...initial, selectedQuestionId: "shared" });
  await workflow.send({ type: "suspend" });
  workflow.open({ ...initial, resumeSelection: true });
  assert.equal(workflow.snapshot().selectedQuestionId, "shared");
  workflow.open({
    ...initial,
    resumeSelection: true,
    evaluationId: "b",
    run: { ...value, id: "two", evaluationId: "b" },
  });
  assert.equal(workflow.snapshot().selectedQuestionId, first.id);
  workflow.open({
    ...initial,
    selectedQuestionId: "shared",
    resumeSelection: true,
  });
  assert.equal(workflow.snapshot().selectedQuestionId, "shared");
  workflow.open(initial);
  assert.equal(workflow.snapshot().selectedQuestionId, first.id);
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

test("grid reads are lazy, limited to four and canceled across Jevals and suspension", async () => {
  const { workflow, adapter } = fixture();
  const reads: {
    id: string;
    signal: AbortSignal;
    pending: ReturnType<typeof deferred<RunView>>;
  }[] = [];
  adapter.runView = (_, id, signal) => {
    const pending = deferred<RunView>();
    reads.push({ id, signal, pending });
    return pending.promise;
  };
  const open = (evaluationId: string) =>
    workflow.open({
      evaluationId,
      cursor: null,
      runs: Array.from({ length: 12 }, (_, i) => ({
        ...summary(String(i), i),
        evaluationId,
      })),
      run: { ...run("0", 0), evaluationId },
    });
  open("first");
  assert.equal(reads.length, 0);
  workflow.grid.show(true);
  assert.deepEqual(
    reads.map((r) => r.id),
    ["11", "10", "9", "8"],
  );
  assert.equal(workflow.grid.snapshot().pageCount, 2);
  assert.equal(workflow.grid.snapshot().columns.length, 10);
  open("second");
  assert.ok(reads.slice(0, 4).every((r) => r.signal.aborted));
  assert.equal(reads.length, 8);
  reads[0].pending.resolve({ ...run("11", 11), evaluationId: "first" });
  await settle();
  assert.equal(workflow.grid.snapshot().loaded.has("11"), false);
  reads[4].pending.resolve({ ...run("11", 11), evaluationId: "second" });
  await settle();
  assert.equal(
    workflow.grid.snapshot().loaded.get("11")?.evaluationId,
    "second",
  );
  assert.equal(reads.length, 9);
  await workflow.send({ type: "suspend" });
  assert.ok(reads.slice(5).every((r) => r.signal.aborted));
  reads[5].pending.reject(Error("late"));
  await settle();
  assert.equal(workflow.grid.snapshot().errors.size, 0);
  assert.equal(reads.length, 9);
});

test("leaving a grid page cancels its reads and protects cached snapshots from edits", async () => {
  const { workflow, adapter } = fixture();
  const signals: AbortSignal[] = [];
  const older = run("1", 1);
  adapter.runView = (_, id, signal) => {
    if (id === "1") return Promise.resolve(older);
    signals.push(signal);
    return deferred<RunView>().promise;
  };
  workflow.open({
    evaluationId: "evaluation",
    cursor: null,
    runs: Array.from({ length: 12 }, (_, i) => summary(String(i), i)),
    run: run("0", 0),
  });
  workflow.grid.show(true);
  workflow.grid.move(1);
  await settle();
  assert.equal(signals.length, 4);
  assert.ok(signals.every((signal) => signal.aborted));
  const page = workflow.grid.snapshot();
  assert.ok(Object.isFrozen(page.loaded.get("1")!.suite));
  const originalName = older.suite.name;
  older.suite.name = "changed by adapter";
  page.loaded.clear();
  assert.equal(
    workflow.grid.snapshot().loaded.get("1")!.suite.name,
    originalName,
  );
  workflow.grid.move(-1);
  workflow.grid.show(false);
  assert.equal(signals.length, 8);
  assert.ok(signals.every((signal) => signal.aborted));
});

test("grid pages reuse selection and baseline, and failed columns require explicit retry", async () => {
  const { workflow, adapter } = fixture();
  const calls: string[] = [];
  adapter.runView = async (_, id) => {
    calls.push(id);
    if (id === "8" && calls.filter((x) => x === id).length === 1)
      throw Error("offline");
    return run(id, Number(id));
  };
  workflow.open({
    evaluationId: "evaluation",
    cursor: null,
    runs: Array.from({ length: 12 }, (_, i) => summary(String(i), i)),
    run: run("11", 11),
  });
  workflow.grid.show(true);
  await settle();
  assert.equal(calls.includes("11"), false);
  assert.equal(calls.filter((id) => id === "10").length, 1);
  assert.equal(workflow.grid.snapshot().errors.has("8"), true);
  workflow.grid.move(1);
  await settle();
  const older = workflow.grid.snapshot();
  assert.deepEqual(
    older.columns.map((s) => s.id),
    ["1", "0"],
  );
  assert.equal(older.loaded.get("10")?.id, "10");
  workflow.grid.move(-1);
  await settle();
  assert.equal(calls.filter((id) => id === "8").length, 1);
  workflow.grid.retry("8");
  await settle();
  assert.equal(calls.filter((id) => id === "8").length, 2);
  assert.equal(workflow.grid.snapshot().loaded.get("8")?.id, "8");
  assert.equal(workflow.grid.snapshot().errors.size, 0);
  workflow.grid.move(1);
  workflow.open({
    evaluationId: "different",
    cursor: null,
    runs: Array.from({ length: 12 }, (_, i) => summary(String(20 + i), 20 + i)),
    run: run("31", 31),
  });
  assert.equal(workflow.grid.snapshot().page, 0);
  assert.equal(workflow.grid.snapshot().columns[0].id, "31");
});

test("the grid refreshes a finished Run and retains bounded views while paging", async () => {
  const { workflow, adapter, pages } = fixture();
  const summaries = Array.from({ length: 41 }, (_, i) => summary(String(i), i));
  const latest = summaries[40];
  let finished = false;
  adapter.runView = async (_, id) => ({
    ...run(id, Number(id)),
    status: id === "40" && !finished ? "running" : "complete",
  });
  workflow.open({
    evaluationId: "evaluation",
    cursor: null,
    run: run("0", 0),
    runs: [...summaries.slice(0, -1), { ...latest, status: "running" }],
  });
  workflow.grid.show(true);
  await settle();
  assert.equal(workflow.grid.snapshot().loaded.get("40")?.status, "running");
  finished = true;
  pages.push({ runs: summaries, nextCursor: null });
  await workflow.send({ type: "refresh" });
  await settle();
  assert.equal(workflow.grid.snapshot().loaded.get("40")?.status, "complete");
  for (let i = 1; i < 5; i++) {
    workflow.grid.move(1);
    await settle();
    assert.ok(workflow.grid.snapshot().loaded.size <= 22);
  }
  assert.equal(workflow.grid.snapshot().page, 4);
  await workflow.send({ type: "close" });
  assert.equal(workflow.grid.snapshot().loaded.size, 0);
});

test("a later grid action wins even if a superseded Run read ignores abort", async () => {
  for (const action of [
    { type: "show-grid", visible: true },
    { type: "page-grid", direction: 1 },
  ] as const) {
    const f = fixture(),
      slow = deferred<RunView>();
    f.adapter.runView = async () => slow.promise;
    f.qualityReads.push(quality("current"));
    f.workflow.open({
      evaluationId: "evaluation",
      runs: [summary("current", 1), summary("other", 2)],
      cursor: null,
      run: run("current", 1),
    });
    const header = f.workflow.send({
      type: "select-run",
      runId: "other",
      view: "run",
    });
    await f.workflow.send(action);
    assert.equal(f.workflow.snapshot().pendingRunId, null);
    slow.resolve(run("other", 2));
    assert.equal((await header).status, "ignored");
    assert.equal(f.workflow.snapshot().run?.id, "current");
  }
});

test("opening a trace wins over a Run read that ignores abort", async () => {
  const f = fixture();
  const current = run("current", 1);
  const older = deferred<RunView>();
  f.adapter.runView = async () => older.promise;
  f.qualityReads.push(quality(current.id));
  f.workflow.open({
    evaluationId: "evaluation",
    runs: [summary("current", 1), summary("other", 2)],
    cursor: null,
    run: current,
  });
  const pending = f.workflow.send({ type: "select-run", runId: "other" });
  const trace = {
    type: "open-trace",
    runId: current.id,
    questionId: current.suite.questions[0].id,
    caseId: current.suite.cases[0].id,
  } as const;
  assert.equal(
    (await f.workflow.send({ ...trace, runId: "elsewhere" })).status,
    "ignored",
  );
  assert.equal(f.workflow.snapshot().pendingRunId, "other");
  assert.equal((await f.workflow.send(trace)).status, "committed");
  assert.equal(f.workflow.snapshot().pendingRunId, null);
  older.resolve(run("other", 2));
  assert.equal((await pending).status, "ignored");
  assert.equal(f.workflow.snapshot().run?.id, current.id);
});

test("a Case on the displayed Run supersedes a pending Run selection, even when the read ignores abort", async () => {
  const f = fixture();
  const older = deferred<RunView>();
  f.adapter.runView = async () => older.promise;
  f.qualityReads.push(quality("current"));
  f.workflow.open({
    evaluationId: "evaluation",
    runs: [summary("current", 1), summary("other", 2)],
    cursor: null,
    run: run("current", 1),
  });
  const pending = f.workflow.send({ type: "select-run", runId: "other" });
  await f.workflow.send({
    type: "select-case",
    runId: "current",
    caseId: "hot-dog",
  });
  assert.equal(f.workflow.snapshot().pendingRunId, null);
  older.resolve(run("other", 2));
  assert.equal((await pending).status, "ignored");
  assert.equal(f.workflow.snapshot().run?.id, "current");
  assert.equal(f.workflow.snapshot().selectedCase?.caseId, "hot-dog");
});
