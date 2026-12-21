import type { RunHistorySnapshot } from "./run-history-workflow.js";
import type { Result } from "./types.js";

type Selection = Pick<
  RunHistorySnapshot,
  "evaluationId" | "run" | "selectedQuestionId"
>;
type Target = {
  evaluationId: string;
  runId: string;
  questionId: string;
  caseId: string;
};
type Payload = Pick<
  Result,
  "latencyMs" | "cost" | "error" | "request" | "response"
>;
type TraceState = { target: Target } & (
  | { status: "waiting" | "loading" }
  | { status: "ready"; data: Payload }
  | { status: "error"; message: string }
);

/** A deep link and a click authorize one read for the same saved selection.
 * A running Run can publish its Case result after the link was opened. */
export class RequestTrace {
  private state?: TraceState;
  private pending?: AbortController;

  constructor(
    private readonly read: (
      runId: string,
      caseId: string,
      signal: AbortSignal,
    ) => Promise<Payload>,
    private readonly changed: () => void,
  ) {}

  clear() {
    this.pending?.abort();
    this.pending = undefined;
    this.state = undefined;
  }

  open(selection: Selection, caseId: string) {
    this.clear();
    const { evaluationId, run, selectedQuestionId: questionId } = selection;
    if (!evaluationId || !run || !run.suite.cases.some((c) => c.id === caseId))
      return;
    this.state = {
      status: "waiting",
      target: { evaluationId, runId: run.id, questionId, caseId },
    };
    return this.sync(selection);
  }

  sync({ evaluationId, run, selectedQuestionId }: Selection) {
    if (!this.state) return;
    const { target } = this.state;
    if (
      !run ||
      evaluationId !== target.evaluationId ||
      run.id !== target.runId ||
      selectedQuestionId !== target.questionId
    ) {
      this.clear();
      return;
    }
    if (this.state.status === "waiting") {
      if (run.results.some((row) => row.case.id === target.caseId)) {
        this.pending = new AbortController();
        this.state = { status: "loading", target };
        void this.load(target, this.pending.signal);
      } else if (run.status !== "running") this.clear();
    }
    return this.state;
  }

  private async load(target: Target, signal: AbortSignal) {
    try {
      const data = await this.read(target.runId, target.caseId, signal);
      if (signal.aborted) return;
      this.state = { status: "ready", target, data };
    } catch (error) {
      if (signal.aborted) return;
      this.state = {
        status: "error",
        target,
        message: error instanceof Error ? error.message : String(error),
      };
    }
    this.pending = undefined;
    this.changed();
  }
}
