import { orderedRunSummaries } from "./run-history.js";
import { previousComparableRun } from "./run-comparison.js";
import type {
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
  | { status: "error"; failure: RunHistoryFailure };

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

export type RunHistoryIntent =
  | { type: "select-question"; questionId: string }
  | { type: "select-run"; runId: string }
  | { type: "select-case"; runId: string; caseId: string }
  | { type: "retry"; target: RunHistoryFailureTarget }
  | { type: "refresh" }
  | { type: "suspend" }
  | { type: "close" };

export interface RunHistoryTransition {
  status: "committed" | "ignored" | "failed";
  snapshot: RunHistorySnapshot;
}

const failure = (
  target: RunHistoryFailureTarget,
  error: unknown,
): RunHistoryFailure => ({
  target,
  detail: error instanceof Error ? error.message : String(error),
  retryable: true,
});

function deepFreeze<T>(value: T): T {
  if (!value || typeof value !== "object" || Object.isFrozen(value))
    return value;
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

const publish = (snapshot: RunHistorySnapshot) =>
  deepFreeze(structuredClone(snapshot));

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
  private published = publish(this.state);
  private listeners = new Set<(snapshot: RunHistorySnapshot) => void>();
  private generation = 0;
  private expandedHistory = false;
  private failedRunId: string | null = null;
  private refreshFailures = new Set<RunHistoryFailureTarget>();
  private controllers = new Map<
    RunHistoryFailureTarget | "refresh",
    AbortController
  >();

  constructor(private readonly reads: RunHistoryReadAdapter) {}

  open(seed: RunHistorySeed) {
    this.abortAll();
    const generation = ++this.generation;
    this.expandedHistory = false;
    this.failedRunId = null;
    this.refreshFailures.clear();
    const selectedQuestionId = this.validQuestionId(
      seed.run,
      seed.selectedQuestionId ?? "",
    );
    this.state = {
      evaluationId: seed.evaluationId,
      runs: orderedRunSummaries(seed.runs),
      cursor: seed.cursor,
      historyStatus: seed.cursor === null ? "ready" : "loading",
      run: seed.run,
      pendingRunId: null,
      selectedQuestionId,
      selectedCase: null,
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
      case "select-question":
        return this.selectQuestion(intent.questionId);
      case "select-run":
        return this.selectRun(intent.runId, null);
      case "select-case":
        return intent.runId === this.state.run?.id
          ? this.selectCurrentCase(intent.runId, intent.caseId)
          : this.selectRun(intent.runId, {
              runId: intent.runId,
              caseId: intent.caseId,
            });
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
    this.failedRunId = null;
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
    this.generation++;
    this.failedRunId = null;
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

  private selectQuestion(questionId: string) {
    const valid = this.validQuestionId(this.state.run, questionId);
    if (!valid || valid === this.state.selectedQuestionId)
      return this.result(valid ? "committed" : "ignored");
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
    this.state = {
      ...this.state,
      selectedCase: { runId, caseId },
    };
    this.emit();
    return this.result("committed");
  }

  private async selectRun(
    runId: string,
    selectedCase: SelectedHistoryCase | null,
  ): Promise<RunHistoryTransition> {
    const evaluationId = this.state.evaluationId;
    if (!evaluationId) return this.result("ignored");
    this.cancel("refresh");
    this.cancel("run");
    const controller = this.controller("run");
    const generation = this.generation;
    this.failedRunId = null;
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
        this.state.selectedQuestionId,
      );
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
        selectedCase: previousDataset === nextDataset ? selectedCase : null,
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
      return this.result("committed");
    } catch (error) {
      if (!this.current(generation, evaluationId) || controller.signal.aborted)
        return this.result("ignored");
      const problem = failure("run", error);
      this.failedRunId = runId;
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
        return this.failedRunId
          ? this.selectRun(this.failedRunId, null)
          : this.result("ignored");
      case "baseline":
        return (await this.loadBaseline(this.generation))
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

  private async loadBaseline(generation: number) {
    const evaluationId = this.state.evaluationId;
    const selectedRun = this.state.run;
    if (!evaluationId || !selectedRun || this.state.historyStatus !== "ready")
      return false;
    const baseline = previousComparableRun(this.state.runs, selectedRun.id);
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
        baseline.id,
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
        baseline: { status: "error", failure: problem },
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

  private async refresh(): Promise<RunHistoryTransition> {
    const evaluationId = this.state.evaluationId;
    if (!evaluationId || this.state.pendingRunId) return this.result("ignored");
    this.cancel("refresh");
    this.cancel("history");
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

    let next = this.state;
    let historyReady = false;
    let evidenceChanged = false;
    let failed = false;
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
      historyReady = next.historyStatus === "ready";
      evidenceChanged = true;
    } else {
      const problem = failure("history", pageResult.reason);
      next = {
        ...next,
        historyStatus: "error",
        failures: this.withFailure(problem, next.failures),
      };
      failed = true;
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
          failures: this.withoutFailure("run", next.failures),
        };
        evidenceChanged = true;
      }
    } else {
      const problem = failure("run", runResult.reason);
      next = {
        ...next,
        failures: this.withFailure(problem, next.failures),
      };
      failed = true;
      this.refreshFailures.add("run");
    }

    if (evidenceChanged) {
      this.cancel("baseline");
      this.cancel("noul-quality");
      next = {
        ...next,
        baseline: historyReady
          ? { status: "idle" }
          : { status: "pending-history" },
        noulQuality: { status: "idle" },
      };
    }
    this.state = next;
    this.emit();
    if (this.state.cursor !== null && this.state.historyStatus !== "error")
      void this.completeHistory(generation);
    else if (this.state.historyStatus === "ready")
      void this.loadSelectionEvidence(generation);
    else if (evidenceChanged) void this.loadNoulQuality(generation);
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
    this.published = publish(this.state);
    for (const listener of this.listeners) listener(this.published);
  }
}
