import { test } from "node:test";
import assert from "node:assert/strict";
import { EvaluationWorkspace } from "../src/workspace.js";
import { WorkbenchRefresh } from "../src/workbench-refresh.js";
import { seed } from "../src/seed.js";

function fixture() {
  const unused = async () => {
    throw Error("Unexpected write");
  };
  const workspace = new EvaluationWorkspace({
    read: async (id) => ({
      id,
      revision: 1,
      suite: seed,
      createdAt: "",
      updatedAt: "",
      runs: [],
      runCursor: null,
      selectedRun: null,
      bestRuns: {},
    }),
    write: unused,
    archive: unused,
  });
  const published: boolean[] = [],
    warnings: string[] = [];
  let renders = 0,
    history = 0;
  const reads: {
    resolve: (value: boolean) => void;
    reject: (error: Error) => void;
  }[] = [];
  const updates = new WorkbenchRefresh({
    workspace,
    async readList() {
      const configured = await new Promise<boolean>((resolve, reject) =>
        reads.push({ resolve, reject }),
      );
      return { configured, evaluations: [] };
    },
    publish: (list) => published.push(list.configured),
    refreshHistory: async () => {
      history++;
    },
    render() {
      renders++;
    },
    warn: (message) => warnings.push(message),
  });
  return {
    updates,
    reads,
    published,
    warnings,
    workspace,
    renders: () => renders,
    history: () => history,
  };
}

test("a redirect belongs to its write only until the next navigation starts, even after returning", async () => {
  const { updates, workspace, reads } = fixture();
  await workspace.navigate("a");
  const archive = updates.redirects.begin();
  const b = updates.navigate("b", { includeRun: true });
  assert.equal(workspace.id, "a");
  assert.equal(archive(), false);
  reads[0].resolve(true);
  await b;
  const a = updates.navigate("a", { includeRun: true });
  reads[1].resolve(true);
  await a;
  assert.equal(workspace.id, "a");
  assert.equal(archive(), false);
  const run = updates.redirects.begin();
  const create = updates.redirects.begin();
  const background = updates.poll(true);
  reads[2].resolve(true);
  await background;
  assert.equal(run(), false);
  assert.equal(create(), true);
});

test("a Results selection supersedes both a pending page and its failure", async () => {
  for (const fail of [false, true]) {
    const { updates, workspace, reads, published } = fixture();
    await workspace.navigate("a");
    const page = updates.navigate("b", { includeRun: true });
    updates.navigation.cancel();
    if (fail) reads[0].reject(Error("Too late"));
    else reads[0].resolve(true);
    assert.equal(await page, false);
    assert.equal(workspace.id, "a");
    assert.deepEqual(published, []);
  }
});

test("ticks during a slow poll let the list, document and history finish together", async () => {
  const f = fixture();
  const slow = f.updates.poll(true);
  await f.updates.poll(true);
  await f.updates.poll(true);
  assert.equal(f.reads.length, 1);
  assert.equal(f.history(), 1);
  f.reads[0].resolve(true);
  await slow;
  assert.deepEqual(f.published, [true]);
  assert.equal(f.renders(), 1);
});

test("a newer editor attempt owns feedback even if it never starts a list read", async () => {
  for (const failure of [false, true]) {
    const f = fixture();
    await f.workspace.navigate("a");
    const saved = f.updates.editorAttempt("a").saved();
    const latest = f.updates.editorAttempt("a");
    if (failure) f.reads[0].reject(Error("list unavailable"));
    else f.reads[0].resolve(true);
    assert.equal(await saved, undefined);
    assert.deepEqual(f.published, failure ? [] : [true]);
    assert.deepEqual(f.warnings, []);
    assert.equal(latest.current(), true);
    await f.workspace.navigate("b");
    assert.equal(latest.current(), false);
  }
});

test("a newer confirmed change or navigation wins over a delayed Save list", async () => {
  for (const kind of ["write", "navigation"]) {
    const f = fixture();
    const save = f.updates.listOnly();
    const next =
      kind === "write"
        ? f.updates.afterWrite("Created.")
        : f.updates.navigate("b", { includeRun: false });
    f.reads[1].resolve(true);
    await next;
    f.reads[0].resolve(false);
    assert.equal(await save, false);
    assert.deepEqual(f.published, [true]);
  }
});

test("a refresh started on the departing screen cannot render over the new route", async () => {
  const f = fixture();
  const navigation = f.updates.navigate("b", { includeRun: false });
  const update = f.updates.afterWrite("Saved.");
  f.reads[0].resolve(false);
  await navigation;
  f.reads[1].resolve(false);
  assert.equal(await update, false);
  assert.equal(f.workspace.id, "b");
  assert.equal(f.renders(), 0);
  const retry = f.updates.poll(false);
  f.reads[2].resolve(true);
  await retry;
  assert.deepEqual(f.published, [true]);
});

test("after confirmation only the display read is retried, even on an idle screen", async () => {
  const f = fixture();
  const display = f.updates.afterWrite("Run started.", () =>
    f.updates.listOnly(),
  );
  f.reads[0].reject(Error("List unavailable"));
  assert.equal(await display, false);
  assert.match(f.warnings[0], /Run started.*List unavailable/);
  const retry = f.updates.poll(false);
  f.reads[1].resolve(true);
  await retry;
  await f.updates.poll(false);
  assert.equal(f.reads.length, 2);
  assert.deepEqual(f.published, [true]);
  assert.equal(f.renders(), 1);
});
