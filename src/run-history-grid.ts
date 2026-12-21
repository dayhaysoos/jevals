import type {
  RunHistoryReadAdapter,
  RunHistorySnapshot,
} from "./run-history-workflow.js";
import type { RunSummary, RunView } from "./types.js";
import { immutableHistorySnapshot } from "./run-history.js";

const pageSize = 10;
const concurrency = 4;

/** Run views stay outside the history snapshot so a column update never clones every Run. */
export class RunHistoryGrid {
  private history?: RunHistorySnapshot;
  private visible = false;
  private suspended = false;
  private page = 0;
  private columns: RunSummary[] = [];
  private readonly pending = new Map<string, AbortController>();
  private readonly loaded = new Map<string, RunView>();
  private readonly errors = new Map<string, string>();
  private baselineId?: string;

  constructor(
    private readonly reads: Pick<RunHistoryReadAdapter, "runView">,
    private readonly changed: () => void,
    private readonly retryBaseline: () => void,
  ) {}

  private get pageCount() {
    return Math.max(1, Math.ceil((this.history?.runs.length ?? 0) / pageSize));
  }

  snapshot() {
    const errors = new Map(this.errors);
    const baseline =
      this.history?.historyStatus === "ready"
        ? this.history.baseline
        : { status: "pending-history" as const };
    if (baseline.status === "error")
      errors.set(baseline.runId, baseline.failure.detail);
    return {
      visible: this.visible,
      page: this.page,
      pageCount: this.pageCount,
      columns: [...this.columns],
      loaded: new Map(this.loaded),
      errors,
      baseline,
    };
  }

  show(visible: boolean) {
    this.visible = visible;
    this.reconcile();
  }

  move(direction: -1 | 1) {
    this.page += direction;
    this.reconcile();
  }

  retry(id: string) {
    if (id === this.baselineId) {
      if (this.history?.baseline.status === "error") this.retryBaseline();
      return;
    }
    if (this.errors.delete(id)) this.fill();
  }

  sync(
    history: RunHistorySnapshot,
    suspended: boolean,
    baselineId: string | undefined,
  ) {
    this.suspended = suspended;
    if (history.evaluationId !== this.history?.evaluationId) {
      this.stop();
      this.page = 0;
      this.loaded.clear();
      this.errors.clear();
    }
    this.history = history;
    this.baselineId = baselineId;
    if (baselineId) this.errors.delete(baselineId);
    if (history.run) this.remember(history.run);
    if (history.baseline.status === "ready")
      this.remember(history.baseline.run);
    this.reconcile();
  }

  stop() {
    for (const controller of this.pending.values()) controller.abort();
    this.pending.clear();
  }

  private remember(run: RunView) {
    this.errors.delete(run.id);
    this.loaded.delete(run.id);
    this.loaded.set(run.id, run);
    // Keep at most two pages plus the selection and its comparison baseline.
    if (this.loaded.size > pageSize * 2 + 2) {
      for (const id of this.loaded.keys()) {
        if (
          id !== this.history?.run?.id &&
          id !== this.baselineId &&
          !this.columns.some((s) => s.id === id)
        ) {
          this.loaded.delete(id);
          break;
        }
      }
    }
  }

  private reconcile() {
    const history = this.history;
    this.page = Math.max(0, Math.min(this.page, this.pageCount - 1));
    const end = (history?.runs.length ?? 0) - this.page * pageSize;
    const previous = this.columns;
    this.columns =
      history?.runs.slice(Math.max(0, end - pageSize), end).reverse() ?? [];
    if (!this.visible || this.suspended || !history?.run) {
      this.stop();
      return;
    }
    for (const [id, controller] of this.pending) {
      const column = this.columns.find((c) => c.id === id);
      const finished =
        column?.status !== "running" &&
        previous.some((c) => c.id === id && c.status === "running");
      if (
        !column ||
        finished ||
        this.loaded.has(id) ||
        id === this.baselineId
      ) {
        controller.abort();
        this.pending.delete(id);
      }
    }
    for (const column of this.columns) {
      if (
        column.status !== "running" &&
        this.loaded.get(column.id)?.status === "running"
      )
        this.loaded.delete(column.id);
    }
    this.fill();
  }

  private fill() {
    const history = this.history;
    if (
      !this.visible ||
      this.suspended ||
      !history?.evaluationId ||
      !history.run
    )
      return;
    for (const { id } of this.columns) {
      if (this.pending.size >= concurrency) return;
      if (this.loaded.has(id) || this.errors.has(id) || this.pending.has(id))
        continue;
      if (id === this.baselineId) continue;
      const controller = new AbortController();
      this.pending.set(id, controller);
      void this.read(history.evaluationId, id, controller.signal);
    }
  }

  private async read(evaluationId: string, id: string, signal: AbortSignal) {
    try {
      const run = await this.reads.runView(evaluationId, id, signal);
      if (signal.aborted) return;
      if (run.evaluationId !== evaluationId || run.id !== id)
        throw Error("Run not found in this evaluation.");
      this.remember(immutableHistorySnapshot(run));
    } catch (error) {
      if (signal.aborted) return;
      this.errors.set(id, String(error));
    }
    this.pending.delete(id);
    this.fill();
    this.changed();
  }
}
