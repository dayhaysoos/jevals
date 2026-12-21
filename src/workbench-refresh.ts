import type { EvaluationSummary } from "./types.js";
import type { EvaluationWorkspace, WorkspaceView } from "./workspace.js";

interface EvaluationList {
  evaluations: EvaluationSummary[];
  configured: boolean;
}

interface Options {
  workspace: EvaluationWorkspace;
  assertCanOpen?(): void;
  readList(): Promise<EvaluationList>;
  publish(list: EvaluationList, mode: "navigate" | "refresh" | "list"): void;
  refreshHistory(): Promise<unknown>;
  pollHistory?(list: EvaluationSummary[]): boolean;
  render(): void;
  warn(message: string): void;
}

/** Only the latest page read or write can change the destination. A new
 * Results selection cancels both. Polls and list refreshes have their own order. */
export class WorkbenchNavigation {
  private version = 0;

  begin() {
    const version = ++this.version;
    return () => version === this.version;
  }

  cancel() {
    this.version++;
  }
}

// Write-only callers use the same navigation order.
export { WorkbenchNavigation as WriteRedirects };

/** Every list read participates in the same ordering, including reads after
 * Save. A timer tick never displaces an active read. A deliberate action can. */
export class WorkbenchRefresh {
  readonly navigation = new WorkbenchNavigation();
  readonly redirects = this.navigation;
  private version = 0;
  private editorVersion = 0;
  private pending = false;
  private retry = false;

  constructor(private readonly options: Options) {}

  private async read<T>(
    action: (
      ready: () => Promise<EvaluationList>,
      current: () => boolean,
    ) => Promise<T>,
    mode: "navigate" | "refresh" | "list" = "refresh",
  ) {
    const version = ++this.version;
    this.pending = true;
    let list: EvaluationList;
    try {
      const result = await action(
        async () => {
          list = await this.options.readList();
          return list;
        },
        () => version === this.version,
      );
      if (version !== this.version) return mode === "navigate" ? result : false;
      // A navigation can commit between the list and document reads.
      // Refresh the destination on the next tick if this was the latest read.
      this.retry = !result;
      if (result) this.options.publish(list!, mode);
      return result;
    } catch (error) {
      if (mode !== "navigate" && version !== this.version) return false;
      throw error;
    } finally {
      if (version === this.version) this.pending = false;
    }
  }

  navigate(id: string | null, view: WorkspaceView) {
    const current = this.navigation.begin();
    return this.read(
      (ready) =>
        this.options.workspace.navigate(
          id,
          async () => {
            await ready();
          },
          view,
          () => {
            if (!current()) return false;
            // An edit applied while the read was pending is safe to leave.
            this.options.assertCanOpen?.();
            return true;
          },
        ),
      "navigate",
    );
  }

  /** A rejected Save (including the one before Run) never starts a list
   * read. Order editor feedback independently from publishing list data. */
  editorAttempt(id: string) {
    const version = ++this.editorVersion;
    const current = () =>
      this.options.workspace.id === id && version === this.editorVersion;
    return {
      current,
      saved: async () => {
        const displayed = await this.afterWrite(
          "Changes saved.",
          () => this.listOnly(),
          current,
        );
        if (displayed && current())
          return this.options.workspace.dirty
            ? "Snapshot saved. New edits remain unsaved."
            : "Changes saved.";
      },
    };
  }

  listOnly() {
    return this.read(async (ready) => {
      await ready();
      return true;
    }, "list");
  }

  private async refresh(poll = false) {
    const check = poll && !this.retry && this.options.pollHistory;
    const accepted = await this.read((ready, current) =>
      this.options.workspace.refresh(async () => {
        if (!check) {
          await Promise.all([ready(), this.options.refreshHistory()]);
          return;
        }
        // Use the fresh list so a new Run or its last update cannot be missed.
        const { evaluations } = await ready();
        if (current() && check(evaluations))
          await this.options.refreshHistory();
      }),
    );
    if (accepted) this.options.render();
    return !!accepted;
  }

  /** Only call after confirmation. Never retry a write or an old route. */
  async afterWrite(
    confirmation: string,
    display = () => this.refresh(),
    mayWarn = () => true,
  ) {
    try {
      return await display();
    } catch (error) {
      this.retry = true;
      if (mayWarn())
        this.options.warn(
          `${confirmation} Could not refresh the display. Retrying. ${(error as Error).message}`,
        );
      return false;
    }
  }

  async poll(needed: boolean) {
    if (this.pending || !(needed || this.retry)) return;
    try {
      await this.refresh(true);
    } catch {
      this.options.warn("Could not refresh results. Check the local server.");
    }
  }
}
