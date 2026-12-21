import { noulDecision } from "./noul-decision.js";
import {
  compareAnswerHistory,
  qualityError,
  type ErrorChange,
} from "./run-comparison.js";
export { compatibleQuestion, qualityError } from "./run-comparison.js";
import {
  numberRuns,
  type RunHistoryPresentation,
} from "./run-history-presentation.js";
import { orderedRunSummaries } from "./run-history.js";
import type { BaselineState } from "./run-history-workflow.js";
import type { RunHistoryGrid } from "./run-history-grid.js";
import { esc, expectationLabel } from "./question-presentation.js";
import { caseAnswer, type CaseAnswer } from "./questions.js";
import type { Answer, Case, Question, RunSummary, RunView } from "./types.js";

/** Focus identities must survive a fresh DOM, including the same Run appearing
 * in several chart lanes, the history table and the quality grid. */
export function resultsFocusTarget(control: Element) {
  if (!control.closest(".results")) return null;
  if (control.id) return `#${CSS.escape(control.id)}`;
  if (control.matches(".history-data > summary"))
    return ".history-data > summary";
  if (control.matches(".comparison-history > summary"))
    return ".comparison-history > summary";
  const runId = control.getAttribute("data-history-run");
  if (!runId) return null;
  const chart = control.closest(".history-chart");
  if (chart)
    return `#${CSS.escape(chart.id)} a[aria-label="${CSS.escape(control.getAttribute("aria-label") ?? "")}"]`;
  const scope = control.closest(".noul-quality-grid")
    ? ".noul-quality-grid"
    : ".history-data";
  return `${scope} [data-history-run="${CSS.escape(runId)}"]`;
}

/** A selected snapshot can arrive before its page of summaries. Keep the
 * pickers honest without inserting an unnumbered Run into chart history. */
export function runPickerOptions(
  history: RunHistoryPresentation,
  selected: RunView | null,
  picker: "history" | "results",
) {
  const items =
    picker === "history" ? history.runs : [...history.runs].reverse();
  const options = items.map((item) => {
    const outcome = picker === "history" ? " · " + item.outcome : "";
    const label = `Run #${history.numberFor(item.id)} · ${new Date(item.createdAt).toLocaleString()}${outcome}`;
    return `<option value="${esc(item.id)}" ${item.id === selected?.id ? "selected" : ""}>${esc(label)}</option>`;
  });
  if (selected && !items.some((item) => item.id === selected.id))
    options.unshift(
      `<option value="${esc(selected.id)}" selected>Selected run · ${esc(new Date(selected.createdAt).toLocaleString())} · position unavailable</option>`,
    );
  return options.join("");
}

export function answerText(question: Question, answer?: Answer): string {
  if (!answer) return "Pending / unavailable";
  if (answer.error) return `Error: ${answer.error}`;
  if (answer.type === "score" && question.type === "score") {
    if (answer.score === null) return "Score unavailable";
    const nearest = Math.round(answer.score);
    return `${answer.score.toFixed(2)} / ${question.criteria.length - 1} · nearest level ${nearest}: ${question.criteria[nearest] ?? "Unknown"}`;
  }
  if (answer.type === "choice") return answer.choice ?? "Choice unavailable";
  if (answer.type === "noul" && question.type === "noul") {
    if (answer.probability === null) return "Probability unavailable";
    const decision = noulDecision(answer.probability, question.threshold);
    return `${decision.prediction} · ${decision.yes} yes`;
  }
  return "Incompatible primitive";
}

function displayedAnswer(question: Question, cell: CaseAnswer) {
  if (cell.status === "pending") return "Pending";
  if (cell.status === "unavailable") return "Unavailable";
  return cell.answer ? answerText(question, cell.answer) : "No usable answer";
}

function outcome(cell: CaseAnswer): string {
  if (cell.status === "pending") return "Waiting for this case";
  if (cell.status === "unavailable") return "No result";
  if (cell.status !== "usable") return "Error";
  const answer = cell.answer;
  return answer.type === "score"
    ? answer.correct
      ? "Within tolerance"
      : "Outside tolerance"
    : answer.correct
      ? "Matched"
      : "Did not match";
}

function signal(question: Question, c: Case, answer?: Answer): string {
  const error = qualityError(question, c, answer);
  return error === null
    ? ""
    : `${question.type === "score" ? "Absolute error" : question.type === "choice" ? "Multiclass Brier" : "Brier"}: ${error.toFixed(3)}`;
}

export function runResultsMarkup(run: RunView): string {
  return `<section class="all-run-results" aria-labelledby="all-results-heading"><h2 id="all-results-heading">Run results</h2><p class="hint">${run.suite.cases.length} cases · ${run.suite.questions.length} questions · All answers shown below. Inputs are shared once per case.</p>${run.suite.cases
    .map((c) => {
      return `<section class="case-answer-group"><h3>${esc(c.name)}</h3><details class="shared-case-input" data-shared-case="${esc(c.id)}"><summary>Shared input</summary><pre>${esc(c.state)}</pre></details><div class="table-wrap"><table class="all-answer-table"><thead><tr><th>Question</th><th>Jev returned</th><th>Expected</th><th>Outcome / error</th><th>Details</th></tr></thead><tbody>${run.suite.questions
        .map((q) => {
          const cell = caseAnswer(run, c.id, q.id);
          const { answer } = cell;
          const expected = c.expectations[q.id];
          return `<tr><th scope="row">${esc(q.name)}<small>${esc(q.type)}</small></th><td>${esc(displayedAnswer(q, cell))}</td><td>${expected ? esc(expectationLabel(q, expected)) : "Not supplied"}${q.type === "score" && expected ? `<small>± ${expected.tolerance ?? 0.5} levels</small>` : ""}</td><td><span class="verdict ${answer?.correct === true ? "good" : answer?.correct === false ? "bad" : ""}">${outcome(cell)}</span><small>${signal(q, c, answer)}</small></td><td><button type="button" data-answer-run="${esc(run.id)}" data-answer-question="${esc(q.id)}" data-answer-case="${esc(c.id)}">Inspect</button></td></tr>`;
        })
        .join("")}</tbody></table></div></section>`;
    })
    .join("")}</section>`;
}

function changeLabel(change: ErrorChange, question: Question) {
  switch (change.kind) {
    case "baseline":
      return "Baseline";
    case "incompatible":
      return "Changed cases / criteria";
    case "unavailable":
      return "No comparable baseline";
    case "unchanged":
      return "Unchanged error";
    case "improved":
    case "regressed":
      return `${change.kind === "improved" ? "Improved" : "Regressed"} · ${Math.abs(change.delta).toFixed(3)} ${question.type === "score" ? "levels" : "Brier"}`;
  }
}

/** Rows use the selected run's immutable cases and questions; unrelated data never gets a delta. */
export function answerHistoryMarkup(
  selected: RunView,
  summaries: RunSummary[],
  loaded: Map<string, RunView>,
  errors: Map<string, string>,
  allSummaries: RunSummary[] = summaries,
  numberFor = numberRuns(orderedRunSummaries(allSummaries)),
  evidence?: BaselineState,
): string {
  const { baseline, compare } = compareAnswerHistory(
    selected,
    allSummaries,
    loaded,
    evidence,
  );
  const blocked =
    evidence && evidence.status !== "none" && evidence.status !== "ready";
  const comparison =
    evidence?.status === "error"
      ? "Comparison baseline unavailable."
      : blocked
        ? "Waiting for the comparison baseline."
        : `Changes use native error relative to ${baseline ? `Run #${numberFor(baseline.id)}` : "no available earlier baseline"}; lower error is better.`;
  return `<div class="table-wrap answer-history-scroll" tabindex="0" aria-label="Case and question results across saved runs"><table class="answer-history-table"><caption>Each row is one case and question. Colors show agreement with that run’s expected answer. ${comparison} Changed case sets or criteria are not compared.</caption><thead><tr><th>Case / question</th><th>Expected</th>${summaries.map((s) => `<th class="${s.id === selected.id ? "active-run-column" : ""}"><button type="button" data-answer-run="${esc(s.id)}">Run #${numberFor(s.id)}</button><small>${esc(new Date(s.createdAt).toLocaleString())}</small><small>${esc(s.outcome)}</small>${errors.has(s.id) ? `<button data-history-retry="${esc(s.id)}">Retry loading</button>` : ""}</th>`).join("")}</tr></thead><tbody>${selected.suite.cases
    .flatMap((c) =>
      selected.suite.questions.map(
        (q) =>
          `<tr><th scope="row">${esc(c.name)}<small>${esc(q.name)} · ${q.type}</small></th><td>${c.expectations[q.id] ? esc(expectationLabel(q, c.expectations[q.id])) : "Not supplied"}</td>${summaries
            .map((s) => {
              const run = loaded.get(s.id);
              if (!run)
                return `<td>${errors.has(s.id) ? "Could not load" : "Loading…"}</td>`;
              const cell = compare(run, q, c.id);
              if (!cell) return "<td>Not present</td>";
              const { question: cq, item: cc, answer, change } = cell;
              const showChange =
                cell.status !== "pending" &&
                !(blocked && change.kind === "unavailable");
              return `<td><button class="history-answer ${answer?.correct === true ? "good" : answer?.correct === false ? "bad" : ""}" data-answer-run="${esc(s.id)}" data-answer-question="${esc(q.id)}" data-answer-case="${esc(c.id)}"><strong>${esc(displayedAnswer(cq, cell))}</strong><small>${outcome(cell)}</small><small>${signal(cq, cc, answer)}</small><small>${showChange ? esc(changeLabel(change, q)) : ""}</small>${change.kind === "incompatible" && cc.expectations[q.id] ? `<small>This run: ${esc(expectationLabel(cq, cc.expectations[q.id]))}</small>` : ""}</button></td>`;
            })
            .join("")}</tr>`,
      ),
    )
    .join("")}</tbody></table></div>`;
}

/** Live grids always carry the workflow's comparison evidence, including
 * while the baseline column is outside the visible page. */
export function historyGridMarkup(
  run: RunView,
  grid: ReturnType<RunHistoryGrid["snapshot"]>,
  presentation: RunHistoryPresentation,
) {
  return `<section class="all-answer-history"><h2>History grid</h2><div class="history-pagination"><button id="history-newer" ${grid.page === 0 ? "disabled" : ""}>Newer runs</button><span>Page ${grid.page + 1} of ${grid.pageCount} · ${presentation.runs.length} loaded runs</span><button id="history-older" ${grid.page + 1 >= grid.pageCount ? "disabled" : ""}>Older runs</button></div>${answerHistoryMarkup(run, grid.columns, grid.loaded, grid.errors, presentation.runs, presentation.numberFor, grid.baseline)}</section>`;
}
