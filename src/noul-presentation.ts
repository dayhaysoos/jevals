import { noulDecision } from "./noul-decision.js";
import { prepareNoulDiagnosis, type NoulDiagnosis } from "./noul-diagnosis.js";
import { esc, signed, transitionLabel } from "./question-presentation.js";
import type { RunHistoryPresentation } from "./run-history-presentation.js";
import type { RunHistorySnapshot } from "./run-history-workflow.js";
import {
  savedCaseMarkup,
  rationaleForDisplay,
} from "./saved-case-presentation.js";
import type { NoulCaseQuality, NoulQuestion, RunView } from "./types.js";
import { resultsPath } from "./workbench-location.js";

type NumberFor = RunHistoryPresentation["numberFor"];

/** The grid and inspector always describe the same selection and quality read. */
export function noulHistoryMarkup(
  run: RunView,
  question: NoulQuestion,
  history: Pick<
    RunHistorySnapshot,
    "evaluationId" | "noulQuality" | "selectedCase"
  >,
  numberFor: NumberFor,
) {
  const diagnosis = prepareNoulDiagnosis(
    history.noulQuality,
    history.selectedCase,
  );
  return (
    gridMarkup(run, question, diagnosis, numberFor) +
    inspectorMarkup(run, question, diagnosis, numberFor, history.evaluationId!)
  );
}

function supportLabel(cell: NoulCaseQuality, threshold: number) {
  if (cell.expectedSupport === null) return "—";
  const decision = noulDecision(cell.probability, threshold);
  return cell.expected ? decision.yes : decision.no;
}

function previousMarkup(
  previous: NoulDiagnosis["previous"],
  cell: NoulCaseQuality,
  numberFor: NumberFor,
) {
  if (!previous)
    return '<p class="case-diagnosis-previous"><strong>First comparable result for this case.</strong></p>';
  const label = `Previous comparable run #${numberFor(previous.run.runId)}:`;
  const prior = previous.cell;
  if (!prior)
    return `<p class="case-diagnosis-previous"><strong>${label}</strong> ${transitionLabel(previous.state)}</p>`;
  const support =
    prior.expectedSupport === null
      ? "unavailable"
      : `${supportLabel(prior, previous.run.threshold)} expected-answer support`;
  const state = {
    strong: "comfortable match",
    near: "near threshold",
    miss: "miss",
    unavailable: "unavailable",
  }[previous.state];
  const delta =
    prior.expectedSupport !== null && cell.expectedSupport !== null
      ? ` · ${signed(cell.expectedSupport - prior.expectedSupport, 100, " pts")}`
      : "";
  return `<p class="case-diagnosis-previous"><strong>${label}</strong> ${support} · ${state}${delta}</p>`;
}

function inspectorMarkup(
  run: RunView,
  question: NoulQuestion,
  diagnosis: NoulDiagnosis,
  numberFor: NumberFor,
  evaluationId: string,
) {
  const inspected = diagnosis.inspect(run);
  const base = `<section id="case-diagnosis" class="case-diagnosis" aria-labelledby="case-diagnosis-title">`;
  if (inspected.status !== "ready") {
    const messages = {
      empty:
        "Select a percentage in the grid to explain that case result, its threshold decision, and its Brier contribution.",
      pending: "Waiting for this case’s answer…",
      unavailable: "This saved case result is unavailable.",
      loading: "Case result saved. Loading case quality history…",
      error:
        "Case result saved. Retry loading case quality history to see the diagnosis.",
      missing:
        "Case result saved. No quality history is available for this case.",
    };
    const title = inspected.item?.name ?? "Case diagnosis";
    const message = messages[inspected.status];
    return `${base}<div class="case-diagnosis-empty"><h3 id="case-diagnosis-title">${esc(title)}</h3><p role="status">${esc(message)}</p></div></section>`;
  }
  const { cell, run: qualityRun, state, result } = inspected;
  const runNumber = numberFor(qualityRun.runId);
  const stateLabel =
    state === "strong"
      ? "Comfortable match"
      : state === "near"
        ? "Near threshold"
        : state === "miss"
          ? "Miss"
          : "Unavailable";
  const decision = noulDecision(cell.probability, qualityRun.threshold);
  const expectedLabel = cell.expected ? "Yes" : "No";
  const explanation =
    cell.probability === null
      ? cell.error || "This run did not return a usable probability."
      : `Expected ${expectedLabel}. The model gave ${decision.yes} to Yes and ${decision.no} to No. At this run’s ${decision.threshold} Yes threshold, that produced ${decision.prediction}${cell.correct ? ", matching the authored expectation." : ", which missed the authored expectation."}`;
  const expected = result.case.expectations[question.id];
  const { previousIssue, nextIssue, previous } = diagnosis;
  const comparison = previousMarkup(previous, cell, numberFor);
  const issueButton = (label: string, issue: typeof nextIssue) =>
    issue
      ? `<button type="button" data-quality-nav-run="${esc(issue.run.runId)}" data-quality-nav-case="${esc(issue.cell.caseId)}">${label}</button>`
      : "";
  return `${base}<p class="sr-only" role="status">Case diagnosis updated: ${esc(cell.caseName)}, run #${runNumber}, ${stateLabel}. ${esc(explanation)}</p><div class="case-diagnosis-heading"><div><div class="case-diagnosis-title-line"><h3 id="case-diagnosis-title">${esc(cell.caseName)}</h3><span class="diagnosis-state ${state}">${stateLabel}</span></div><p>Run #${runNumber} · ${new Date(qualityRun.createdAt).toLocaleString()} · Noul</p></div><a class="button" data-trace-link href="${esc(resultsPath(evaluationId, qualityRun.runId, question.id, cell.caseId))}#selected-run-results">View request trace</a></div><p class="diagnosis-explanation">${esc(explanation)}</p><div class="diagnosis-measures"><div><span>Expected answer</span><strong>${expectedLabel}</strong><small>${esc(rationaleForDisplay(expected?.rationale) || "No authored rationale")}</small></div><div><span>Model judgment</span><strong>${cell.probability === null ? "Unavailable" : `Yes ${decision.yes}`}</strong><small>Decision ${decision.prediction} at the saved threshold</small></div><div><span>Brier contribution ↓</span><strong>${cell.brier?.toFixed(3) ?? "—"}</strong><small>0 means perfect · 1 means confidently wrong</small></div></div>${comparison}<div class="diagnosis-detail-stack"><section class="diagnosis-input"><h4>Case input</h4>${savedCaseMarkup(run, result.case.state, "diagnosis")}</section><section class="diagnosis-context"><h4>Evaluation setup</h4><dl class="diagnosis-context-facts"><div><dt>Model</dt><dd>${esc(run.suite.model)}</dd></div><div><dt>Yes threshold</dt><dd>${decision.threshold}</dd></div></dl><dl class="diagnosis-prompt-context"><div><dt>Instructions</dt><dd>${esc(question.instructions)}</dd></div><div><dt>Yes criteria</dt><dd>${esc(question.yes)}</dd></div><div><dt>No criteria</dt><dd>${esc(question.no)}</dd></div></dl></section></div><div class="case-diagnosis-actions">${issueButton("Previous flagged result", previousIssue)}${issueButton("Next flagged result", nextIssue)}<a href="#selected-run-results">View run details</a></div></section>`;
}

function gridMarkup(
  run: RunView,
  question: NoulQuestion,
  diagnosis: NoulDiagnosis,
  numberFor: NumberFor,
) {
  const qualityState = diagnosis.quality;
  if (qualityState.status === "loading")
    return '<div class="quality-loading" role="status">Loading case quality history…</div>';
  if (qualityState.status === "error")
    return `<div class="quality-loading error" role="alert"><strong>Could not load case quality history.</strong><span>${esc(qualityState.failure.detail)}</span><button type="button" id="retry-noul-quality">Retry</button></div>`;
  if (qualityState.status !== "ready")
    return '<div class="quality-loading" role="status">Preparing case quality history…</div>';
  const noulQuality = qualityState.history;
  const runs = noulQuality.runs;
  if (!runs.length)
    return '<div class="quality-loading">No comparable Noul case results are available.</div>';
  const headers = runs
    .map((item) => {
      const valid = item.cases.filter((cell) => cell.correct !== null);
      const correct = valid.filter((cell) => cell.correct).length;
      const label = `Run #${numberFor(item.runId)}`;
      return `<th scope="col" class="quality-run ${item.runId === run.id ? "selected" : ""}"><button type="button" data-history-run="${esc(item.runId)}" aria-label="Select ${label} from ${new Date(item.createdAt).toLocaleString()}"><strong>#${numberFor(item.runId)}</strong><span>${valid.length ? `${correct}/${valid.length} correct` : "No valid answers"}</span><small>Mean Brier ${item.meanBrier?.toFixed(3) ?? "—"}</small></button></th>`;
    })
    .join("");
  const rows = diagnosis
    .rows(run.suite.cases, question.id)
    .map((reference) => {
      const cells = reference.cells
        .map(({ run: item, state, cell }) => {
          if (!cell) {
            return `<td class="quality-cell ${state}"><span>—</span><small>${transitionLabel(state)}</small></td>`;
          }
          const support = supportLabel(cell, item.threshold);
          const stateLabel = {
            strong: "Comfortable match",
            near: "Near threshold",
            miss: "Does not match",
            unavailable: "Unavailable",
          }[state];
          const details = [
            `${support} probability on the expected ${cell.expected ? "yes" : "no"} answer`,
            `Brier error ${cell.brier?.toFixed(3) ?? "unavailable"}`,
            stateLabel,
          ].join(" · ");
          const selected =
            diagnosis.selected?.run === item &&
            diagnosis.selected.cell === cell;
          return `<td class="quality-cell ${state} ${item.runId === run.id ? "selected" : ""} ${selected ? "inspecting" : ""}"><button type="button" data-quality-run="${esc(item.runId)}" data-quality-case="${esc(reference.caseId)}" aria-pressed="${selected}" aria-label="${esc(`${reference.caseName}, run #${numberFor(item.runId)}: ${details}. ${selected ? "Selected for case diagnosis." : "Select for case diagnosis."}`)}" title="${esc(details)}"><strong>${support}</strong>${state === "strong" ? "" : `<small>${state === "near" ? "Near" : state === "miss" ? "Miss" : "Unavailable"}</small>`}</button></td>`;
        })
        .join("");
      return `<tr><th scope="row"><strong>${esc(reference.caseName)}</strong><small>Expected ${reference.expected ? "Yes" : "No"}</small></th>${cells}</tr>`;
    })
    .join("");
  return `<div class="quality-legend" aria-label="Case quality legend"><span><i class="quality-swatch strong"></i>Comfortable match</span><span><i class="quality-swatch near"></i>Near threshold</span><span><i class="quality-swatch miss"></i>Does not match</span><span><i class="quality-swatch unavailable"></i>Unavailable</span></div><div class="noul-grid-scroll" tabindex="0" aria-label="Noul case quality by comparable saved run"><table class="noul-quality-grid"><thead><tr><th scope="col" class="quality-case-heading">Case</th>${headers}</tr></thead><tbody>${rows}</tbody></table></div><p class="quality-note">Percentages show probability assigned to the authored expected answer. Mean Brier is the average squared probability error; lower is better. Colors use each run’s saved threshold.</p>`;
}
