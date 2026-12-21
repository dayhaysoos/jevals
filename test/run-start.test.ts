import assert from "node:assert/strict";
import test from "node:test";
import { RunStarter } from "../src/run-start.js";

function fixture() {
  const dirty = new Set<string>();
  const writing = new Set<string>();
  const running = new Set<string>();
  const events: string[] = [];
  const workspace = {
    archivedAt: null as string | null,
    hasUnsavedChanges: (id: string) => dirty.has(id),
    isSaving: (id: string) => writing.has(id),
    canMutate: (id: string) => !dirty.has(id) && !writing.has(id),
    async save(id: string) {
      events.push("save " + id);
      dirty.delete(id);
      return { revision: 7 };
    },
  };
  const options = {
    workspace,
    evaluations: () =>
      ["a", "b"].map((id) => ({
        id,
        revision: 4,
        latestRun: running.has(id) ? { status: "running" as const } : null,
      })),
    runningHistoryId: (): string | null => null,
    async submit(id: string, signal?: AbortSignal, revision?: number) {
      signal?.throwIfAborted();
      events.push("submit " + id);
      return { id: "run-" + id };
    },
    pending(source: string) {
      events.push("pending " + source);
    },
    async accepted(
      id: string,
      runId: string,
      _source: string,
      _canOpen: boolean,
    ) {
      events.push("accepted " + id + " " + runId);
    },
  };
  const starter = new RunStarter(options);
  return { starter, options, dirty, writing, running, events };
}

test("only the latest browser start can open Results, and newer navigation wins", async () => {
  const { starter, options } = fixture();
  const opened: string[] = [];
  options.accepted = async (id, _runId, _source, canOpen) => {
    if (canOpen) opened.push(id);
  };
  await Promise.all([
    starter.start("a", "sidebar"),
    starter.start("b", "sidebar"),
  ]);
  assert.deepEqual(opened, ["b"]);
  const delayed = starter.start("a", "editor");
  starter.cancelRedirect();
  assert.equal((await delayed)?.id, "run-a");
  assert.deepEqual(opened, ["b"]);
});

test("the editor pins the Save result and the sidebar pins the displayed revision", async () => {
  const { starter, options } = fixture();
  const revisions: (number | undefined)[] = [];
  options.submit = async (id, _signal, revision) => {
    revisions.push(revision);
    return { id };
  };
  await starter.start("a", "editor");
  await starter.start("b", "sidebar");
  await starter.start("a", "agent");
  assert.deepEqual(revisions, [7, 4, undefined]);
  options.evaluations = () => [];
  await assert.rejects(
    starter.start("a", "sidebar"),
    /Refresh the saved Jeval/,
  );
  assert.equal(revisions.length, 3);
});

test("active history and the saved list keep controls and polling aligned across Jevals", () => {
  const { starter, options, running } = fixture();
  options.runningHistoryId = () => "a";
  running.add("b");
  assert.equal(starter.needsPolling(), true);
  assert.equal(starter.controls("a", true).busy, true);
  options.runningHistoryId = () => null;
  assert.equal(starter.controls("a", true).busy, false);
  assert.equal(starter.controls("b", true).busy, true);
  assert.equal(starter.needsPolling(), true);
  running.clear();
  assert.equal(starter.needsPolling(), false);
});

test("Run evaluation saves first, including clean Drafts; failed saves cannot start a Run", async () => {
  const { starter, options, dirty, events } = fixture();
  dirty.add("a");
  assert.equal(starter.controls("a", false).editorDisabled, false);
  assert.equal(starter.controls("a", true).sidebarDisabled, true);
  await starter.start("a", "editor");
  await starter.start("a", "editor");
  const expected = ["pending editor", "save a", "submit a", "accepted a run-a"];
  assert.deepEqual(events, [...expected, ...expected]);
  options.workspace.save = async () => {
    throw Error("Disk full");
  };
  await assert.rejects(starter.start("a", "editor"), /Disk full/);
  assert.equal(events.filter((e) => e === "submit a").length, 2);
  assert.equal(starter.controls("a", true).busy, false);
});

test("saved starts respect the target Draft and delegate agent admission to the server", async () => {
  const { starter, dirty, writing, running, events, options } = fixture();
  dirty.add("a");
  assert.equal(starter.controls("b", false).sidebarDisabled, true);
  assert.equal(starter.controls("b", true).sidebarDisabled, false);
  await assert.rejects(starter.start("a", "sidebar"), /Finish saving/);
  await assert.rejects(starter.start("a", "agent"), /Save pending UI edits/);
  dirty.clear();
  writing.add("a");
  assert.equal(starter.controls("a", true).editorDisabled, true);
  await assert.rejects(starter.start("a", "agent"), /Save pending UI edits/);
  writing.clear();
  await starter.start("b", "sidebar");
  assert.deepEqual(events, ["pending sidebar", "submit b", "accepted b run-b"]);
  running.add("a");
  assert.equal(await starter.start("a", "sidebar"), undefined);
  assert.deepEqual(await starter.start("a", "agent"), { id: "run-a" });
  await assert.rejects(starter.start("a", "agent", AbortSignal.abort()), {
    name: "AbortError",
  });
  assert.deepEqual(events.slice(3), ["submit a"]);
  options.workspace.archivedAt = "today";
  assert.equal(starter.controls("b", true).editorDisabled, true);
});

test("pending ownership spans acceptance, releases on failure, and stays per Jeval", async () => {
  const { starter, options, events } = fixture();
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  options.accepted = async (id) => {
    if (id === "a") {
      await blocked;
      throw Error("Could not refresh");
    }
  };
  const first = starter.start("a", "sidebar");
  assert.equal(starter.controls("a", true).busy, true);
  assert.equal(await starter.start("a", "editor"), undefined);
  await starter.start("b", "editor");
  assert.equal(starter.controls("b", true).busy, false);
  assert.equal(await starter.start("a", "sidebar"), undefined);
  assert.deepEqual(events, [
    "pending sidebar",
    "submit a",
    "pending editor",
    "save b",
    "submit b",
  ]);
  release();
  await assert.rejects(first, /Could not refresh/);
  assert.equal(starter.controls("a", true).busy, false);
  options.submit = async () => {
    throw Error("Unavailable");
  };
  await assert.rejects(starter.start("a", "sidebar"), /Unavailable/);
  assert.equal(starter.controls("a", true).busy, false);
});
