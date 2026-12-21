import { RunHistoryGrid } from "./run-history-grid.js";
import {
  immutableHistorySnapshot,
  orderedRunSummaries,
} from "./run-history.js";
import { previousComparableRun } from "./run-comparison.js";
import type {
  EvaluationSummary,
  NoulQualityHistory,
  RunHistoryPage,
  RunSummary,
  RunView,
} from "./types.js";

export interface RunHistoryReadAdapter {
  historyPage(
    evaluationId: string,
    cursor: number | undefined,
    signal: AbortSignal,
  ): Promise<RunHistoryPage>;
  runView(
    evaluationId: string,
    runId: string,
    signal: AbortSignal,
  ): Promise<RunView>;
  noulQuality(
    evaluationId: string,
    questionId: string,
    datasetKey: string,
    signal: AbortSignal,
  ): Promise<NoulQualityHistory>;
}

export interface RunHistorySeed {
  evaluationId: string;
  runs: RunSummary[];
  cursor: number | null;
  run: RunView | null;
  selectedQuestionId?: string | null;
  resumeSelection?: boolean;
}

export type RunHistoryFailureTarget =
  "history" | "run" | "baseline" | "noul-quality";

export interface RunHistoryFailure {
  target: RunHistoryFailureTarget;
  detail: string;
  retryable: boolean;
}

export type BaselineState =
  | { status: "idle" | "pending-history" | "loading" | "none" }
  | { status: "ready"; run: RunView }
  | { status: "error"; runId: string; failure: RunHistoryFailure };

export type NoulQualityState =
  | { status: "idle" | "loading" }
  | { status: "ready"; history: NoulQualityHistory }
  | { status: "error"; failure: RunHistoryFailure };

export interface SelectedHistoryCase {
  runId: string;
  caseId: string;
}

export interface RunHistorySnapshot {
  evaluationId: string | null;
  runs: RunSummary[];
  cursor: number | null;
  historyStatus: "idle" | "loading" | "ready" | "error";
  run: RunView | null;
  pendingRunId: string | null;
  selectedQuestionId: string;
  selectedCase: SelectedHistoryCase | null;
  baseline: BaselineState;
  noulQuality: NoulQualityState;
  failures: RunHistoryFailure[];
}

export type RunSelection =
  | { type: "select-run"; runId: string; view?: "run" }
  | { type: "select-case"; runId: string; caseId: string }
  | {
      type: "inspect-answer";
      runId: string;
      questionId: string;
      caseId: string;
    };

export type RunHistoryIntent =
  | RunSelection
  | { type: "show-grid"; visible: boolean }
  | { type: "page-grid"; direction: -1 | 1 }
  | { type: "open-trace"; runId: string; questionId: string; caseId: string }
  | { type: "select-question"; questionId: string }
  | { type: "retry"; target: RunHistoryFailureTarget }
  | { type: "refresh" }
  | { type: "suspend" }
  | { type: "close" };

export interface RunHistoryTransition {
  status: "committed" | "ignored" | "failed";
  snapshot: RunHistorySnapshot;
  /** Only an explicit Run selection, including its retry, commits navigation. */
  selection?: RunSelection;
}

const failure = (
  target: RunHistoryFailureTarget,
  error: unknown,
): RunHistoryFailure => ({
  target,
  detail: error instanceof Error ? error.message : String(error),
  retryable: true,
});

/** Owns Run-history selection and async lifecycle; DOM, URLs and motion stay outside. */
export class RunHistoryWorkflow {
  private state: RunHistorySnapshot = {
    evaluationId: null,
    runs: [],
    cursor: null,
    historyStatus: "idle",
    run: null,
    pendingRunId: null,
    selectedQuestionId: "",
    selectedCase: null,
    baseline: { status: "idle" },
    noulQuality: { status: "idle" },
    failures: [],
  };
  private published = immutableHistorySnapshot(this.state);
  private listeners = new Set<(snapshot: RunHistorySnapshot) => void>();
  private generation = 0;
  private suspended = false;
  private expandedHistory = false;
  private failedSelection: RunSelection | null = null;
  private refreshFailures = new Set<RunHistoryFailureTarget>();
  private controllers = new Map<
    RunHistoryFailureTarget | "refresh",
    AbortController
  >();

  private readonly historyGrid: RunHistoryGrid;
  get grid(): Pick<RunHistoryGrid, "snapshot" | "show" | "move" | "retry"> {
    return this.historyGrid;
  }

  constructor(private readonly reads: RunHistoryReadAdapter) {
    this.historyGrid = new RunHistoryGrid(
      reads,
      () => this.notify(),
      () => {
        void this.send({ type: "retry", target: "baseline" });
      },
    );
  }

  /** Reserve the potential column during pagination, but only compare
   * after all summaries are available. */
  private baselineId(state: RunHistorySnapshot) {
    return state.run && state.historyStatus !== "error"
      ? previousComparableRun(state.runs, state.run.id)?.id
      : undefined;
  }

  private baselineAfterRefresh(next: RunHistorySnapshot): BaselineState {
    if (next.historyStatus !== "ready") return { status: "pending-history" };
    const previous = next.baseline;
    // A poll for Run progress must not implicitly retry a failed comparison.
    if (previous.status === "error" && previous.runId === this.baselineId(next))
      return previous;
    return { status: "idle" };
  }

  open(seed: RunHistorySeed) {
    this.abortAll();
    this.suspended = false;
    const generation = ++this.generation;
    this.expandedHistory = false;
    this.failedSelection = null;
    this.refreshFailures.clear();
    // A direct Run link defaults to its first Primitive. In-app returns
    // can resume a selection only within the same Jeval.
    const resume =
      seed.resumeSelection && this.state.evaluationId === seed.evaluationId;
    const selectedQuestionId = this.validQuestionId(
      seed.run,
      seed.selectedQuestionId ?? (resume ? this.state.selectedQuestionId : ""),
    );
    const resumeCase =
      this.state.evaluationId === seed.evaluationId &&
      this.state.run?.id === seed.run?.id &&
      this.state.selectedQuestionId === selectedQuestionId;
    this.state = {
      evaluationId: seed.evaluationId,
      runs: orderedRunSummaries(seed.runs),
      cursor: seed.cursor,
      historyStatus: seed.cursor === null ? "ready" : "loading",
      run: seed.run,
      pendingRunId: null,
      selectedQuestionId,
      selectedCase: resumeCase ? this.state.selectedCase : null,
      baseline:
        seed.cursor === null
          ? { status: "idle" }
          : { status: "pending-history" },
      noulQuality: { status: "idle" },
      failures: [],
    };
    this.emit();
    if (seed.cursor === null) {
      void this.loadSelectionEvidence(generation);
    } else {
      void this.completeHistory(generation);
    }
  }

  snapshot(): RunHistorySnapshot {
    return this.published;
  }

  /** Suspended snapshots preserve selection but no longer receive progress. */
  get runningEvaluationId() {
    const { evaluationId, run, runs } = this.state;
    if (this.suspended || !evaluationId) return null;
    return run?.status === "running" ||
      runs.some((row) => row.status === "running")
      ? evaluationId
      : null;
  }

  /** Another Jeval can keep sidebar polling active. A completed Run is
   * immutable, but its detail can still lag the status in the list. */
  needsRefresh(list: readonly EvaluationSummary[]) {
    const { evaluationId, runs } = this.state;
    if (this.suspended || !evaluationId) return false;
    if (this.runningEvaluationId) return true;
    const latest = list.find((row) => row.id === evaluationId)?.latestRun;
    const known = runs.at(-1);
    return latest?.id !== known?.id || latest?.status !== known?.status;
  }

  subscribe(listener: (snapshot: RunHistorySnapshot) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async send(intent: RunHistoryIntent): Promise<RunHistoryTransition> {
    switch (intent.type) {
      case "close":
        this.close();
        return this.result("committed");
      case "suspend":
        this.suspend();
        return this.result("committed");
      case "show-grid":
      case "page-grid":
        // A later view choice supersedes an in-flight selection. An
        // already failed header click still owns its explicit Retry.
        if (this.state.pendingRunId && this.keepDisplayedRun()) this.emit();
        if (intent.type === "show-grid") this.historyGrid.show(intent.visible);
        else this.historyGrid.move(intent.direction);
        return this.result("committed");
      case "select-question":
        return this.selectQuestion(intent.questionId);
      case "open-trace":
        if (
          this.state.run?.id !== intent.runId ||
          this.state.selectedQuestionId !== intent.questionId ||
          !this.state.run.suite.cases.some((c) => c.id === intent.caseId)
        )
          return this.result("ignored");
        if (this.keepDisplayedRun()) this.emit();
        return this.result("committed");
      case "select-run":
      case "inspect-answer":
        return this.selectRun(intent);
      case "select-case":
        return intent.runId === this.state.run?.id
          ? this.selectCurrentCase(intent.runId, intent.caseId)
          : this.selectRun(intent);
      case "retry":
        return this.retry(intent.target);
      case "refresh":
        return this.refresh();
    }
  }

  private result(status: RunHistoryTransition["status"]): RunHistoryTransition {
    return { status, snapshot: this.published };
  }

  private close() {
    this.abortAll();
    this.generation++;
    this.expandedHistory = false;
    this.failedSelection = null;
    this.refreshFailures.clear();
    this.state = {
      evaluationId: null,
      runs: [],
      cursor: null,
      historyStatus: "idle",
      run: null,
      pendingRunId: null,
      selectedQuestionId: "",
      selectedCase: null,
      baseline: { status: "idle" },
      noulQuality: { status: "idle" },
      failures: [],
    };
    this.emit();
  }

  private suspend() {
    this.abortAll();
    this.suspended = true;
    this.generation++;
    this.failedSelection = null;
    this.refreshFailures.clear();
    this.state = {
      ...this.state,
      pendingRunId: null,
      historyStatus:
        this.state.historyStatus === "loading"
          ? "idle"
          : this.state.historyStatus,
      baseline:
        this.state.baseline.status === "loading"
          ? { status: "idle" }
          : this.state.baseline,
      noulQuality:
        this.state.noulQuality.status === "loading"
          ? { status: "idle" }
          : this.state.noulQuality,
    };
    this.emit();
  }

  /** A choice on the displayed Run also supersedes a pending Run read. */
  private keepDisplayedRun() {
    this.cancel("run");
    if (!this.state.pendingRunId && !this.failedSelection) return false;
    this.failedSelection = null;
    this.state = {
      ...this.state,
      pendingRunId: null,
      failures: this.withoutFailure("run"),
    };
    return true;
  }

  private selectQuestion(questionId: string) {
    const valid = this.validQuestionId(this.state.run, questionId);
    if (!valid) return this.result("ignored");
    const cancelled = this.keepDisplayedRun();
    if (valid === this.state.selectedQuestionId) {
      if (cancelled) this.emit();
      return this.result("committed");
    }
    this.cancel("noul-quality");
    this.state = {
      ...this.state,
      selectedQuestionId: valid,
      selectedCase: null,
      noulQuality: { status: "idle" },
      failures: this.withoutFailure("noul-quality"),
    };
    this.emit();
    void this.loadNoulQuality(this.generation);
    return this.result("committed");
  }

  private selectCurrentCase(runId: string, caseId: string) {
    this.keepDisplayedRun();
    this.state = {
      ...this.state,
      selectedCase: { runId, caseId },
    };
    this.emit();
    return this.result("committed");
  }

  private async selectRun(
    selection: RunSelection,
  ): Promise<RunHistoryTransition> {
    const { runId } = selection;
    const evaluationId = this.state.evaluationId;
    if (!evaluationId) return this.result("ignored");
    this.cancel("refresh");
    this.cancel("run");
    const controller = this.controller("run");
    const generation = this.generation;
    this.failedSelection = null;
    this.refreshFailures.delete("run");
    this.state = {
      ...this.state,
      pendingRunId: runId,
      failures: this.withoutFailure("run"),
    };
    this.emit();
    try {
      const run = await this.reads.runView(
        evaluationId,
        runId,
        controller.signal,
      );
      if (!this.current(generation, evaluationId) || controller.signal.aborted)
        return this.result("ignored");
      const previousDataset = this.summary(this.state.run?.id)?.datasetKey;
      const nextDataset = this.summary(run.id)?.datasetKey;
      const selectedQuestionId = this.validQuestionId(
        run,
        selection.type === "inspect-answer"
          ? selection.questionId
          : this.state.selectedQuestionId,
      );
      const selectedCase =
        (selection.type === "select-case" && previousDataset === nextDataset) ||
        (selection.type === "inspect-answer" &&
          selectedQuestionId === selection.questionId)
          ? { runId, caseId: selection.caseId }
          : null;
      const preserveNoulQuality =
        previousDataset === nextDataset &&
        selectedQuestionId === this.state.selectedQuestionId &&
        this.state.noulQuality.status === "ready";
      this.cancel("baseline");
      if (!preserveNoulQuality) this.cancel("noul-quality");
      this.state = {
        ...this.state,
        run,
        pendingRunId: null,
        selectedQuestionId,
        selectedCase,
        baseline:
          this.state.historyStatus === "ready"
            ? { status: "idle" }
            : { status: "pending-history" },
        noulQuality: preserveNoulQuality
          ? this.state.noulQuality
          : { status: "idle" },
      };
      this.emit();
      if (this.state.historyStatus === "ready") {
        void this.loadBaseline(generation);
        if (!preserveNoulQuality) void this.loadNoulQuality(generation);
      }
      return { ...this.result("committed"), selection };
    } catch (error) {
      if (!this.current(generation, evaluationId) || controller.signal.aborted)
        return this.result("ignored");
      const problem = failure("run", error);
      this.failedSelection = selection;
      this.state = {
        ...this.state,
        pendingRunId: null,
        failures: this.withFailure(problem),
      };
      this.emit();
      return this.result("failed");
    }
  }

  private async retry(target: RunHistoryFailureTarget) {
    switch (target) {
      case "history":
        if (this.refreshFailures.has("history")) return this.refresh();
        if (this.state.cursor === null) return this.result("ignored");
        this.state = {
          ...this.state,
          historyStatus: "loading",
          failures: this.withoutFailure("history"),
        };
        this.emit();
        return (await this.completeHistory(this.generation))
          ? this.result("committed")
          : this.result("failed");
      case "run":
        if (this.refreshFailures.has("run")) return this.refresh();
        return this.failedSelection
          ? this.selectRun(this.failedSelection)
          : this.result("ignored");
      case "baseline":
        return (await this.loadBaseline(this.generation, true))
          ? this.result("committed")
          : this.result("failed");
      case "noul-quality":
        return (await this.loadNoulQuality(this.generation))
          ? this.result("committed")
          : this.result("failed");
    }
  }

  private async completeHistory(generation: number) {
    const evaluationId = this.state.evaluationId;
    if (!evaluationId) return false;
    this.cancel("history");
    const controller = this.controller("history");
    this.state = {
      ...this.state,
      historyStatus: "loading",
      baseline: { status: "pending-history" },
      failures: this.withoutFailure("history"),
    };
    this.emit();
    try {
      while (
        this.current(generation, evaluationId) &&
        !controller.signal.aborted &&
        this.state.cursor !== null
      ) {
        const before = this.state.cursor;
        const page = await this.reads.historyPage(
          evaluationId,
          before,
          controller.signal,
        );
        if (
          !this.current(generation, evaluationId) ||
          controller.signal.aborted ||
          before !== this.state.cursor
        )
          return false;
        const seen = new Set(this.state.runs.map((run) => run.id));
        this.state = {
          ...this.state,
          runs: orderedRunSummaries([
            ...this.state.runs,
            ...page.runs.filter((run) => !seen.has(run.id)),
          ]),
          cursor: page.nextCursor,
        };
        this.expandedHistory = true;
        this.emit();
      }
      if (!this.current(generation, evaluationId) || controller.signal.aborted)
        return false;
      this.state = {
        ...this.state,
        historyStatus: "ready",
        failures: this.withoutFailure("history"),
      };
      this.emit();
      await this.loadSelectionEvidence(generation);
      return true;
    } catch (error) {
      if (!this.current(generation, evaluationId) || controller.signal.aborted)
        return false;
      const problem = failure("history", error);
      this.state = {
        ...this.state,
        historyStatus: "error",
        baseline: { status: "pending-history" },
        failures: this.withFailure(problem),
      };
      this.emit();
      return false;
    }
  }

  private async loadSelectionEvidence(generation: number) {
    await Promise.all([
      this.loadBaseline(generation),
      this.loadNoulQuality(generation),
    ]);
  }

  private async loadBaseline(generation: number, retry = false) {
    if (!retry && this.state.baseline.status === "error") return false;
    const evaluationId = this.state.evaluationId;
    const selectedRun = this.state.run;
    if (!evaluationId || !selectedRun || this.state.historyStatus !== "ready")
      return false;
    const baseline = this.baselineId(this.state);
    this.cancel("baseline");
    if (!baseline) {
      this.state = {
        ...this.state,
        baseline: { status: "none" },
        failures: this.withoutFailure("baseline"),
      };
      this.emit();
      return true;
    }
    const controller = this.controller("baseline");
    const selectedId = selectedRun.id;
    this.state = {
      ...this.state,
      baseline: { status: "loading" },
      failures: this.withoutFailure("baseline"),
    };
    this.emit();
    try {
      const run = await this.reads.runView(
        evaluationId,
        baseline,
        controller.signal,
      );
      if (
        !this.current(generation, evaluationId) ||
        controller.signal.aborted ||
        this.state.run?.id !== selectedId
      )
        return false;
      this.state = { ...this.state, baseline: { status: "ready", run } };
      this.emit();
      return true;
    } catch (error) {
      if (!this.current(generation, evaluationId) || controller.signal.aborted)
        return false;
      const problem = failure("baseline", error);
      this.state = {
        ...this.state,
        baseline: { status: "error", runId: baseline, failure: problem },
        failures: this.withFailure(problem),
      };
      this.emit();
      return false;
    }
  }

  private async loadNoulQuality(generation: number) {
    const evaluationId = this.state.evaluationId;
    const run = this.state.run;
    const question = run?.suite.questions.find(
      (candidate) => candidate.id === this.state.selectedQuestionId,
    );
    const summary = this.summary(run?.id);
    this.cancel("noul-quality");
    if (!evaluationId || !run || question?.type !== "noul" || !summary) {
      this.state = {
        ...this.state,
        noulQuality: { status: "idle" },
        failures: this.withoutFailure("noul-quality"),
      };
      this.emit();
      return true;
    }
    const controller = this.controller("noul-quality");
    const selectedId = run.id;
    const questionId = question.id;
    this.state = {
      ...this.state,
      noulQuality: { status: "loading" },
      failures: this.withoutFailure("noul-quality"),
    };
    this.emit();
    try {
      const history = await this.reads.noulQuality(
        evaluationId,
        questionId,
        summary.datasetKey,
        controller.signal,
      );
      if (
        !this.current(generation, evaluationId) ||
        controller.signal.aborted ||
        this.state.run?.id !== selectedId ||
        this.state.selectedQuestionId !== questionId
      )
        return false;
      this.state = {
        ...this.state,
        noulQuality: { status: "ready", history },
      };
      this.emit();
      return true;
    } catch (error) {
      if (!this.current(generation, evaluationId) || controller.signal.aborted)
        return false;
      const problem = failure("noul-quality", error);
      this.state = {
        ...this.state,
        noulQuality: { status: "error", failure: problem },
        failures: this.withFailure(problem),
      };
      this.emit();
      return false;
    }
  }

  private refreshBaseline(next: RunHistorySnapshot) {
    const previous = this.state;
    const id = this.baselineId(next);
    if (
      next.historyStatus !== "ready" ||
      previous.historyStatus !== "ready" ||
      next.run?.id !== previous.run?.id ||
      id !== this.baselineId(previous)
    )
      return true;
    if (!id || previous.baseline.status === "error") return false;
    // Leave a slow read alone until it finishes or the Run completes.
    const status = next.runs.find((row) => row.id === id)?.status;
    if (status !== this.summary(id)?.status) return true;
    return (
      previous.baseline.status === "ready" &&
      previous.baseline.run.status === "running"
    );
  }

  private refreshQuality(next: RunHistorySnapshot) {
    const previous = this.state;
    if (
      next.run?.id !== previous.run?.id ||
      next.selectedQuestionId !== previous.selectedQuestionId ||
      next.historyStatus !== previous.historyStatus
    )
      return true;
    // Noul history spans all matching Runs. New and finished Runs must
    // invalidate in-flight reads. Repeated progress ticks can wait for one.
    const dataset = next.run?.datasetKey;
    const before = previous.runs.filter((row) => row.datasetKey === dataset);
    const after = next.runs.filter((row) => row.datasetKey === dataset);
    if (
      before.length !== after.length ||
      after.some(
        (row, i) => row.id !== before[i].id || row.status !== before[i].status,
      ) ||
      previous.run?.status !== next.run?.status
    )
      return true;
    return (
      previous.noulQuality.status !== "loading" &&
      (next.run?.status === "running" ||
        after.some((row) => row.status === "running"))
    );
  }

  private async refresh(): Promise<RunHistoryTransition> {
    const evaluationId = this.state.evaluationId;
    if (!evaluationId || this.state.pendingRunId) return this.result("ignored");
    this.cancel("refresh");
    const controller = this.controller("refresh");
    this.refreshFailures.clear();
    const generation = this.generation;
    const selectedId = this.state.run?.id;
    const pageRead = this.reads.historyPage(
      evaluationId,
      undefined,
      controller.signal,
    );
    const [pageResult, runResult] = await Promise.allSettled([
      pageRead,
      selectedId
        ? this.reads.runView(evaluationId, selectedId, controller.signal)
        : pageRead.then(
            (page) => {
              const newest = orderedRunSummaries(page.runs).at(-1);
              return newest
                ? this.reads.runView(evaluationId, newest.id, controller.signal)
                : null;
            },
            () => null,
          ),
    ]);
    if (!this.current(generation, evaluationId) || controller.signal.aborted)
      return this.result("ignored");

    // A Run selection can supersede this refresh. Keep the older pages
    // loading until this response takes ownership of the history cursor.
    this.cancel("history");
    let next = this.state;
    let refreshed = false;
    // A failed poll still reports failure when the visible Retry belongs
    // to a different Run selection.
    const failed =
      pageResult.status === "rejected" || runResult.status === "rejected";
    if (pageResult.status === "fulfilled") {
      const page = pageResult.value;
      const previous = new Set(next.runs.map((item) => item.id));
      const overlaps = page.runs.some((item) => previous.has(item.id));
      const preserveExpanded = this.expandedHistory && overlaps;
      const head = new Set(page.runs.map((item) => item.id));
      next = {
        ...next,
        runs: orderedRunSummaries(
          preserveExpanded
            ? [...page.runs, ...next.runs.filter((item) => !head.has(item.id))]
            : page.runs,
        ),
        cursor: preserveExpanded ? next.cursor : page.nextCursor,
        historyStatus:
          preserveExpanded && next.cursor === null
            ? "ready"
            : page.nextCursor === null
              ? "ready"
              : "loading",
        failures: this.withoutFailure("history", next.failures),
      };
      this.expandedHistory = preserveExpanded;
      refreshed = true;
    } else {
      const problem = failure("history", pageResult.reason);
      next = {
        ...next,
        historyStatus: "error",
        failures: this.withFailure(problem, next.failures),
      };
      this.refreshFailures.add("history");
    }

    if (runResult.status === "fulfilled") {
      const run = runResult.value;
      if (run) {
        next = {
          ...next,
          run,
          selectedQuestionId: this.validQuestionId(
            run,
            next.selectedQuestionId,
          ),
          failures: this.failedSelection
            ? next.failures
            : this.withoutFailure("run", next.failures),
        };
        refreshed = true;
      }
    } else if (!this.failedSelection) {
      const problem = failure("run", runResult.reason);
      next = {
        ...next,
        failures: this.withFailure(problem, next.failures),
      };
      this.refreshFailures.add("run");
    }

    const baselineChanged = refreshed && this.refreshBaseline(next);
    const qualityChanged = refreshed && this.refreshQuality(next);
    if (baselineChanged) {
      this.cancel("baseline");
      next = { ...next, baseline: this.baselineAfterRefresh(next) };
    }
    if (qualityChanged) {
      this.cancel("noul-quality");
      next = { ...next, noulQuality: { status: "idle" } };
    }
    this.state = next;
    this.emit();
    if (this.state.cursor !== null && this.state.historyStatus !== "error")
      void this.completeHistory(generation);
    else {
      if (baselineChanged) void this.loadBaseline(generation);
      if (qualityChanged) void this.loadNoulQuality(generation);
    }
    return this.result(failed ? "failed" : "committed");
  }

  private validQuestionId(run: RunView | null, requested: string) {
    if (!run) return "";
    return run.suite.questions.some((question) => question.id === requested)
      ? requested
      : (run.suite.questions[0]?.id ?? "");
  }

  private summary(runId: string | undefined) {
    return this.state.runs.find((run) => run.id === runId);
  }

  private current(generation: number, evaluationId: string) {
    return (
      generation === this.generation && this.state.evaluationId === evaluationId
    );
  }

  private controller(target: RunHistoryFailureTarget | "refresh") {
    const controller = new AbortController();
    this.controllers.set(target, controller);
    return controller;
  }

  private cancel(target: RunHistoryFailureTarget | "refresh") {
    this.controllers.get(target)?.abort();
    this.controllers.delete(target);
  }

  private abortAll() {
    this.historyGrid.stop();
    for (const controller of this.controllers.values()) controller.abort();
    this.controllers.clear();
  }

  private withoutFailure(
    target: RunHistoryFailureTarget,
    failures = this.state.failures,
  ) {
    return failures.filter((item) => item.target !== target);
  }

  private withFailure(
    problem: RunHistoryFailure,
    failures = this.state.failures,
  ) {
    return [
      ...failures.filter((item) => item.target !== problem.target),
      problem,
    ];
  }

  private emit() {
    this.published = immutableHistorySnapshot(this.state);
    this.historyGrid.sync(
      this.published,
      this.suspended,
      this.baselineId(this.published),
    );
    this.notify();
  }

  private notify() {
    for (const listener of this.listeners) listener(this.published);
  }
}
