import type { EvaluationWorkspace } from "./workspace.js";
import type { RunView } from "./types.js";
import { WriteRedirects } from "./workbench-refresh.js";

type BrowserStart = "editor" | "sidebar";
interface Options {
  workspace: Pick<
    EvaluationWorkspace,
    "canMutate" | "hasUnsavedChanges" | "isSaving" | "archivedAt"
  > & {
    save(id: string): Promise<{ revision: number }>;
  };
  evaluations(): readonly {
    id: string;
    revision: number;
    latestRun: { status: RunView["status"] } | null;
  }[];
  runningHistoryId(): string | null;
  submit(
    id: string,
    signal?: AbortSignal,
    revision?: number,
  ): Promise<{ id: string }>;
  pending(source: BrowserStart): void;
  accepted(
    id: string,
    runId: string,
    source: BrowserStart,
    canOpen: boolean,
  ): Promise<void>;
}

/** Coordinate the browser's save and pending state. The server owns Run admission. */
export class RunStarter {
  private readonly pending = new Set<string>();
  constructor(
    private readonly options: Options,
    private readonly redirects = new WriteRedirects(),
  ) {}

  /** Navigation cancels only the redirect. Accepted Runs still refresh the list. */
  cancelRedirect() {
    this.redirects.cancel();
  }

  /** A pending start owns its controls until acceptance. Poll for progress
   * reported by the list or the active Results view. */
  needsPolling(id?: string) {
    const active = this.options.runningHistoryId();
    return (
      (active !== null && (id === undefined || active === id)) ||
      this.options
        .evaluations()
        .some(
          (item) =>
            (id === undefined || item.id === id) &&
            item.latestRun?.status === "running",
        )
    );
  }

  private busy(id: string) {
    return this.pending.has(id) || this.needsPolling(id);
  }

  controls(id: string, configured: boolean) {
    const { workspace } = this.options;
    const busy = this.busy(id);
    const hasDraft = workspace.hasUnsavedChanges(id);
    const disabled = busy || workspace.isSaving(id);
    return {
      busy,
      hasDraft,
      sidebarDisabled: disabled || !configured || hasDraft,
      editorDisabled: disabled || !!workspace.archivedAt,
    };
  }

  start(
    id: string,
    source: "agent",
    signal?: AbortSignal,
  ): Promise<{ id: string }>;
  start(id: string, source: BrowserStart): Promise<{ id: string } | undefined>;
  async start(
    id: string,
    source: BrowserStart | "agent",
    signal?: AbortSignal,
  ) {
    const { workspace } = this.options;
    // An agent can start a new Run before the browser has polled a completed one.
    if (source !== "agent" && this.busy(id)) return;
    if (source !== "editor" && !workspace.canMutate(id))
      throw Error(
        source === "agent"
          ? "Save pending UI edits before running."
          : "Finish saving changes before running this jeval.",
      );
    if (source === "agent") return this.options.submit(id, signal);

    this.pending.add(id);
    const mayRedirect = this.redirects.begin();
    try {
      this.options.pending(source);
      const revision =
        source === "editor"
          ? (await workspace.save(id)).revision
          : this.options.evaluations().find((item) => item.id === id)?.revision;
      if (revision === undefined)
        throw Error("Refresh the saved Jeval before starting this Run.");
      const run = await this.options.submit(id, undefined, revision);
      await this.options.accepted(id, run.id, source, mayRedirect());
      return run;
    } finally {
      this.pending.delete(id);
    }
  }
}
