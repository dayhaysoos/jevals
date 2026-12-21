import type {
  RunHistoryIntent,
  RunHistorySnapshot,
  RunHistoryWorkflow,
} from "./run-history-workflow.js";
import type { RequestTrace } from "./request-trace.js";
import { readRoute, selectionPath } from "./workbench-location.js";

export type ResultsIntent =
  | Exclude<
      RunHistoryIntent,
      { type: "refresh" | "suspend" | "close" | "retry" | "open-trace" }
    >
  | (Extract<RunHistoryIntent, { type: "open-trace" }> & { linked?: boolean })
  | { type: "retry"; target: "run" };

/** The URL remains usable on its own. Only intercept a trace belonging
 * to the currently displayed results. */
export function linkedTrace(
  link: HTMLAnchorElement,
  current: RunHistorySnapshot,
): ResultsIntent | undefined {
  const { id, tab, runId, questionId, traceCase } = readRoute(link);
  if (
    tab === "results" &&
    id === current.evaluationId &&
    runId &&
    runId === current.run?.id &&
    questionId &&
    questionId === current.selectedQuestionId &&
    traceCase
  )
    return {
      type: "open-trace",
      runId,
      questionId,
      caseId: traceCase,
      linked: true,
    };
}

interface PanelPosition {
  focusedOpen: boolean;
  historyOpen?: boolean;
  left: number;
  top: number;
  openInputs?: ReadonlySet<string>;
  technicalOpen?: boolean;
}

function gridKey(history: RunHistorySnapshot) {
  return JSON.stringify([
    history.evaluationId,
    history.run?.datasetKey,
    history.selectedQuestionId,
  ]);
}

/** Keep user selection, deferred renders and restoration in the same order.
 * DOM measurement, focus and animation belong to the browser adapter. */
export class ResultsView {
  private evaluationId?: string | null;
  private runId?: string;
  private suggestedCase: string | null = null;
  private panel?: PanelPosition;
  private hold?: { deferred: boolean; focus?: string | null };
  private focus?: { selector: string; runId: string; grid: string };
  private grid?: string;
  private left = 0;

  constructor(private readonly renderBackground: () => void) {}

  navigate() {
    this.hold = undefined;
    this.focus = undefined;
  }

  changed() {
    if (this.hold) this.hold.deferred = true;
    else this.renderBackground();
  }

  /** Hold redraws until the winning selection can commit the view, trace
   * and location together. A retry carries the original action with it. */
  async select(
    history: RunHistoryWorkflow,
    trace: RequestTrace,
    intent: ResultsIntent,
    focus: string | null = null,
  ) {
    const before = history.snapshot();
    const pending = this.beginSelection();
    try {
      const { status, snapshot, selection } = await history.send(intent);
      if (status === "failed")
        throw Error(
          snapshot.failures.find((f) => f.target === "run")?.detail ??
            "Could not load the selected run.",
        );
      if (
        status !== "committed" ||
        (intent.type === "retry" && !selection) ||
        !snapshot.run ||
        history.snapshot().run?.id !== snapshot.run.id ||
        !pending.commit(snapshot, focus)
      )
        return;
      // A grid action replaces the previous hold, but keeps the current
      // Run, trace and address. Column reads can now redraw immediately.
      if (intent.type === "show-grid" || intent.type === "page-grid")
        return { path: undefined, push: false, traceOnly: false };
      if (selection?.type === "select-run" && selection.view === "run")
        history.grid.show(false);
      const traceCase =
        intent.type === "open-trace" ? intent.caseId : undefined;
      if (traceCase) trace.open(snapshot, traceCase);
      else trace.clear();
      const inspect =
        selection?.type === "inspect-answer"
          ? snapshot.run.suite.questions.find(
              (q) => q.id === snapshot.selectedQuestionId,
            )?.type
          : undefined;
      const reveal = intent.type === "open-trace" && intent.linked;
      return {
        path:
          selectionPath(snapshot, traceCase) +
          (reveal ? "#selected-run-results" : ""),
        push: !!reveal || before.run?.id !== snapshot.run.id,
        reveal,
        inspect,
        traceOnly: !!traceCase && before === snapshot,
      };
    } finally {
      pending.cancel();
    }
  }

  focusMoved(selector: string | null) {
    if (this.hold) this.hold.focus = selector;
    if (this.focus && this.focus.selector !== selector)
      this.focus = selector ? { ...this.focus, selector } : undefined;
  }

  beginSelection() {
    this.focus = undefined;
    const pending = { deferred: false };
    this.hold = pending;
    return {
      commit: (history: RunHistorySnapshot, selector: string | null = null) => {
        if (this.hold !== pending) return false;
        if (this.hold.focus !== undefined) selector = this.hold.focus;
        this.hold = undefined;
        if (selector && history.run)
          this.focus = {
            selector,
            runId: history.run.id,
            grid: gridKey(history),
          };
        return true;
      },
      cancel: () => {
        if (this.hold !== pending) return;
        this.hold = undefined;
        if (pending.deferred) this.renderBackground();
      },
    };
  }

  /** The measured offset still belongs to the outgoing grid. */
  beforeRender(
    history: RunHistorySnapshot,
    outgoingLeft?: number,
    outgoingPanel?: PanelPosition,
  ) {
    // Editor tabs unmount Results. Keep the last visible panel for this Jeval.
    if (history.evaluationId !== this.evaluationId) this.panel = undefined;
    else {
      const panel = outgoingPanel ?? this.panel;
      const sameRun = this.runId === history.run?.id;
      // The grid temporarily unmounts the shared Case inputs.
      if (panel)
        this.panel = {
          ...panel,
          openInputs: sameRun
            ? (panel.openInputs ?? this.panel?.openInputs)
            : undefined,
          technicalOpen: sameRun && panel.technicalOpen,
        };
    }
    const next = gridKey(history);
    if (next !== this.grid || this.runId !== history.run?.id)
      this.suggestedCase = null;
    this.runId = history.run?.id;
    this.evaluationId = history.evaluationId;
    this.left = next === this.grid ? (outgoingLeft ?? this.left) : 0;
    this.grid = next;
    if (
      this.focus &&
      (this.focus.grid !== next || this.focus.runId !== history.run?.id)
    )
      this.focus = undefined;
  }

  /** Later answers can reorder review priority. Keep the first suggestion
   * stable until the author changes Run or Primitive. */
  reviewCase(requested: string | undefined, suggest: () => string | null) {
    return requested ?? (this.suggestedCase ??= suggest());
  }

  get panelPosition() {
    return {
      focusedOpen: this.panel?.focusedOpen ?? false,
      historyOpen: this.panel?.historyOpen ?? false,
      left: this.panel?.left ?? 0,
      top: this.panel?.top ?? 0,
      openInputs: this.panel?.openInputs ?? new Set<string>(),
      technicalOpen: this.panel?.technicalOpen ?? false,
    };
  }

  restore(history: RunHistorySnapshot) {
    const selector = this.focus?.selector;
    if (
      history.historyStatus !== "loading" &&
      history.baseline.status !== "loading" &&
      history.baseline.status !== "pending-history" &&
      history.noulQuality.status !== "loading" &&
      !history.pendingRunId
    )
      this.focus = undefined;
    return { left: this.left, selector };
  }
}
