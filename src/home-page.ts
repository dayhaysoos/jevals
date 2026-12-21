import {
  bindArchiveButton,
  type ChangeArchive,
} from "./workbench-presentation.js";
import type { EvaluationSummary } from "./types.js";
import { esc, latestResultMarkup } from "./question-presentation.js";

/** Filters persist across visits. Each input reads the latest confirmed list,
 * including writes whose full redraw is deferred until the search field blurs. */
export function createHomePage(
  root: HTMLElement,
  summaries: () => EvaluationSummary[],
  changeArchive: ChangeArchive,
) {
  let search = "";
  let statusFilter = "all";
  let archiveFilter = "active";
  let questionTypeFilter = "all";

  function markup() {
    const evaluations = summaries();
    return `<main class="home"><div class="intro"><div><h1>Evaluations</h1><p>Create a judgment, review its cases, and follow its results.</p></div><button id="new-evaluation" class="primary">New jeval</button></div><p id="notice" class="notice" role="status">${evaluations.length} saved evaluation${evaluations.length === 1 ? "" : "s"}</p><div class="home-toolbar"><label>Search evaluations<input id="search" type="search" value="${esc(search)}" placeholder="Search by name"></label><label>Show<select id="archive-filter"><option value="active">Active</option><option value="archived">Archived</option><option value="all">All evaluations</option></select></label><label>Primitive types<select id="question-type-filter"><option value="all">All types</option><option value="noul">Noul only</option><option value="choice">Choice only</option><option value="score">Score only</option><option value="mixed">Mixed primitives</option></select></label><label>Run status<select id="status-filter"><option value="all">All statuses</option><option value="never">Not run yet</option><option value="complete">Complete</option><option value="failed">Failed</option><option value="running">Running</option></select></label></div><div id="evaluation-list"></div><p class="hint">Each evaluation owns its definition, state schema, cases, and run history. Results from different evaluations are kept separate.</p></main>`;
  }

  function bind() {
    renderEvaluationList();
    const scope = root.querySelector<HTMLSelectElement>("#archive-filter")!;
    scope.value = archiveFilter;
    scope.onchange = () => {
      archiveFilter = scope.value;
      renderEvaluationList();
    };
    const filter = root.querySelector<HTMLSelectElement>("#status-filter")!;
    filter.value = statusFilter;
    filter.onchange = () => {
      statusFilter = filter.value;
      renderEvaluationList();
    };
    const types = root.querySelector<HTMLSelectElement>(
      "#question-type-filter",
    )!;
    types.value = questionTypeFilter;
    types.onchange = () => {
      questionTypeFilter = types.value;
      renderEvaluationList();
    };
    root.querySelector<HTMLInputElement>("#search")!.oninput = (e) => {
      search = (e.target as HTMLInputElement).value;
      renderEvaluationList();
    };
  }
  function renderEvaluationList() {
    const visible = summaries().filter(
      (e) =>
        (archiveFilter === "all" ||
          (archiveFilter === "archived" ? !!e.archivedAt : !e.archivedAt)) &&
        e.name.toLowerCase().includes(search.toLowerCase()) &&
        (questionTypeFilter === "all" ||
          (questionTypeFilter === "mixed"
            ? new Set(e.questionTypes).size >= 2
            : new Set(e.questionTypes).size === 1 &&
              e.questionTypes.includes(questionTypeFilter))) &&
        (statusFilter === "all" ||
          (e.latestRun?.status ?? "never") === statusFilter),
    );
    root.querySelector("#evaluation-list")!.innerHTML = visible.length
      ? `<div class="table-wrap"><table class="evaluation-table"><thead><tr><th>Evaluation</th><th>Primitives</th><th>Cases</th><th>Latest result</th><th>Last run</th></tr></thead><tbody>${visible.map((e) => `<tr><td><a href="/evaluations/${e.id}/results" data-evaluation="${e.id}">${esc(e.name)}</a>${e.archivedAt ? ' <span class="type-badge">Archived</span>' : ""}</td><td>${e.questionCount} · ${e.questionTypes.length ? esc(e.questionTypes.join(", ")) : "None yet"}</td><td>${e.caseCount}</td><td>${latestResultMarkup(e.latestRun)}</td><td>${e.latestRun ? new Date(e.latestRun.createdAt).toLocaleString() : "—"}${e.archivedAt ? `<button data-restore="${e.id}" data-revision="${e.revision}" type="button" aria-label="Restore ${esc(e.name)}">Restore</button>` : ""}</td></tr>`).join("")}</tbody></table></div>`
      : `<div class="empty"><h2>No evaluations match.</h2><p>Try a different search or create a new evaluation.</p></div>`;
    for (const button of root.querySelectorAll<HTMLButtonElement>(
      "[data-restore]",
    ))
      bindArchiveButton(
        button,
        button.dataset.restore!,
        Number(button.dataset.revision),
        changeArchive,
      );
  }

  return {
    markup,
    bind,
    get mounted() {
      return !!root.querySelector("#evaluation-list");
    },
    showActive() {
      archiveFilter = "active";
    },
  };
}
