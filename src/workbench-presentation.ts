import { creationDialogMarkup, bindCreationDialog } from "./creation-dialog.js";
import type { Disclosures } from "./disclosures.js";
import type { WriteRedirects } from "./workbench-refresh.js";
import { esc } from "./question-presentation.js";
import type { EvaluationSummary } from "./types.js";
import type { RunStarter } from "./run-start.js";

export function sidebarMarkup(
  evaluations: EvaluationSummary[],
  activeId: string | null,
) {
  return evaluations
    .filter((item) => !item.archivedAt)
    .map(
      ({ id }) =>
        `<div class="sidebar-evaluation ${activeId === id ? "selected" : ""}"><a href="/evaluations/${encodeURIComponent(id)}/results" data-evaluation="${esc(id)}" class="nav-evaluation"><span></span><small></small></a><button type="button" class="sidebar-run" data-sidebar-run="${esc(id)}"></button></div>`,
    )
    .join("");
}

/** Use the same saved summary for the visible name, counts and accessible
 * Run label. Update mounted controls without replacing a focused Draft. */
export function updateSidebar(
  root: HTMLElement,
  evaluations: EvaluationSummary[],
  configured: boolean,
  starter: Pick<RunStarter, "controls">,
) {
  const byId = new Map(evaluations.map((item) => [item.id, item]));
  for (const button of root.querySelectorAll<HTMLButtonElement>(
    "[data-sidebar-run]",
  )) {
    const id = button.dataset.sidebarRun!;
    const item = byId.get(id);
    if (!item) {
      button.disabled = true;
      continue;
    }
    const row = button.closest(".sidebar-evaluation")!;
    const name = row.querySelector(".nav-evaluation span")!;
    const counts = row.querySelector(".nav-evaluation small")!;
    const label = `${item.questionCount} primitive${item.questionCount === 1 ? "" : "s"} · ${item.caseCount} cases`;
    if (name.textContent !== item.name) name.textContent = item.name;
    if (counts.textContent !== label) counts.textContent = label;
    const { busy, hasDraft, sidebarDisabled } = starter.controls(
      id,
      configured,
    );
    button.disabled = sidebarDisabled;
    button.classList.toggle("is-running", busy);
    button.setAttribute(
      "aria-label",
      `${busy ? "Running" : "Run saved"} ${item.name}`,
    );
    button.title = busy
      ? "Running…"
      : hasDraft
        ? "Save changes before running"
        : !configured
          ? "Configure an API key to run"
          : `Run saved ${item.name}`;
    if (button.getAttribute("aria-busy") !== String(busy)) {
      button.setAttribute("aria-busy", String(busy));
      button.innerHTML = busy
        ? '<span class="run-spinner" aria-hidden="true"></span>'
        : '<svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14l11-7z" fill="currentColor"/></svg>';
    }
  }
}

export function notify(message: string, error = false) {
  const el = document.querySelector<HTMLElement>("#notice");
  if (!el) return;
  el.textContent = message;
  el.className = error ? "notice error" : "notice";
}

export type ChangeArchive = (
  id: string,
  archiving: boolean,
  revision: number,
) => Promise<void>;

/** Each button acts on the revision that the author saw. A replaced control
 * cannot report an error or re-enable an action on the new page. */
export function bindArchiveButton(
  button: HTMLButtonElement,
  id: string,
  revision: number,
  change: ChangeArchive,
  refresh?: () => void,
) {
  const archiving = button.dataset.action === "archive";
  button.dataset.revision = String(revision);
  button.onclick = async () => {
    if (!button.isConnected || button.disabled) return;
    button.disabled = true;
    try {
      await change(id, archiving, revision);
    } catch (error) {
      if (!button.isConnected) return;
      notify((error as Error).message, true);
      if (refresh) refresh();
      else button.disabled = false;
    }
  };
}

function glossaryMarkup() {
  const terms = [
    [
      "Jeval",
      "A saved evaluation: typed primitives, example cases, reference answers, and run history.",
    ],
    [
      "Primitive",
      "One Noul, Choice, or Score judgment. TypeSafe serializes these in the questions field of its request.",
    ],
    [
      "Case and state",
      "A case is one example to test. Its state is the content all primitives in that example evaluate.",
    ],
    [
      "Noul",
      "A yes/no judgment, returned as a probability of yes. The primitive’s threshold determines the predicted answer.",
    ],
    [
      "Choice",
      "A selection from named options with no required order, returned with probabilities and confidence.",
    ],
    [
      "Score",
      "A rating on ordered descriptive levels, numbered from zero. Scores can fall between levels.",
    ],
    [
      "Expected answer",
      "Your reference answer, set before running: yes/no for Noul, an option label for Choice, or a numeric score for Score. It is compared with Jev’s actual answer.",
    ],
    [
      "Tolerance",
      "The allowed distance from an expected score. Expected 2 with tolerance 0.5 passes from 1.5 through 2.5, inclusive. Default: 0.5 levels.",
    ],
    [
      "Confidence",
      "How concentrated the model’s probability distribution is. High confidence does not prove correctness.",
    ],
    [
      "Accuracy and pass rate",
      "Accuracy is the fraction of answers matching the reference labels. For Score, pass rate is the fraction within tolerance. These are unavailable until all cases for the primitive succeed.",
    ],
    [
      "Mean absolute error",
      "Average distance between actual and expected scores, measured in level units. Lower is better. On incomplete runs, it covers valid answers only.",
    ],
    [
      "Brier error",
      "Measures how far probabilities are from the reference labels. Lower is better. Noul uses binary Brier; Choice sums errors across options. Score uses mean absolute error instead.",
    ],
    [
      "Best run",
      "The best fully successful run on a comparable dataset, for the selected primitive. Noul/Choice rank by accuracy then Brier; Score ranks by lowest absolute error then pass rate.",
    ],
    [
      "Trace and usage",
      "A trace records a case’s provider request, response, and errors. Tokens, latency, and estimated cost cover the whole request, shared by its primitives.",
    ],
  ];
  return `<dialog id="glossary-dialog" aria-labelledby="glossary-title"><div class="section-title"><h2 id="glossary-title">Evaluation glossary</h2><button id="close-glossary" type="button" autofocus>Close</button></div><dl class="glossary-terms">${terms.map(([term, meaning]) => `<dt>${esc(term)}</dt><dd>${esc(meaning)}</dd>`).join("")}</dl></dialog>`;
}

interface ShellActions {
  list(): { evaluations: EvaluationSummary[]; configured: boolean };
  runStarter: RunStarter;
  redirects: WriteRedirects;
  navigate(id: string | null): void;
  updateRunControls(): void;
  created(id: string, open: boolean): Promise<void>;
}

/** Home, the editor and navigation failures all share the same shell. */
export function createWorkbenchShell(
  root: HTMLElement,
  disclosures: Disclosures,
  actions: ShellActions,
) {
  const { runStarter, navigate, updateRunControls } = actions;
  // Home replaces only its table as filters change.
  root.onclick = (event) => {
    const link =
      event.target instanceof Element
        ? event.target.closest<HTMLAnchorElement>(
            "a[data-home],a[data-evaluation]",
          )
        : null;
    if (!link) return;
    event.preventDefault();
    void navigate(link.dataset.evaluation ?? null);
  };

  function refreshSidebar() {
    const { evaluations, configured } = actions.list();
    updateSidebar(root, evaluations, configured, runStarter);
  }
  function mount(activeId: string | null, content: string) {
    const { evaluations, configured } = actions.list();
    root.innerHTML = `<header><a class="brand" href="/" data-home>jevals<span>Evaluation workbench</span></a><span class="connection">${configured ? "API key configured" : "API key needed"}</span></header><div class="app-layout"><aside class="sidebar"><nav aria-label="Main navigation"><a href="/" data-home class="nav-home ${!activeId ? "selected" : ""}">Evaluations</a><h2>Saved evaluations</h2>${sidebarMarkup(evaluations, activeId)}</nav><div class="sidebar-actions"><button id="sidebar-glossary" type="button" aria-haspopup="dialog" aria-controls="glossary-dialog">Glossary</button><button id="sidebar-create" class="primary" type="button">Create jeval</button></div></aside>${creationDialogMarkup()}${glossaryMarkup()}${content}</div>`;
    updateSidebar(root, evaluations, configured, runStarter);
    const glossary = root.querySelector<HTMLDialogElement>("#glossary-dialog")!;
    root.querySelector<HTMLButtonElement>("#sidebar-glossary")!.onclick =
      () => {
        disclosures.open(
          glossary,
          root.querySelector<HTMLButtonElement>("#sidebar-glossary")!,
        );
      };
    root.querySelector<HTMLButtonElement>("#close-glossary")!.onclick = () =>
      glossary.close();

    root.querySelectorAll<HTMLButtonElement>("[data-sidebar-run]").forEach(
      (button) =>
        (button.onclick = async (event) => {
          event.stopPropagation();
          const id = button.dataset.sidebarRun!;
          try {
            await runStarter.start(id, "sidebar");
          } catch (error) {
            notify((error as Error).message, true);
          } finally {
            updateRunControls();
          }
        }),
    );

    bindCreationDialog(disclosures, actions.created, actions.redirects);
  }

  function failed(activeId: string | null, message: string, retry: () => void) {
    mount(
      activeId,
      `<main><h1>Could not open this evaluation</h1><p id="notice" role="alert">${esc(message)}</p><button id="retry-location" type="button">Retry</button> <a href="/" data-home>Back to evaluations</a></main>`,
    );

    root.querySelector<HTMLButtonElement>("#retry-location")!.onclick = retry;
  }
  async function creationDialog(action: "open" | "close") {
    if (action === "open") {
      (
        root.querySelector<HTMLButtonElement>("#new-evaluation") ??
        root.querySelector<HTMLButtonElement>("#sidebar-create")!
      ).click();
    } else root.querySelector<HTMLDialogElement>("#create-dialog")?.close();
  }
  return { mount, refreshSidebar, failed, creationDialog };
}
