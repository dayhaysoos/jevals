import { test } from "node:test";
import assert from "node:assert/strict";
import { seed } from "../src/seed.js";
import { savedDefinition, reconcileList } from "../src/evaluation-summary.js";
import { metrics } from "../src/questions.js";
import type { Evaluation, EvaluationSummary } from "../src/types.js";
import {
  EvaluationWorkspace,
  RevisionConflict,
  type EvaluationDocument,
  type WorkspacePersistence,
} from "../src/workspace.js";

function gate() {
  let release!: () => void;
  let enter!: () => void;
  const entered = new Promise<void>((resolve) => {
    enter = resolve;
  });
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release, entered, enter };
}
function fixture() {
  const documents = new Map<string, EvaluationDocument>();
  for (const id of ["a", "b"])
    documents.set(id, {
      id,
      suite: { ...structuredClone(seed), name: id },
      revision: 1,
      createdAt: "",
      updatedAt: "",
      runs: [],
      runCursor: null,
      selectedRun: null,
      bestRuns: {},
    });
  let readGate: ReturnType<typeof gate> | undefined;
  let writeGate: ReturnType<typeof gate> | undefined;
  let writeError: Error | undefined;
  let writes = 0;
  const persistence: WorkspacePersistence = {
    async read(id) {
      const snapshot = structuredClone(documents.get(id)!);
      const pending = readGate;
      readGate = undefined;
      if (pending) {
        pending.enter();
        await pending.promise;
      }
      return snapshot;
    },
    async write(id, suite, revision) {
      writes++;
      const snapshot = structuredClone(suite);
      const pending = writeGate;
      writeGate = undefined;
      if (pending) {
        pending.enter();
        await pending.promise;
      }
      if (writeError) throw writeError;
      const old = documents.get(id)!;
      if (revision !== old.revision)
        throw new RevisionConflict("Evaluation changed elsewhere.");
      const saved = { ...old, suite: snapshot, revision: revision + 1 };
      documents.set(id, saved);
      return structuredClone(saved);
    },
    async archive(id, archived, revision) {
      const pending = writeGate;
      writeGate = undefined;
      if (pending) {
        pending.enter();
        await pending.promise;
      }
      const old = documents.get(id)!;
      if (revision !== old.revision)
        throw Error("Evaluation changed elsewhere.");
      const saved = {
        ...old,
        archivedAt: archived ? "now" : null,
        revision: revision + 1,
      };
      documents.set(id, saved);
      return structuredClone(saved);
    },
  };
  return {
    workspace: new EvaluationWorkspace(persistence),
    persistence,
    documents,
    pauseRead() {
      return (readGate = gate());
    },
    pauseWrite() {
      return (writeGate = gate());
    },
    failWrites(error?: Error) {
      writeError = error;
    },
    writes: () => writes,
  };
}

test("only confirmed writes publish their saved snapshot, even with newer edits", async () => {
  const f = fixture(),
    w = f.workspace;
  await w.navigate("a");
  const confirmations: Evaluation[] = [];
  w.subscribe((saved) => {
    if (saved) confirmations.push(saved);
  });
  w.suite.name = "Sent";
  w.markDirty();
  const gate = f.pauseWrite();
  const saving = w.save("a");
  await gate.entered;
  w.suite.name = "Still editing";
  w.markDirty();
  assert.equal(confirmations.length, 0);
  gate.release();
  const saved = await saving;
  assert.deepEqual(confirmations, [saved]);
  assert.equal(saved.suite.name, "Sent");
  assert.equal(w.suite.name, "Still editing");
  assert.ok(w.hasUnsavedChanges("a"));
  f.failWrites(Error("Rejected"));
  await assert.rejects(w.save("a"), /Rejected/);
  assert.deepEqual(confirmations, [saved]);
});

test("an older list refreshes Run activity without rolling back the confirmed definition", () => {
  const document = fixture().documents.get("a")!;
  const current = {
    ...savedDefinition(document),
    revision: 2,
    name: "Renamed",
    latestRun: null,
  };
  const incoming: EvaluationSummary = {
    ...savedDefinition(document),
    latestRun: {
      id: "active",
      createdAt: "now",
      status: "running",
      outcome: "running",
      metrics: metrics({
        id: "active",
        createdAt: "now",
        datasetKey: "same",
        status: "running",
        suite: document.suite,
        results: [],
      }),
    },
  };
  assert.deepEqual(reconcileList([current], [incoming]), [
    { ...current, latestRun: incoming.latestRun },
  ]);
  assert.deepEqual(reconcileList([current], document), [current]);
  const confirmed = {
    ...document,
    revision: 2,
    suite: { ...document.suite, name: "Renamed" },
  };
  assert.deepEqual(reconcileList([incoming], confirmed), [
    { ...current, latestRun: incoming.latestRun },
  ]);
  const latest = { ...incoming, revision: 3 };
  assert.deepEqual(reconcileList([current], [latest]), [latest]);
});

test("opening a Primitive only highlights it in the current Draft", async () => {
  const { workspace, documents } = fixture();
  for (const { suite } of documents.values())
    suite.questions.push({ ...suite.questions[0], id: "shared" });
  await workspace.navigate("a");
  workspace.beginEdit({ evaluationId: "a", kind: "question", id: "shared" });
  assert.equal(workspace.selectedQuestionId, "shared");
  assert.equal(workspace.dirty, false);
  await workspace.navigate("b");
  assert.equal(workspace.selectedQuestionId, workspace.suite.questions[0].id);
  await workspace.navigate("a");
  assert.equal(workspace.selectedQuestionId, "shared");
});

test("navigation preserves edits made during reads and ignores older navigation completions", async () => {
  const f = fixture(),
    w = f.workspace;
  await w.navigate("a");
  const read = f.pauseRead();
  const openingB = w.navigate("b");
  w.suite.name = "Edited during navigation";
  w.markDirty();
  read.release();
  assert.equal(((await openingB) as EvaluationDocument).id, "b");
  assert.equal(w.id, "b");
  await w.navigate("a");
  assert.equal(w.suite.name, "Edited during navigation");
  assert.equal(w.dirty, true);
  const older = f.pauseRead();
  const oldNavigation = w.navigate("b");
  await w.navigate(null);
  older.release();
  assert.equal(await oldNavigation, false);
  assert.equal(w.id, null);
  assert.equal(w.hasUnsavedChanges("a"), true);
});

test("save advances the baseline without losing newer edits across navigation and refresh", async () => {
  const f = fixture(),
    w = f.workspace;
  await w.navigate("a");
  w.suite.name = "Snapshot";
  w.markDirty();
  const write = f.pauseWrite();
  const saving = w.save("a");
  assert.equal(w.isSaving("a"), true);
  await assert.rejects(w.save("a"), /being saved/);
  w.suite.name = "Newer human edit";
  w.markDirty();
  await w.navigate("b");
  await w.refresh();
  write.release();
  await saving;
  assert.equal(f.documents.get("a")!.suite.name, "Snapshot");
  await w.navigate("a");
  assert.equal(w.suite.name, "Newer human edit");
  assert.equal(w.revision, 2);
  assert.equal(w.dirty, true);
  assert.equal(w.canMutate("a"), false);
  await w.save("a");
  assert.equal(w.revision, 3);
  assert.equal(w.dirty, false);
  assert.equal(f.documents.get("a")!.suite.name, "Newer human edit");
});

test("reverting an inline edit during Save preserves the author's latest value", async () => {
  const f = fixture(),
    w = f.workspace;
  await w.navigate("a");
  const type = w.beginInlineEdit("name");
  type("Submitted");
  const gate = f.pauseWrite();
  const saving = w.save("a");
  await gate.entered;
  type("a");
  gate.release();
  await saving;
  assert.equal(f.documents.get("a")!.suite.name, "Submitted");
  assert.equal(w.suite.name, "a");
  assert.equal(w.dirty, true);
  assert.equal(w.conflicts.length, 0);
});

test("an agent rechecks human drafts after its pending read, before sending a write", async () => {
  const f = fixture(),
    w = f.workspace;
  await w.navigate("a");
  const read = f.pauseRead();
  const mutation = w.mutateSaved("a", 1, (suite) => {
    suite.name = "Agent update";
  });
  const rejected = assert.rejects(mutation, /unsaved UI edits/);
  w.suite.name = "Human update";
  w.markDirty();
  read.release();
  await rejected;
  assert.equal(f.writes(), 0);
  assert.equal(w.suite.name, "Human update");
  assert.equal(w.isSaving("a"), false);
  await w.save("a");
  assert.equal(w.revision, 2);
});

test("agent writes reconcile pending human edits; different Jevals can be written concurrently", async () => {
  const f = fixture(),
    w = f.workspace;
  await w.navigate("a");
  const write = f.pauseWrite();
  const mutation = w.mutateSaved("a", 1, (suite) => {
    suite.description = "Agent documentation";
  });
  // Wait for the agent read to finish and its write to start.
  await write.entered;
  w.suite.name = "Human edit during agent write";
  w.markDirty();
  await w.mutateSaved("b", 1, (suite) => {
    suite.name = "Independent B";
  });
  await w.refresh();
  write.release();
  await mutation;
  assert.equal(f.documents.get("a")!.suite.description, "Agent documentation");
  assert.equal(w.suite.name, "Human edit during agent write");
  assert.equal(w.revision, 2);
  assert.equal(w.dirty, true);
  assert.equal(f.documents.get("b")!.suite.name, "Independent B");
  await w.save("a");
  assert.equal(f.documents.get("a")!.suite.description, "Agent documentation");
  assert.equal(
    f.documents.get("a")!.suite.name,
    "Human edit during agent write",
  );
});

test("a stale input keeps both names for review across keystrokes and navigation", async () => {
  const f = fixture(),
    w = f.workspace;
  await w.navigate("a");
  const type = w.beginInlineEdit("name");
  await w.mutateSaved("a", 1, (s) => {
    s.name = "Bravo";
  });
  type("a!");
  type("a!!");
  assert.equal(w.suite.name, "a!!");
  assert.equal(w.conflicts.length, 1);
  assert.equal(w.conflicts[0].saved, "Bravo");
  await assert.rejects(w.save("a"), /resolve/i);
  assert.equal(f.writes(), 1);
  await w.navigate("b");
  assert.equal(type("wrong"), false);
  assert.equal(w.conflicts.length, 0);
  await w.navigate("a");
  w.resolve(w.conflicts[0], "saved");
  assert.equal(w.suite.name, "Bravo");
  assert.equal(w.dirty, false);
});

test("an inline conflict during an agent write can be resolved in favor of the Draft", async () => {
  const f = fixture(),
    w = f.workspace;
  await w.navigate("a");
  const type = w.beginInlineEdit("description");
  const gate = f.pauseWrite();
  const saving = w.mutateSaved("a", 1, (s) => {
    s.description = "Agent";
    s.model = "new";
  });
  await gate.entered;
  type("Human");
  gate.release();
  await saving;
  assert.equal(w.conflicts[0].saved, "Agent");
  w.resolve(w.conflicts[0], "draft");
  assert.equal(w.dirty, true);
  assert.equal(w.suite.model, "new");
  await w.save("a");
  assert.equal(f.documents.get("a")!.suite.description, "Human");
});

test("inline freshness follows the rendered property through a State field reorder", async () => {
  const { workspace: w } = fixture();
  await w.navigate("a");
  const field = w.suite.stateSchema![0];
  const edit = w.beginInlineEdit({ field, key: "label" });
  const rename = w.beginInlineEdit("name");
  await w.mutateSaved("a", 1, (s) => {
    s.stateSchema![0].label = "Changed";
    s.stateSchema!.reverse();
    s.description = "Unrelated";
  });
  rename("Local");
  assert.equal(w.conflicts.length, 0);
  edit("New label");
  assert.equal(w.conflicts[0].saved, "Changed");
  assert.equal(w.editStateField(field, "remove"), false);
  w.resolve(w.conflicts[0], "saved");
  assert.equal(w.suite.stateSchema![1].label, "Changed");
  assert.equal(w.suite.description, "Unrelated");
  assert.equal(w.suite.name, "Local");
  assert.equal(w.dirty, true);
});

test("an in-flight schema reorder retains local typing and the agent's other properties", async () => {
  const f = fixture(),
    w = f.workspace;
  await w.navigate("a");
  const field = w.suite.stateSchema![0];
  const edit = w.beginInlineEdit({ field, key: "label" });
  const gate = f.pauseWrite();
  const saving = w.mutateSaved("a", 1, (s) => {
    s.stateSchema![0].required = false;
    s.stateSchema!.reverse();
  });
  await gate.entered;
  edit("Meal");
  gate.release();
  await saving;
  assert.equal(w.conflicts.length, 0);
  assert.equal(w.suite.stateSchema![1], field);
  assert.equal(field.required, false);
  edit("Meal name");
  await w.save("a");
  assert.equal(f.documents.get("a")!.suite.stateSchema![1].label, "Meal name");
  assert.equal(f.documents.get("a")!.suite.stateSchema![1].required, false);
});

test("a stale archive control cannot write against a newer known revision", async () => {
  const f = fixture();
  await f.workspace.navigate("a");
  await f.workspace.changeArchive("a", true, 1);
  f.persistence.archive = async () =>
    assert.fail("stale archive reached persistence");
  await assert.rejects(
    f.workspace.changeArchive("a", true, 1),
    /changed elsewhere/,
  );
  assert.equal(f.workspace.revision, 2);
  assert.ok(f.workspace.archivedAt);
});

test("archive metadata advances the revision while preserving edits made during the request", async () => {
  const f = fixture(),
    w = f.workspace;
  await w.navigate("a");
  const write = f.pauseWrite();
  const archive = w.changeArchive("a", true, 1);
  w.suite.name = "Draft during archive";
  w.markDirty();
  await w.navigate("b");
  write.release();
  await archive;
  await w.navigate("a");
  assert.equal(w.archivedAt, "now");
  assert.equal(w.revision, 2);
  assert.equal(w.suite.name, "Draft during archive");
  assert.equal(w.dirty, true);
  await w.save("a");
  assert.equal(w.revision, 3);
  assert.equal(w.archivedAt, "now");
});

test("stale server responses and failed writes cannot reset a draft or trap write ownership", async () => {
  const f = fixture(),
    w = f.workspace;
  await w.navigate("a");
  const read = f.pauseRead();
  const staleRefresh = w.refresh();
  w.suite.name = "Saved newer revision";
  w.markDirty();
  await w.save("a");
  read.release();
  await staleRefresh;
  assert.equal(w.revision, 2);
  assert.equal(w.suite.name, "Saved newer revision");
  w.suite.name = "Unsaved";
  w.markDirty();
  f.failWrites(Error("Disk full"));
  await assert.rejects(w.save("a"), /Disk full/);
  assert.equal(w.review, undefined);
  assert.equal(w.dirty, true);
  assert.equal(w.isSaving("a"), false);
  f.failWrites();
  const remote = f.documents.get("a")!;
  remote.revision++;
  remote.suite.name = "Changed elsewhere";
  await w.refresh();
  assert.equal(
    w.revision,
    2,
    "dirty draft retains its conflict-detecting revision",
  );
  await assert.rejects(w.save("a"), /changed elsewhere/);
  assert.equal(w.suite.name, "Unsaved");
});

test("a cancelled or late review cannot advance the Draft or erase later edits", async () => {
  const f = fixture(),
    w = f.workspace;
  await w.navigate("a");
  const remote = f.documents.get("a")!;
  remote.revision++;
  remote.suite.description = "Saved elsewhere";
  w.suite.name = "Local";
  w.markDirty();
  await assert.rejects(w.save("a"), RevisionConflict);
  const gate = f.pauseRead();
  const cancelled = w.reviewLatest();
  await gate.entered;
  assert.equal(w.reviewing, true);
  await assert.rejects(w.save("a"), /Resolve/);
  w.cancelReview();
  remote.revision++;
  remote.suite.description = "Latest";
  await w.reviewLatest();
  gate.release();
  await cancelled;
  assert.equal(w.revision, 1);
  assert.equal(w.suite.description, undefined);
  w.suite.name = "Still typing";
  w.markDirty();
  w.applyReview();
  assert.equal(w.revision, 3);
  assert.equal(w.suite.description, "Latest");
  assert.equal(w.suite.name, "Still typing");
  assert.equal(w.dirty, true);
  assert.equal(f.writes(), 1);
  assert.equal(w.review, undefined);
  await w.save("a");
  assert.equal(w.dirty, false);
});

test("review failures are retryable and leaving the Jeval cancels a pending preview", async () => {
  const f = fixture(),
    w = f.workspace;
  await w.navigate("a");
  const remote = f.documents.get("a")!;
  remote.revision++;
  remote.suite.name = "Remote";
  w.suite.name = "Local";
  w.markDirty();
  await assert.rejects(w.save("a"), RevisionConflict);
  const read = f.persistence.read;
  f.persistence.read = async () => {
    throw Error("Offline");
  };
  await w.reviewLatest();
  assert.deepEqual(w.review, { status: "offered", error: "Offline" });
  f.persistence.read = read;
  const gate = f.pauseRead();
  const pending = w.reviewLatest();
  await gate.entered;
  await w.navigate("b");
  gate.release();
  await pending;
  assert.equal(w.applyReview(), undefined);
  await w.navigate("a");
  assert.deepEqual(w.review, { status: "offered" });
  assert.equal(w.revision, 1);
  assert.equal(w.suite.name, "Local");
  await w.reviewLatest();
  w.applyReview();
  assert.equal(w.conflicts.length, 1);
  w.resolve(w.conflicts[0], "saved");
  assert.equal(w.suite.name, "Remote");
  assert.equal(w.dirty, false);
  assert.equal(f.writes(), 1);
});

test("matching edits to an optional field leave a clean Draft regardless of property order", async () => {
  const f = fixture(),
    w = f.workspace;
  await w.navigate("a");
  const saved = f.documents.get("a")!;
  saved.revision++;
  saved.suite = { description: "Same edit", ...saved.suite };
  w.suite.description = "Same edit";
  w.markDirty();
  await assert.rejects(w.save("a"), RevisionConflict);
  await w.reviewLatest();
  w.applyReview();
  assert.equal(w.dirty, false);
  assert.equal(w.revision, 2);
  assert.equal(w.conflicts.length, 0);
  assert.equal(f.writes(), 1);
});

test("review keeps Primitive IDs and Case expectations together across competing changes", async () => {
  const f = fixture(),
    w = f.workspace;
  await w.navigate("a");
  const remote = f.documents.get("a")!;
  remote.revision++;
  remote.suite.questions[0].id = "replacement";
  for (const c of remote.suite.cases)
    c.expectations = { replacement: c.expectations.judgment };
  w.suite.cases[0].name = "Local case";
  w.markDirty();
  await assert.rejects(w.save("a"), RevisionConflict);
  await w.reviewLatest();
  w.applyReview();
  assert.equal(w.suite.questions[0].id, "judgment");
  assert.equal(w.suite.cases[0].name, "Local case");
  assert.equal(w.conflicts.length, 1);
  await assert.rejects(w.save("a"), /Resolve/);
  w.resolve(w.conflicts[0], "saved");
  assert.deepEqual(w.suite, remote.suite);
  assert.equal(w.dirty, false);
  assert.equal(f.writes(), 1);
});

test("a moved and rewritten rubric cannot absorb new labels for the old scale during review", async () => {
  for (const labelsSavedFirst of [true, false]) {
    const f = fixture();
    const saved = f.documents.get("a")!;
    const original = {
      id: "quality",
      type: "score" as const,
      name: "Quality",
      instructions: "Rate quality",
      criteria: ["Bad", "OK", "Good"],
    };
    saved.suite.questions = [original];
    saved.suite.stateSchema = [];
    saved.suite.cases = [
      { id: "one", name: "First", state: "One", expectations: {} },
    ];
    const edited = f.workspace;
    const labeled = new EvaluationWorkspace(f.persistence);
    await edited.navigate("a");
    await labeled.navigate("a");
    edited
      .beginEdit()
      .apply({ ...original, criteria: ["Bad", "Good", "Fair"] }, true);
    labeled.beginEdit().apply({
      ...labeled.suite.cases[0],
      expectations: { quality: { value: 2, rationale: "Good" } },
    });
    const [first, second] = labelsSavedFirst
      ? [labeled, edited]
      : [edited, labeled];
    await first.save("a");
    await assert.rejects(second.save("a"), RevisionConflict);
    await second.reviewLatest();
    second.applyReview();
    assert.equal(second.conflicts[0]?.paired, true);
    await assert.rejects(second.save("a"), /Resolve/);
    second.resolve(second.conflicts[0], "saved");
    assert.deepEqual(second.suite, first.suite);
  }
});

test("independent wording and Case name changes still merge without a conflict", async () => {
  const f = fixture(),
    w = f.workspace;
  await w.navigate("a");
  const gate = f.pauseWrite();
  const mutation = w.mutateSaved("a", 1, (suite) => {
    suite.questions[0].instructions = "New wording";
  });
  await gate.entered;
  w.suite.cases[0].name = "New name";
  w.markDirty();
  gate.release();
  await mutation;
  assert.equal(w.conflicts.length, 0);
  assert.equal(w.suite.questions[0].instructions, "New wording");
  assert.equal(w.suite.cases[0].name, "New name");
  assert.deepEqual(w.suite.cases[0].expectations, seed.cases[0].expectations);
});

test("an agent changing Primitives during a Case edit cannot leave orphaned expectations", async () => {
  for (const choice of ["draft", "saved"] as const) {
    const f = fixture(),
      w = f.workspace;
    await w.navigate("a");
    const gate = f.pauseWrite();
    const mutation = w.mutateSaved("a", 1, (suite) => {
      suite.questions = [];
      for (const c of suite.cases) c.expectations = {};
    });
    await gate.entered;
    w.suite.cases[0].name = "Renamed";
    w.markDirty();
    gate.release();
    await mutation;
    assert.equal(w.conflicts.length, 1);
    await assert.rejects(w.save("a"), /Resolve/);
    w.resolve(w.conflicts[0], choice);
    const { suite } = await w.save("a");
    assert.equal(suite.questions.length, choice === "draft" ? 1 : 0);
    assert.equal(suite.cases[0].name === "Renamed", choice === "draft");
    for (const c of suite.cases)
      assert.deepEqual(
        Object.keys(c.expectations),
        suite.questions.map((q) => q.id),
      );
  }
});

test("stale agent revisions fail and later clean writes still work", async () => {
  const f = fixture(),
    w = f.workspace;
  await w.navigate("a");
  f.documents.get("a")!.revision = 2;
  await assert.rejects(
    w.mutateSaved("a", 1, () => {}),
    /Revision is stale/,
  );
  assert.equal(w.isSaving("a"), false);
  const saved = await w.mutateSaved("a", 2, (suite) => {
    suite.name = "Fresh agent edit";
  });
  assert.equal(saved.revision, 3);
  assert.equal(w.revision, 3);
  assert.equal(w.suite.name, "Fresh agent edit");
  assert.equal(w.dirty, false);
});

test("Draft edits apply to the current content, without saving or changing unrelated fields", async () => {
  const f = fixture(),
    w = f.workspace;
  await w.navigate("a");
  const edit = w.beginEdit();
  await w.refresh();
  const original = structuredClone(w.suite.cases[0]);
  edit.apply({ ...original, id: "new-case" });
  assert.equal(w.selected, seed.cases.length);
  assert.equal(w.dirty, true);
  assert.equal(f.writes(), 0);
  assert.equal(f.documents.get("a")!.suite.cases.length, seed.cases.length);
  w.suite.model = "";
  w.beginEdit().apply({ ...original, id: "new-case", name: "Revised" });
  assert.equal(w.suite.cases.at(-1)?.name, "Revised");
  w.beginEdit().remove("case", "new-case");
  assert.equal(w.selected, seed.cases.length - 1);
  assert.equal(w.suite.model, "");
  assert.deepEqual(w.suite.cases, seed.cases);
});

test("an Edit button follows its item through a reorder and never falls back to Add or a neighbor", async () => {
  const { workspace: w } = fixture();
  await w.navigate("a");
  const target = {
    evaluationId: "a",
    kind: "case" as const,
    id: w.suite.cases[0].id,
  };
  const question = {
    evaluationId: "a",
    kind: "question" as const,
    id: w.suite.questions[0].id,
  };
  await w.mutateSaved("a", 1, (suite) => {
    suite.cases.reverse();
  });
  assert.equal(w.beginEdit(target).existing?.id, target.id);
  assert.equal(w.selected, w.suite.cases.length - 1);
  await w.navigate("b");
  assert.throws(() => w.beginEdit(target), /no longer available/);
  await w.navigate("a");
  await w.mutateSaved("a", 2, (suite) => {
    suite.cases.pop();
    suite.questions = [];
  });
  for (const removed of [target, question])
    assert.throws(() => w.beginEdit(removed), /no longer available/);
  assert.equal(w.beginEdit().existing, undefined);
  assert.equal(w.dirty, false);
});

test("neither Apply nor Remove can cross a changed Draft or a different Jeval", async () => {
  const f = fixture(),
    w = f.workspace;
  await w.navigate("a");
  const edit = w.beginEdit();
  const value = { ...w.suite.cases[0], name: "Stale case" };
  const assertBlocked = () => {
    const before = structuredClone(w.suite);
    assert.throws(() => edit.apply(value), /evaluation changed/i);
    assert.throws(() => edit.remove("case", value.id), /evaluation changed/i);
    assert.throws(
      () => edit.remove("question", "judgment"),
      /evaluation changed/i,
    );
    assert.deepEqual(w.suite, before);
    assert.equal(w.dirty, false);
  };
  f.documents.get("b")!.suite = structuredClone(w.suite);
  await w.navigate("b");
  assertBlocked();
  await w.navigate("a");
  await w.mutateSaved("a", 1, (suite) => {
    suite.description = "Agent change";
  });
  assertBlocked();
  assert.equal(f.writes(), 1);
});

test("Draft authoring validates atomically and invalidates only affected expected answers", async () => {
  const { workspace: w } = fixture();
  await w.navigate("a");
  const edit = w.beginEdit();
  assert.throws(
    () => edit.apply({ ...w.suite.cases[0], state: "{}" }),
    /required/,
  );
  assert.throws(
    () => edit.apply({ ...w.suite.questions[0], name: "" }),
    /name/i,
  );
  assert.equal(w.dirty, false);
  assert.deepEqual(w.suite.cases, seed.cases);
  edit.apply({ ...w.suite.questions[0], id: "extra" });
  w.beginEdit().remove("question", "extra");
  assert.deepEqual(w.suite.cases, seed.cases);
  w.beginEdit().remove("question", "judgment");
  assert.ok(w.suite.cases.every((c) => !c.expectations.judgment));
});

test("applying a Case during a save leaves the later edit unsaved", async () => {
  const f = fixture(),
    w = f.workspace;
  await w.navigate("a");
  const original = structuredClone(w.suite.cases[0]);
  const gate = f.pauseWrite();
  const save = w.save("a");
  await gate.entered;
  w.beginEdit().apply({ ...original, name: "Later" });
  gate.release();
  await save;
  assert.equal(w.revision, 2);
  assert.equal(w.dirty, true);
  assert.equal(w.suite.cases[0].name, "Later");
  assert.deepEqual(f.documents.get("a")!.suite.cases[0], original);
});

test("State field edits keep row identity across reorders, temporary duplicates and removal", async () => {
  const { workspace: w, documents } = fixture();
  await w.navigate("a");
  const cases = structuredClone(w.suite.cases);
  const row = w.suite.stateSchema![0];
  const key = row.key;
  await w.mutateSaved("a", 1, (s) => s.stateSchema!.reverse());
  assert.equal(w.editStateField(row, { label: "Updated" }), true);
  assert.equal(
    w.suite.stateSchema!.find((f) => f.key === key)?.label,
    "Updated",
  );
  const first = w.addStateField();
  const second = w.addStateField();
  assert.notEqual(first.key, second.key);
  w.editStateField(second, { key: first.key });
  w.editStateField(second, "remove");
  assert.equal(w.editStateField(second, { key: "stale" }), false);
  assert.ok(w.suite.stateSchema!.includes(first));
  await w.save("a");
  assert.deepEqual(documents.get("a")!.suite.cases, cases);
  await w.mutateSaved("a", 3, (s) => {
    s.stateSchema = s.stateSchema!.filter((f) => f.key !== first.key);
  });
  assert.equal(w.editStateField(first, "remove"), false);
  assert.equal(w.dirty, false);
});
