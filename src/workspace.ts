import { removeCase, upsertCase, validateDraftCase } from "./case-authoring.js";
import {
  removeQuestion,
  sameAnswerStructure,
  upsertQuestion,
} from "./question-authoring.js";
import type {
  Case,
  StateField,
  Question,
  Evaluation,
  Suite,
  RunSummary,
  RunView,
} from "./types.js";

export type EvaluationDocument = Evaluation & {
  runs: RunSummary[];
  runCursor: number | null;
  selectedRun: RunView | null;
  bestRuns: Record<string, RunSummary | null>;
};
export interface WorkspaceView {
  includeRun: boolean;
  runId?: string;
}
export interface WorkspacePersistence {
  read(
    id: string,
    signal?: AbortSignal,
    view?: WorkspaceView,
  ): Promise<EvaluationDocument>;
  write(
    id: string,
    suite: Suite,
    revision: number,
    signal?: AbortSignal,
  ): Promise<Evaluation>;
  archive(
    id: string,
    archived: boolean,
    revision: number,
    signal?: AbortSignal,
  ): Promise<Evaluation>;
}
export type InlineSetting = "name" | "description" | "model";
type InlineTarget =
  InlineSetting | { field: StateField; key: keyof StateField };
interface Conflict {
  label: string;
  paired?: boolean;
  saved: unknown;
  readonly proposed: unknown;
  field?: StateField;
  restore(): void;
}
export class RevisionConflict extends Error {}

type DraftReview =
  | { status: "offered"; error?: string }
  | { status: "loading" }
  | { status: "ready"; saved: Evaluation };

interface Draft {
  review?: DraftReview;
  suite: Suite;
  baseline: Suite;
  conflicts: Conflict[];
  revision: number;
  dirty: boolean;
  archivedAt: string | null;
  selected: number;
  selectedQuestionId?: string;
}

function conflict<T extends Suite | StateField, K extends keyof T>(
  draft: Draft,
  target: T,
  key: K,
  saved: T[K],
) {
  draft.conflicts.push({
    label: "key" in target ? `${target.key} · ${String(key)}` : String(key),
    field: "key" in target ? target : undefined,
    saved,
    get proposed() {
      return target[key];
    },
    restore() {
      target[key] = saved;
    },
  });
}

const same = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);

const suiteFields = [
  "name",
  "description",
  "model",
  "stateSchema",
  "questions",
  "cases",
] as const;

// Optional fields can be added in a different order in each tab.
const sameSuite = (a: Suite, b: Suite) =>
  suiteFields.every((key) => same(a[key], b[key]));

/** Reconcile an explicit review or edits made during an agent's PUT.
 * Only carry local changes forward, never the rest of the outdated document. */
function reconcile(draft: Draft, saved: Suite) {
  const { suite, baseline } = draft;
  function merge<T extends Suite | StateField, K extends keyof T>(
    local: T,
    base: T,
    next: T,
    key: K,
  ) {
    if (same(next[key], base[key]) || same(local[key], next[key])) return;
    if (same(local[key], base[key])) local[key] = next[key];
    else conflict(draft, local, key, next[key]);
  }
  for (const key of ["name", "description", "model"] as const)
    merge(suite, baseline, saved, key);

  // Keep each version's Primitives with its Cases. A concurrent agent
  // write can change what a score means just as a cross-tab edit can.
  const content = ({ questions, cases }: Suite) => ({ questions, cases });
  const localCases = !same(suite.cases, baseline.cases);
  const savedCases = !same(saved.cases, baseline.cases);
  const crossed =
    (localCases && !same(saved.questions, baseline.questions)) ||
    (savedCases && !same(suite.questions, baseline.questions));
  if (
    crossed &&
    !same(suite.questions, saved.questions) &&
    !same(suite.cases, saved.cases) &&
    ((localCases && savedCases) ||
      !sameAnswerStructure(suite.questions, saved.questions))
  ) {
    draft.conflicts.push({
      label: "Primitives and Cases",
      paired: true,
      saved: content(saved),
      get proposed() {
        return content(suite);
      },
      restore() {
        Object.assign(suite, content(saved));
      },
    });
  } else {
    merge(suite, baseline, saved, "questions");
    merge(suite, baseline, saved, "cases");
  }

  if (same(saved.stateSchema, baseline.stateSchema)) return;
  const local = suite.stateSchema ?? [];
  const original = baseline.stateSchema ?? [];
  const next = saved.stateSchema ?? [];
  // A concurrent local rename can make keys ambiguous. Review the schema
  // together in that case, or if the agent removed a locally edited row.
  const keys = new Set(next.map((row) => row.key));
  if (
    local.length !== original.length ||
    local.some(
      (row, i) =>
        row.key !== original[i].key ||
        (!keys.has(row.key) && !same(row, original[i])),
    )
  ) {
    merge(suite, baseline, saved, "stateSchema");
    return;
  }
  suite.stateSchema = next.map((row) => {
    const index = original.findIndex((field) => field.key === row.key);
    if (index < 0) return row;
    for (const key of ["label", "type", "required", "defaultValue"] as const)
      merge(local[index], original[index], row, key);
    return local[index];
  });
}

/** Saved schemas require unique keys. Preserve the live row objects across
 * clean refreshes so focused controls can survive a reorder. */
function replaceSuite(draft: Draft, suite: Suite) {
  const previous = new Map(
    draft.suite.stateSchema?.map((field) => [field.key, field]),
  );
  if (suite.stateSchema)
    suite.stateSchema = suite.stateSchema.map((field) => {
      const row = previous.get(field.key);
      return row ? Object.assign(row, field) : field;
    });
  draft.suite = suite;
}

type WriteKind = "save" | "agent" | "archive";
type WorkspaceListener = (saved?: Evaluation, kind?: WriteKind) => void;

/** Owns draft/revision policy; DOM focus, rendering and URLs belong to the browser adapter. */
export class EvaluationWorkspace {
  private readonly drafts = new Map<string, Draft>();
  private readonly writing = new Set<string>();
  private readonly listeners = new Set<WorkspaceListener>();
  private currentId: string | null = null;
  private navigation = 0;
  private refreshVersion = 0;
  constructor(private readonly persistence: WorkspacePersistence) {}

  /** Publish the confirmed snapshot when releasing write ownership, even if a subsequent Run is rejected. */
  subscribe(listener: WorkspaceListener) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  get id() {
    return this.currentId;
  }
  /** Editable document reference. Call markDirty after a synchronous edit. */
  get suite(): Suite {
    return this.current().suite;
  }
  get revision() {
    return this.current().revision;
  }
  get dirty() {
    return this.currentId ? this.current().dirty : false;
  }
  get archivedAt() {
    return this.currentId ? this.current().archivedAt : null;
  }
  /** The editor highlight belongs to this Draft, independent of saved Results. */
  get selectedQuestionId() {
    if (!this.currentId) return;
    const { suite, selectedQuestionId } = this.current();
    return (
      suite.questions.find((q) => q.id === selectedQuestionId)?.id ??
      suite.questions[0]?.id
    );
  }
  get selected() {
    return this.currentId ? this.current().selected : 0;
  }
  set selected(index: number) {
    const draft = this.current();
    draft.selected = Math.min(
      Math.max(0, index),
      Math.max(0, draft.suite.cases.length - 1),
    );
  }
  isSaving(id: string) {
    return this.writing.has(id);
  }
  hasUnsavedChanges(id?: string) {
    return id === undefined
      ? [...this.drafts.values()].some((d) => d.dirty)
      : (this.drafts.get(id)?.dirty ?? false);
  }
  canMutate(id: string) {
    return !this.hasUnsavedChanges(id) && !this.isSaving(id);
  }
  markDirty() {
    this.current().dirty = true;
  }

  get conflicts(): readonly Conflict[] {
    return this.currentId ? this.current().conflicts : [];
  }

  get reviewing() {
    const review = this.currentId && this.current().review;
    return !!review && review.status !== "offered";
  }

  get review() {
    if (!this.currentId) return;
    const { review, suite, baseline } = this.current();
    if (review?.status !== "ready") return review;
    const { saved } = review;
    return {
      status: "ready" as const,
      revision: saved.revision,
      archived: !!saved.archivedAt,
      changes: suiteFields.flatMap((key) => {
        const local = !same(baseline[key], suite[key]);
        const remote = !same(baseline[key], saved.suite[key]);
        return local || remote
          ? [
              {
                key,
                local,
                remote,
                saved: saved.suite[key],
                proposed: suite[key],
              },
            ]
          : [];
      }),
    };
  }

  /** Fetching a preview never advances the Draft's revision. Identity of
   * the pending review guards cancellation, even if the read ignores it. */
  async reviewLatest() {
    const draft = this.current();
    const id = this.currentId!;
    if (draft.review?.status !== "offered" || this.isSaving(id)) return;
    const pending = { status: "loading" } as const;
    draft.review = pending;
    this.changed();
    try {
      const saved = await this.persistence.read(id);
      if (draft.review !== pending) return;
      if (saved.id !== id || saved.revision <= draft.revision)
        throw Error("A newer saved revision is unavailable. Try again.");
      draft.review = { status: "ready", saved };
    } catch (error) {
      if (draft.review !== pending) return;
      draft.review = { status: "offered", error: (error as Error).message };
    }
    this.changed();
  }

  cancelReview() {
    const draft = this.current();
    if (draft.review) draft.review = { status: "offered" };
    this.changed();
  }

  applyReview() {
    const draft = this.current();
    if (draft.review?.status !== "ready" || draft.conflicts.length) return;
    const { saved } = draft.review;
    this.accept(saved, draft.revision);
    this.selected = draft.selected;
    return saved;
  }

  resolve(item: Conflict, choice: "draft" | "saved") {
    const draft = this.current();
    const i = draft.conflicts.indexOf(item);
    if (i < 0) return;
    if (choice === "saved") item.restore();
    draft.conflicts.splice(i, 1);
    this.selected = draft.selected;
    draft.dirty =
      !!draft.conflicts.length || !sameSuite(draft.suite, draft.baseline);
  }

  /** Bind when rendering, before a refresh can change the value behind a focused control. */
  beginInlineEdit(target: InlineTarget) {
    const draft = this.current();
    const id = this.id;
    const bind = <T extends Suite | StateField, K extends keyof T>(
      current: () => T,
      key: K,
    ) => {
      let seen = current()[key];
      return (value: string | boolean) => {
        if (this.id !== id) return false;
        const row = current();
        if ("key" in row && !draft.suite.stateSchema?.includes(row))
          return false;
        if (seen !== row[key] && value !== row[key])
          conflict(draft, row, key, row[key]);
        Object.assign(row, { [key]: value });
        seen = row[key];
        draft.dirty = true;
        return true;
      };
    };
    return typeof target === "string"
      ? bind(() => draft.suite, target)
      : bind(() => target.field, target.key);
  }

  addStateField() {
    const fields = (this.suite.stateSchema ??= []);
    let key = "field";
    let n = 1;
    while (fields.some((f) => f.key === key)) key = `field_${n++}`;
    const field: StateField = {
      key,
      label: "New field",
      type: "text",
      required: false,
      defaultValue: "",
    };
    fields.push(field);
    this.markDirty();
    return field;
  }

  /** During an inline edit, two fields may temporarily have the same key. */
  editStateField(field: StateField, change: Partial<StateField> | "remove") {
    const fields = this.suite.stateSchema;
    const index = fields?.indexOf(field) ?? -1;
    if (!fields || index < 0) return false;
    if (change === "remove") {
      if (this.conflicts.some((item) => item.field === field)) return false;
      fields.splice(index, 1);
    } else Object.assign(field, change);
    this.markDirty();
    return true;
  }

  /** An edit targets the content that was opened. A refresh may replace its object. */
  beginEdit(target?: {
    evaluationId: string;
    kind: "question" | "case";
    id: string;
  }) {
    const id = this.id;
    // A list refresh can lag the saved document. Never reinterpret Edit as
    // Add or let a surviving row take the removed row's position.
    let existing: Question | Case | undefined;
    if (target) {
      const items =
        target.kind === "case" ? this.suite.cases : this.suite.questions;
      const index = items.findIndex((item) => item.id === target.id);
      if (id !== target.evaluationId || index < 0)
        throw Error(
          "This item is no longer available. Review the updated list.",
        );
      existing = items[index];
      if (target.kind === "case") this.selected = index;
      else this.current().selectedQuestionId = target.id;
    }
    const baseline = JSON.stringify(this.suite);
    const currentSuite = () => {
      if (id !== this.id || JSON.stringify(this.suite) !== baseline)
        throw Error("The evaluation changed. Cancel and reopen this form.");
      return this.suite;
    };
    return {
      existing,
      apply: (value: Question | Case, scoreLevelsChanged = false) => {
        const suite = currentSuite();
        if ("instructions" in value) {
          upsertQuestion(suite, value, scoreLevelsChanged);
          this.current().selectedQuestionId = value.id;
        } else {
          validateDraftCase(suite, value);
          this.selected = upsertCase(suite, structuredClone(value));
        }
        this.markDirty();
      },
      remove: (kind: "question" | "case", itemId: string) => {
        const suite = currentSuite();
        if (kind === "question") {
          removeQuestion(suite, itemId);
          if (this.current().selectedQuestionId === itemId)
            this.current().selectedQuestionId = undefined;
        } else removeCase(suite, itemId);
        this.selected = Math.min(
          this.selected,
          Math.max(0, suite.cases.length - 1),
        );
        this.markDirty();
      },
    };
  }

  /** Commit only the latest navigation, after all adapter reads are ready. */
  async navigate(
    id: string | null,
    ready: () => Promise<void> = async () => {},
    view: WorkspaceView = { includeRun: false },
    canCommit: () => boolean = () => true,
  ) {
    const version = ++this.navigation;
    let document: EvaluationDocument | null;
    try {
      [document] = await Promise.all([
        id ? this.persistence.read(id, undefined, view) : null,
        ready(),
      ]);
    } catch (error) {
      if (version !== this.navigation || !canCommit()) return false;
      throw error;
    }
    if (version !== this.navigation || !canCommit()) return false;
    // Invalidate reads started on the outgoing page while this navigation waited.
    this.refreshVersion++;
    if (this.reviewing) this.cancelReview();
    if (document) this.receive(document);
    this.currentId = id;
    return document ?? true;
  }

  /** Stale refreshes never restore an earlier route or replace a newer document. */
  async refresh(
    ready: () => Promise<void> = async () => {},
    view: WorkspaceView = { includeRun: false },
  ) {
    const id = this.currentId;
    const navigation = this.navigation;
    const version = ++this.refreshVersion;
    try {
      const [document] = await Promise.all([
        id ? this.persistence.read(id, undefined, view) : null,
        ready(),
      ]);
      if (navigation !== this.navigation || version !== this.refreshVersion)
        return false;
      if (document) {
        this.receive(document);
      }
      return document ?? true;
    } catch (error) {
      if (navigation !== this.navigation || version !== this.refreshVersion)
        return false;
      throw error;
    }
  }

  async save(id: string) {
    const draft = this.drafts.get(id);
    if (!draft) throw Error("Open this evaluation before saving.");
    if (
      draft.conflicts.length ||
      (draft.review && draft.review.status !== "offered")
    )
      throw Error("Resolve the conflicting edits before saving or running.");
    return this.exclusive(id, "save", async () => {
      const snapshot = structuredClone(draft.suite);
      const revision = draft.revision;
      try {
        const saved = await this.persistence.write(id, snapshot, revision);
        this.accept(saved, revision, snapshot);
        return saved;
      } catch (error) {
        if (error instanceof RevisionConflict)
          draft.review = { status: "offered" };
        throw error;
      }
    });
  }

  /** Agent edits share write ownership and reconciliation with human edits. */
  async mutateSaved(
    id: string,
    revision: number,
    edit: (suite: Suite) => void,
    signal?: AbortSignal,
  ) {
    this.requireClean(id);
    return this.exclusive(id, "agent", async () => {
      const current = await this.persistence.read(id, signal);
      // A human may begin editing while the agent's read is pending.
      this.requireClean(id);
      if (revision !== current.revision)
        throw Error(
          "Revision is stale. Read the evaluation and review the latest definition before updating.",
        );
      this.receive(current, true);
      const suite = structuredClone(current.suite);
      edit(suite);
      const saved = await this.persistence.write(id, suite, revision, signal);
      this.accept(saved, revision);
      return saved;
    });
  }

  async changeArchive(
    id: string,
    archived: boolean,
    revision: number,
    signal?: AbortSignal,
  ) {
    this.requireClean(id);
    // A deferred redraw can leave a control for an older saved revision.
    // The store still checks changes from other workspaces atomically.
    const known = this.drafts.get(id);
    if (known && known.revision > revision)
      throw Error(
        "Evaluation changed elsewhere. Review the current archive state.",
      );
    return this.exclusive(id, "archive", async () => {
      const saved = await this.persistence.archive(
        id,
        archived,
        revision,
        signal,
      );
      this.accept(saved, revision);
      return saved;
    });
  }

  private current() {
    const draft = this.currentId && this.drafts.get(this.currentId);
    if (!draft) throw Error("No evaluation is open.");
    return draft;
  }
  private requireClean(id: string) {
    if (this.hasUnsavedChanges(id))
      throw Error(
        "This evaluation has unsaved UI edits. Save them before an agent changes, archives or runs it.",
      );
  }
  private async exclusive(
    id: string,
    kind: WriteKind,
    work: () => Promise<Evaluation>,
  ) {
    if (this.writing.has(id))
      throw Error("This evaluation is being saved. Wait for it to finish.");
    this.writing.add(id);
    this.changed();
    let saved: Evaluation | undefined;
    try {
      saved = await work();
      return saved;
    } finally {
      this.writing.delete(id);
      this.changed(saved, kind);
    }
  }
  private changed(saved?: Evaluation, kind?: WriteKind) {
    for (const listener of this.listeners)
      queueMicrotask(() => {
        if (this.listeners.has(listener)) listener(saved, kind);
      });
  }
  private receive(document: Evaluation, duringWrite = false) {
    const draft = this.drafts.get(document.id);
    if (!draft) {
      const suite = structuredClone(document.suite);
      this.drafts.set(document.id, {
        suite,
        conflicts: [],
        baseline: structuredClone(suite),
        revision: document.revision,
        dirty: false,
        archivedAt: document.archivedAt ?? null,
        selected: 0,
      });
      return;
    }
    if (document.revision < draft.revision) return;
    draft.archivedAt = document.archivedAt ?? null;
    // Refresh cannot decide what was saved while a write is still in flight.
    if (draft.dirty || (!duringWrite && this.writing.has(document.id))) return;
    draft.review = undefined;
    replaceSuite(draft, structuredClone(document.suite));
    draft.baseline = structuredClone(draft.suite);
    draft.revision = document.revision;
    draft.selected = Math.min(
      draft.selected,
      Math.max(0, draft.suite.cases.length - 1),
    );
  }
  private accept(
    saved: Evaluation,
    previousRevision: number,
    submitted?: Suite,
  ) {
    const draft = this.drafts.get(saved.id);
    if (!draft) {
      this.receive(saved);
      return;
    }
    if (draft.revision !== previousRevision) return;
    const suite = structuredClone(saved.suite);
    // On a human Save, even reverting to the old baseline is a new edit
    // if it differs from what was sent. Agent writes start from a clean Draft.
    if (same(draft.suite, submitted ?? draft.baseline))
      replaceSuite(draft, suite);
    else if (!submitted) reconcile(draft, suite);
    draft.review = undefined;
    draft.baseline = structuredClone(saved.suite);
    draft.revision = saved.revision;
    draft.archivedAt = saved.archivedAt ?? null;
    draft.dirty =
      !!draft.conflicts.length || !sameSuite(draft.suite, draft.baseline);
  }
}
