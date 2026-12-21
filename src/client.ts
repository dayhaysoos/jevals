import { reconcileList } from "./evaluation-summary.js";
import { createWorkbenchShell, notify } from "./workbench-presentation.js";
import {
  readRoute,
  selectionPath,
  WorkbenchLocation,
} from "./workbench-location.js";
import { WorkbenchRefresh } from "./workbench-refresh.js";
import { RunStarter } from "./run-start.js";
import { createEvaluationEditor } from "./evaluation-editor.js";
import { Disclosures } from "./disclosures.js";
import "./style.css";
import { type Evaluation, type EvaluationSummary } from "./types.js";
import { createHomePage } from "./home-page.js";
import { EvaluationWorkspace, RevisionConflict } from "./workspace.js";
import { api, workspacePersistence, historyReader } from "./api.js";
import { registerWebMCP } from "./webmcp.js";
import { createResultsPanel } from "./results-panel.js";
import { RunHistoryWorkflow } from "./run-history-workflow.js";
const root = document.querySelector<HTMLDivElement>("#app")!;
let evaluations: EvaluationSummary[] = [];
let tab = "results";
let locationFailure: string | undefined;
const address = new WorkbenchLocation();
const workspace = new EvaluationWorkspace(workspacePersistence);
const runHistory = new RunHistoryWorkflow(historyReader);
let configured = false;
const updates = new WorkbenchRefresh({
  workspace,
  assertCanOpen,
  readList: () => api("/api/evaluations"),
  publish(list, mode) {
    configured = list.configured;
    publishSummaries(list.evaluations, mode === "list");
  },
  pollHistory: (list) => runHistory.needsRefresh(list),
  refreshHistory: () =>
    tab === "results"
      ? runHistory.send({ type: "refresh" })
      : Promise.resolve(),
  render() {
    updateRunControls();
    results.changed();
  },
  warn: (message) => notify(message, true),
});
const runStarter = new RunStarter(
  {
    workspace,
    evaluations: () => evaluations,
    runningHistoryId: () => runHistory.runningEvaluationId,
    submit: (id, signal, revision) =>
      api("/api/runs", "POST", { evaluationId: id, revision }, signal),
    pending: (source) => (source === "editor" ? render() : updateRunControls()),
    async accepted(id, runId, source, canOpen) {
      const showResults =
        canOpen &&
        (source === "sidebar" || (workspace.id === id && tab === "results"));
      const displayed = await updates.afterWrite(
        "Run started.",
        showResults ? () => openPage({ id, runId }) : undefined,
      );
      if (displayed && showResults && source === "sidebar")
        notify("Run started. Results are saved locally.");
    },
  },
  updates.redirects,
);
const disclosures = new Disclosures(() => render());

const shell = createWorkbenchShell(root, disclosures, {
  list: () => ({ evaluations, configured }),
  runStarter,
  redirects: updates.redirects,
  navigate: (id) => void navigate({ id }),
  updateRunControls,
  async created(createdId, open) {
    await updates.afterWrite(
      "Evaluation created.",
      open ? () => openPage({ id: createdId, tab: "definition" }) : undefined,
    );
  },
});
const results = createResultsPanel({
  root,
  runHistory,
  address,
  disclosures,
  navigation: updates.navigation,
  activeEvaluation: () => (tab === "results" ? workspace.id : null),
  render,
});
import.meta.hot?.dispose(results.dispose);

const home = createHomePage(root, () => evaluations, changeArchive);
const editor = createEvaluationEditor(root, workspace, disclosures, {
  render,
  updateRunControls,
  changeArchive,
  submitEditor,
  reviewed: (saved) => publishSummaries(saved, false),
  selectTab: (tab) =>
    void navigate({
      id: workspace.id,
      tab,
      runId: runHistory.snapshot().run?.id,
    }),
});
// Navigation and polling own their next render. A confirmed write and
// its follow-up list read must also reach an already mounted Home.
function publishSummaries(
  change: Evaluation | EvaluationSummary[],
  updateMounted: boolean,
) {
  evaluations = reconcileList(evaluations, change);
  if (!updateMounted) return;
  if (!workspace.id && home.mounted) disclosures.backgroundUpdate();
  else if (!Array.isArray(change) && change.id === workspace.id) {
    const current = evaluations.find((row) => row.id === change.id);
    editor.setTitle(current?.name ?? change.suite.name);
  }
  editor.updateSaveState();
}
const unsubscribeWorkspace = workspace.subscribe((saved, kind) => {
  if (!saved) return editor.updateSaveState();
  editor.saved(saved, kind === "save", tab);
  publishSummaries(saved, true);
});
import.meta.hot?.dispose(unsubscribeWorkspace);
function updateRunControls() {
  shell.refreshSidebar();
  if (workspace.id)
    editor.updateRunButton(runStarter.controls(workspace.id, configured));
}

interface Destination {
  id: string | null;
  tab?: string;
  runId?: string | null;
  questionId?: string | null;
  traceCase?: string | null;
}
async function openPage(
  {
    id,
    tab: nextTab = "results",
    runId = null,
    questionId = null,
    traceCase = null,
  }: Destination,
  push = true,
) {
  if (nextTab === "runs") nextTab = "results";
  if (!["results", "cases", "definition"].includes(nextTab))
    throw Error("Unknown evaluation page.");
  disclosures.cancelNavigation();
  const previousEvaluation = workspace.id;
  const opened = await updates.navigate(id, {
    includeRun: nextTab === "results",
    ...(runId ? { runId } : {}),
  });
  if (!opened) return false;
  locationFailure = undefined;
  tab = nextTab;
  results.pageChanged(opened === true ? null : opened, {
    previousEvaluation,
    questionId,
    traceCase,
    resumeSelection: push,
  });
  editor.pageChanged();
  disclosures.clear();
  address.commit(
    !push
      ? undefined
      : !id
        ? "/"
        : nextTab === "results"
          ? selectionPath(runHistory.snapshot(), traceCase, !!runId)
          : `/evaluations/${encodeURIComponent(id)}/${nextTab}`,
  );
  render({ openLinkedTrace: !!traceCase });
  return true;
}

// Browser links report failures in the page. A tool must receive the failure
// itself, including when its navigation lost to a more recent selection.
async function navigate(destination: Destination) {
  try {
    return await openPage(destination);
  } catch (e) {
    notify((e as Error).message, true);
    return false;
  }
}

function assertCanOpen() {
  if (document.querySelector("dialog[open], :popover-open"))
    throw Error("Close the current dialog first.");
}

async function openForTool(id: string, nextTab: string) {
  assertCanOpen();
  if (
    !(await openPage({ id, tab: nextTab })) ||
    workspace.id !== id ||
    tab !== nextTab
  )
    throw Error("Another navigation took precedence.");
}

async function changeArchive(id: string, archiving: boolean, revision: number) {
  const mayRedirect = archiving ? updates.redirects.begin() : undefined;
  await workspace.changeArchive(id, archiving, revision);
  if (mayRedirect?.() && workspace.id === id) {
    home.showActive();
    if (
      await updates.afterWrite("Evaluation archived.", () =>
        openPage({ id: null }),
      )
    )
      notify("Evaluation archived. Find it under Show → Archived.");
  } else {
    const message = archiving ? "Evaluation archived." : "Evaluation restored.";
    if (
      (await updates.afterWrite(message)) &&
      !archiving &&
      (workspace.id === id || !workspace.id)
    )
      notify(message);
  }
}

function render({ openLinkedTrace = false } = {}) {
  if (disclosures.blocked()) return;
  results.beforeRender();
  if (locationFailure !== undefined) {
    shell.failed(readRoute(location).id, locationFailure, followLocation);
    return;
  }
  if (!workspace.id) {
    shell.mount(null, home.markup());
    home.bind();
    return;
  }
  shell.mount(
    workspace.id,
    editor.markup(tab, runStarter.controls(workspace.id, configured)),
  );
  if (tab === "results")
    results.mount(openLinkedTrace, workspace.suite.cases.length > 0);
  editor.bind();
}
async function submitEditor(action: "save" | "run") {
  const id = workspace.id!;
  const attempt = updates.editorAttempt(id);
  try {
    if (action === "run") await runStarter.start(id, "editor");
    else {
      await workspace.save(id);
      const message = await attempt.saved();
      if (message && attempt.current()) notify(message);
    }
  } catch (error) {
    if (attempt.current()) reportSaveError(error);
  } finally {
    editor.updateSaveState();
  }
}

function reportSaveError(error: unknown) {
  notify(
    error instanceof RevisionConflict
      ? "Evaluation changed elsewhere. Review the latest changes before trying again."
      : (error as Error).message,
    true,
  );
}

function waitForDismissal() {
  if (!disclosures.deferNavigation(() => void followLocation())) return false;
  updates.navigation.cancel();
  return true;
}

async function followLocation() {
  const current = readRoute(location);
  if (current.legacy)
    history.replaceState(
      {},
      "",
      `${location.pathname.replace(/\/runs$/, "/results")}${location.search}${location.hash}`,
    );
  // Back and Forward have already moved the address. Never leave the
  // previous Run's controls active under a failed destination.
  results.cancelSelection();
  if (waitForDismissal()) return;
  try {
    await openPage(current, false);
  } catch (error) {
    // A form may have opened while the page read was pending.
    if (waitForDismissal()) return;
    locationFailure = (error as Error).message;
    render();
  }
}
await followLocation();
window.addEventListener("popstate", () => {
  if (!address.followedFragment()) void followLocation();
});
const poll = setInterval(() => {
  void updates.poll(runStarter.needsPolling());
}, 1500);
import.meta.hot?.dispose(() => clearInterval(poll));
await registerWebMCP({
  workspace,
  startRun: (id, signal) => runStarter.start(id, "agent", signal),
  changed: async () => {
    await updates.afterWrite("Change accepted.");
  },
  open: openForTool,
  authoringDialog: (kind) => editor.authoringForTool(kind, openForTool),
  creationDialog: shell.creationDialog,
  status: (message) => {
    document.documentElement.dataset.webmcpStatus = message;
  },
});
window.addEventListener("beforeunload", (e) => {
  if (workspace.hasUnsavedChanges() || disclosures.hasUnsavedInput()) {
    e.preventDefault();
  }
});
