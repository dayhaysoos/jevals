import { noulHistoryMarkup } from "./noul-presentation.js";
import { rationaleForDisplay } from "./saved-case-presentation.js";
import {
  primitiveMetrics,
  metricTitle,
  metricChangeClass,
} from "./primitive-metrics.js";
import {
  runResultsMarkup,
  historyGridMarkup,
  runPickerOptions,
} from "./results-workspace.js";
import type { RunView } from "./types.js";
import type { RunHistorySnapshot } from "./run-history-workflow.js";
import type { RunHistoryGrid } from "./run-history-grid.js";
import type { RequestTrace } from "./request-trace.js";
import type { ResultsView } from "./results-view.js";
import { metrics, questionResults, runOutcome } from "./questions.js";
import {
  esc,
  signed,
  transitionLabel,
  runOutcomeMarkup,
  resultHeaders,
  resultRow,
  metricDetails,
} from "./question-presentation.js";
import {
  defaultPrimitiveCaseId,
  primitiveResultsMarkup,
} from "./primitive-result-presentation.js";
import { compareRuns, type CaseTransition } from "./run-comparison.js";
import {
  runResources,
  resourceAmount,
  resourceDisplay,
  type ResourceMetric,
} from "./run-resources.js";
import {
  prepareRunHistory,
  type RunHistoryPresentation,
} from "./run-history-presentation.js";

export function traceMarkup(
  trace: ReturnType<RequestTrace["sync"]>,
  rows: ReturnType<typeof questionResults>,
) {
  if (!trace) return "";
  if (trace.status === "error")
    return `<p class="error">${esc(trace.message)}</p>`;
  if (trace.status !== "ready")
    return '<p role="status">Loading request trace…</p>';
  const {
    data: r,
    target: { caseId, questionId },
  } = trace;
  const row = rows.find((item) => item.case.id === caseId);
  if (!row) return "";
  return `<details class="request-trace" open><summary>${esc(row.case.name)} · request trace</summary><p class="trace-meta">${r.latencyMs.toFixed(0)}ms · ${money(r.cost)} estimated</p>${r.error ? `<p class="error trace-error"><strong>Request error:</strong> ${esc(r.error)}</p>` : ""}${rationaleForDisplay(row.expected?.rationale) ? `<div class="trace-rationale"><h4>Why this is the expected answer</h4><p>${esc(rationaleForDisplay(row.expected?.rationale))}</p></div>` : ""}<pre>${esc(JSON.stringify({ request: r.request, response: r.response, error: r.error, questionId, answer: row.answer }, null, 2))}</pre></details>`;
}
const money = (n: number | null) =>
  n === null ? "Unavailable" : `$${n.toFixed(8)}`;
function percent(value: number | null) {
  return value === null ? "—" : `${(value * 100).toFixed(1)}%`;
}
function selectedMetricRows(run: RunView) {
  return run.suite.questions
    .map((question) => {
      const value = primitiveMetrics(question.type, metrics(run, question.id));
      return `<tr><th scope="row"><strong>${esc(question.name)}</strong><small>${esc(question.type)}</small></th><td>${metricTitle(value.primaryLabel)}<small>${percent(value.primary)}</small></td><td>${value.secondaryLabel}<small>${value.secondary?.toFixed(3) ?? "—"}</small></td></tr>`;
    })
    .join("");
}
function selectedMetricsMarkup(run: RunView) {
  return `<div class="comparison-section"><h3>Primitive metrics</h3><div class="table-wrap"><table class="metric-change-table selected-metric-table"><thead><tr><th>Primitive</th><th>Primary metric</th><th>Secondary metric</th></tr></thead><tbody>${selectedMetricRows(run)}</tbody></table></div></div>`;
}
function comparisonInspectorMarkup(history: RunHistorySnapshot) {
  const { run } = history;
  if (!run) return "";
  const runFailure = history.failures.find((item) => item.target === "run");
  const summary = history.runs.find((item) => item.id === run.id);
  const usage = runResources(run);
  const base = `<div class="inspector-heading"><div><h2>Selected run</h2><p>${new Date(run.createdAt).toLocaleString()} · ${esc(run.suite.model)} · ${runOutcomeMarkup(runOutcome(run))}</p></div><a class="button" href="#selected-run-results">View run details</a></div><dl class="run-facts"><div><dt>Case set</dt><dd>${summary ? `Cohort ${esc(summary.datasetKey.slice(0, 8))}` : "Saved dataset"}</dd></div><div><dt>Input tokens</dt><dd>${resourceDisplay(usage, "inputTokens")}</dd></div><div><dt>Output tokens</dt><dd>${resourceDisplay(usage, "outputTokens")}</dd></div><div><dt>Latency</dt><dd>${resourceDisplay(usage, "latencyMs")}</dd></div><div><dt>Estimated cost</dt><dd>${resourceDisplay(usage, "cost")}</dd></div></dl>`;
  if (runFailure)
    return `${base}<div class="comparison-state error"><strong>Could not update the selected run.</strong><span>${esc(runFailure.detail)}</span><button type="button" id="retry-run">Retry</button></div>${selectedMetricsMarkup(run)}`;
  if (history.historyStatus === "error")
    return `${base}<div class="comparison-state error"><strong>Complete history is unavailable</strong><span>Retry history loading before Jevals chooses a comparison baseline.</span></div>${selectedMetricsMarkup(run)}`;
  if (
    history.baseline.status === "loading" ||
    history.baseline.status === "pending-history"
  )
    return `${base}<div class="comparison-state" role="status"><strong>Finding the previous comparable run…</strong><span>Definitions and case results remain trace-free while this loads.</span></div>${selectedMetricsMarkup(run)}`;
  if (history.baseline.status === "error")
    return `${base}<div class="comparison-state error"><strong>Could not load the comparison baseline.</strong><span>${esc(history.baseline.failure.detail)}</span><button type="button" id="retry-baseline">Retry</button></div>${selectedMetricsMarkup(run)}`;
  if (history.baseline.status === "none" || history.baseline.status === "idle")
    return `${base}<div class="comparison-state"><strong>First run on this exact case set</strong><span>There is no earlier comparable run, so Jevals is not showing deltas.</span></div>${selectedMetricsMarkup(run)}`;
  if (history.baseline.status !== "ready") return base;
  const comparisonBaseline = history.baseline.run;
  const comparison = compareRuns(comparisonBaseline, run);
  if (!comparison.comparable)
    return `${base}<div class="comparison-state"><strong>Not comparable</strong><span>${esc(comparison.reason)}</span></div>${selectedMetricsMarkup(run)}`;
  const beforeDate = new Date(comparisonBaseline.createdAt).toLocaleString();
  const metricRows = comparison.metrics
    .map((item) => {
      const primaryClass = metricChangeClass("primary", item.primaryDelta);
      const secondaryClass = metricChangeClass(
        "secondary",
        item.secondaryDelta,
      );
      return `<tr><th scope="row"><strong>${esc(item.questionName)}</strong><small>${esc(item.type)}</small></th><td>${esc(item.primaryLabel)}<small>${percent(item.primaryBefore)} → ${percent(item.primaryAfter)}</small></td><td class="${primaryClass}">${signed(item.primaryDelta, 100, " pts")}</td><td>${esc(item.secondaryLabel)}<small>${item.secondaryBefore?.toFixed(3) ?? "—"} → ${item.secondaryAfter?.toFixed(3) ?? "—"}</small></td><td class="${secondaryClass}">${signed(item.secondaryDelta)}</td></tr>`;
    })
    .join("");
  const definitionMarkup = comparison.definitions.length
    ? `<div class="definition-changes"><h3>Definition changes</h3>${comparison.definitions.map((change) => `<details><summary>${esc(change.label)}</summary><div class="change-pair"><div><strong>Previous</strong><p>${esc(change.before ?? "Not present")}</p></div><div><strong>Selected</strong><p>${esc(change.after ?? "Not present")}</p></div></div></details>`).join("")}</div>`
    : '<div class="definition-changes"><h3>Definition changes</h3><p class="hint">No model, instructions, criteria, threshold, rubric, option, or primitive-set changes.</p></div>';
  const transitionOrder: CaseTransition[] = [
    "regressed",
    "newly-errored",
    "pending",
    "unavailable",
    "improved",
    "recovered",
    "unchanged",
  ];
  const caseGroups = transitionOrder
    .map((transition) => ({
      transition,
      rows: comparison.cases.filter((item) => item.transition === transition),
    }))
    .filter((group) => group.rows.length);
  const caseMarkup = caseGroups
    .map(
      (group) =>
        `<details ${["regressed", "newly-errored"].includes(group.transition) ? "open" : ""}><summary><span class="transition ${group.transition}">${transitionLabel(group.transition)}</span><b>${group.rows.length}</b></summary><div class="table-wrap"><table><thead><tr><th>Case</th><th>Primitive</th><th>Previous</th><th>Selected</th></tr></thead><tbody>${group.rows.map((item) => `<tr><th scope="row">${esc(item.caseName)}</th><td>${esc(item.questionName)}</td><td>${esc(item.before)}</td><td>${esc(item.after)}</td></tr>`).join("")}</tbody></table></div></details>`,
    )
    .join("");
  const resources = comparison.resources!;
  const resourceKeys: ResourceMetric[] = [
    "cost",
    "inputTokens",
    "outputTokens",
    "totalTokens",
    "latencyMs",
  ];
  const resourceNames: Record<ResourceMetric, string> = {
    cost: "Estimated cost",
    inputTokens: "Input tokens",
    outputTokens: "Output tokens",
    totalTokens: "Total tokens",
    latencyMs: "Summed latency",
  };
  return `${base}<p class="comparison-baseline">Compared with the nearest earlier run on this exact case set · ${beforeDate}</p><div class="comparison-section"><h3>Metric changes</h3><div class="table-wrap"><table class="metric-change-table"><thead><tr><th>Primitive</th><th>Primary metric</th><th>Δ</th><th>Secondary metric</th><th>Δ</th></tr></thead><tbody>${metricRows}</tbody></table></div></div>${definitionMarkup}<div class="comparison-section"><h3>Case × primitive changes</h3>${caseMarkup || '<p class="hint">No comparable case results are available.</p>'}</div><div class="comparison-section"><h3>Resource changes</h3><div class="table-wrap"><table><thead><tr><th>Measure</th><th>Previous</th><th>Selected</th><th>Δ</th></tr></thead><tbody>${resourceKeys.map((key) => `<tr><th scope="row">${resourceNames[key]}</th><td>${resourceDisplay(resources.before, key)}</td><td>${resourceDisplay(resources.after, key)}</td><td>${resourceAmount(key, resources.delta[key])}</td></tr>`).join("")}</tbody></table></div></div>`;
}
export function historyQuestion({
  run,
  selectedQuestionId: questionId,
}: RunHistorySnapshot) {
  if (!run) return null;
  return (
    run.suite.questions.find((question) => question.id === questionId) ??
    run.suite.questions[0] ??
    null
  );
}
function historyTableMarkup(
  presentation: RunHistoryPresentation,
  selectedId: string | undefined,
  open: boolean,
) {
  return `<details class="history-data" ${open ? "open" : ""}><summary>Select a run or view exact values and changes</summary><div class="table-wrap"><table><thead><tr><th>Run</th><th>Status</th><th>Case set</th><th>Changes</th><th>Best observed</th>${presentation.questions.map((question) => `<th>${esc(question.name)}<small>${question.type} · ${metricTitle(question.metricLabel)}</small></th>`).join("")}<th>Cost</th><th>Tokens</th><th>Latency</th></tr></thead><tbody>${presentation.tableRows.map((row) => `<tr class="${row.run.id === selectedId ? "selected-run-row" : ""}"><th scope="row"><button class="table-run-link" data-history-run="${esc(row.run.id)}">#${presentation.numberFor(row.run.id)}<small>${new Date(row.run.createdAt).toLocaleString()}</small></button></th><td>${runOutcomeMarkup(row.run.outcome)}</td><td>${esc(row.run.datasetKey.slice(0, 8))}</td><td>${esc(row.changes.join(" · ") || "None")}</td><td>${presentation.showBest ? esc(row.bestQuestions.join(" · ") || "—") : "Pending complete history"}</td>${presentation.questions.map((question) => `<td>${percent(row.questionValues[question.key])}</td>`).join("")}<td>${resourceDisplay(row.resources, "cost")}</td><td>${resourceDisplay(row.resources, "totalTokens")}</td><td>${resourceDisplay(row.resources, "latencyMs")}</td></tr>`).join("")}</tbody></table></div></details>`;
}
function runHistoryMarkup(
  history: RunHistorySnapshot,
  presentation: RunHistoryPresentation,
  resourceMetric: ResourceMetric,
  tableOpen: boolean,
) {
  const { run } = history;
  const runs = presentation.runs;
  const historyError = history.failures.find(
    (item) => item.target === "history",
  );
  const loading = history.historyStatus === "loading";
  if (!runs.length && !run)
    return `<section class="run-history-surface"><div class="history-title"><div><h2>Run history</h2><p>Quality and resource trends will appear here after the first saved run.</p></div></div><div class="empty"><h3>Your first point starts the timeline.</h3><p>Run this jeval to save its immutable definition, case set, results, and resources.</p></div></section>`;
  const question = historyQuestion(history);
  const questionPicker = run
    ? `<label class="history-question-picker">Primitive<select id="history-question">${run.suite.questions.map((item) => `<option value="${esc(item.id)}" ${item.id === question?.id ? "selected" : ""}>${esc(item.name)} · ${esc(item.type)}</option>`).join("")}</select></label>`
    : "";
  const quality =
    run && question?.type === "noul"
      ? noulHistoryMarkup(run, question, history, presentation.numberFor)
      : '<div class="history-chart-scroll" tabindex="0" aria-label="Primitive quality trend. Use the run history table below for a text equivalent."><div id="quality-history-chart" class="history-chart"></div></div>';
  const historyQuestionCount = presentation.questions.length;
  const overview =
    run && (historyQuestionCount > 1 || question?.type === "noul")
      ? '<section class="question-overview" aria-labelledby="question-overview-heading"><div class="quality-heading"><h3 id="question-overview-heading">All primitive trends</h3><p>Each lane keeps its primitive’s native primary metric. Jevals does not combine unlike primitives into an overall score.</p></div><div class="history-chart-scroll" tabindex="0" aria-label="All primitive quality trends across saved runs. Use the run history table below for exact values."><div id="question-overview-chart" class="history-chart"></div></div></section>'
      : "";
  const overviewBeforeQuality = question?.type === "noul" ? "" : overview;
  const overviewAfterQuality = question?.type === "noul" ? overview : "";
  const showBest = presentation.showBest;
  const legend = `<div class="history-legend" aria-label="Run history chart legend"><span><i class="legend-line"></i>Complete-run trend</span><span><i class="legend-partial"></i>Partial run</span><span><i class="legend-best"></i>${showBest ? "Best observed" : "Best shown after complete history"}</span><span><i class="legend-boundary"></i>Case-set boundary</span></div>`;
  const historyState = historyError
    ? ` · Could not load complete history <button type="button" id="retry-history">Retry</button>`
    : loading
      ? " · Loading complete history…"
      : " · Complete history loaded";
  return `<section class="run-history-surface" aria-labelledby="run-history-heading"><div class="history-title"><div><h2 id="run-history-heading">Run history</h2><p>${runs.length} saved run${runs.length === 1 ? "" : "s"}${historyState}</p></div></div>${legend}${overviewBeforeQuality}<div class="history-controls">${questionPicker}<label class="run-picker">Selected run<select id="history-run-picker">${runPickerOptions(presentation, run, "history")}</select></label></div><div id="history-load-status" class="sr-only" role="status">${historyError ? `Could not load complete history. ${esc(historyError.detail)}` : loading ? "Loading older run summaries." : "Complete run history loaded."}</div><div class="quality-heading"><h3>${question?.type === "noul" ? "Selected primitive case quality" : "Selected primitive trend"}</h3><p>${question?.type === "noul" ? "Each row is one case. Compare continuous probability quality and thresholded decisions without combining primitives." : "Inspect this primitive in detail using its native metric."}</p></div>${quality}<div class="history-after-diagnosis">${overviewAfterQuality}<div class="status-track"><strong>Run status and changes</strong><div class="history-chart-scroll" tabindex="0" aria-label="Run status and definition change events. Exact statuses are also listed in the run history table."><div id="status-history-chart" class="history-chart"></div></div></div><div class="resource-heading"><div><h3>Shared request resources</h3><p>Resources cover the whole batched run, not an individual primitive.</p></div><label>Measure<select id="resource-metric"><option value="cost" ${resourceMetric === "cost" ? "selected" : ""}>Estimated cost</option><option value="totalTokens" ${resourceMetric === "totalTokens" ? "selected" : ""}>Total tokens</option><option value="inputTokens" ${resourceMetric === "inputTokens" ? "selected" : ""}>Input tokens</option><option value="outputTokens" ${resourceMetric === "outputTokens" ? "selected" : ""}>Output tokens</option><option value="latencyMs" ${resourceMetric === "latencyMs" ? "selected" : ""}>Summed latency</option></select></label></div><div class="history-chart-scroll" tabindex="0" aria-label="Run resource trend. Use the run history table below for a text equivalent."><div id="resource-history-chart" class="history-chart resource-chart"></div></div>${historyTableMarkup(presentation, run?.id, tableOpen)}<section id="run-inspector" class="run-inspector" aria-live="polite">${comparisonInspectorMarkup(history)}</section></div></section>`;
}

/** Render the pickers, inspector, table and charts from one history snapshot. */
export function presentResults(
  history: RunHistorySnapshot,
  {
    grid,
    trace,
    resultsView,
    hasCases,
    resourceMetric,
    comparisonHistoryOpen,
  }: {
    grid: ReturnType<RunHistoryGrid["snapshot"]>;
    trace: ReturnType<RequestTrace["sync"]>;
    resultsView: Pick<ResultsView, "reviewCase" | "panelPosition">;
    hasCases: boolean;
    resourceMetric: ResourceMetric;
    comparisonHistoryOpen: boolean;
  },
) {
  const run = history.run;
  const resultQuestionId = history.selectedQuestionId;
  const resultQuestion = run?.suite.questions.find(
    (q) => q.id === resultQuestionId,
  );
  const resultRows = run ? questionResults(run, resultQuestionId) : [];
  const usage = run ? runResources(run) : null;
  const m = run ? metrics(run, resultQuestionId) : null;
  const measurement = primitiveMetrics(resultQuestion?.type ?? null, m);
  const hasPrimitiveResults =
    resultQuestion?.type === "choice" || resultQuestion?.type === "score";
  const selectedPrimitiveCase = hasPrimitiveResults
    ? resultsView.reviewCase(
        trace?.target.caseId ?? history.selectedCase?.caseId,
        () => defaultPrimitiveCaseId(resultRows, resultQuestion.type),
      )
    : null;
  const primitiveMarkup =
    run && hasPrimitiveResults && m && selectedPrimitiveCase
      ? primitiveResultsMarkup(
          run,
          resultQuestion,
          resultRows,
          m,
          selectedPrimitiveCase,
        )
      : "";
  const historyPresentation = prepareRunHistory(history.runs, {
    selectedQuestionId: resultQuestionId,
    showBest: history.historyStatus === "ready",
    complete: history.cursor === null,
  });
  const historyMarkup = runHistoryMarkup(
    history,
    historyPresentation,
    resourceMetric,
    resultsView.panelPosition.historyOpen,
  );
  const selectedRunMarkup = `<div id="selected-run-results" class="results-panel primary-results"><div class="section-title"><div><h2>Case results</h2>${run ? `<p>${new Date(run.createdAt).toLocaleString()} · ${esc(run.suite.model)} · ${runOutcomeMarkup(runOutcome(run))}</p>` : ""}</div>${run ? `<a class="button" href="/api/runs/${run.id}/export" download>Export JSON</a>` : ""}</div>
 ${run ? `<label class="result-question-picker">Primitive<select id="result-question">${run.suite.questions.map((item) => `<option value="${esc(item.id)}" ${item.id === resultQuestionId ? "selected" : ""}>${esc(item.name)} · ${esc(item.type)}</option>`).join("")}</select></label>` : ""}${!run ? `<div class="empty"><h3>Your first run starts here.</h3><p>${hasCases ? "Review your cases and expected answers, then run the evaluation." : "Start with a primitive in Definition, then add examples in Cases."}</p><p>Noul judges yes/no; Choice selects an option; Score rates against ordered levels. Correctness comes from your answer key.</p></div>` : `${runOutcome(run) === "partial" ? '<p class="run-outcome-note">Some answers failed. Valid answers are available below; this run cannot qualify as best.</p>' : runOutcome(run) === "failed" ? '<p class="run-outcome-note">No valid answers are available. Open a case trace to inspect the error.</p>' : ""}${hasPrimitiveResults ? primitiveMarkup : `<dl class="summary"><div><dt>Correct</dt><dd>${m!.correct} / ${m!.total}</dd></div><div><dt>${metricTitle(measurement.primaryLabel)}</dt><dd>${measurement.primary === null ? "Incomplete" : `${(measurement.primary * 100).toFixed(0)}%`}</dd></div><div><dt>${measurement.secondaryLabel} ↓</dt><dd>${measurement.secondary?.toFixed(3) ?? "—"}</dd></div></dl>${metricDetails(resultQuestion, m!)}<div class="table-wrap"><table><thead><tr>${resultHeaders(resultQuestion)}</tr></thead><tbody>${resultRows.map((row, i) => resultRow(row, i, resultQuestion)).join("")}</tbody></table></div>`}<div id="trace">${traceMarkup(trace, resultRows)}</div><details class="run-technical-details"><summary>Run details and resources</summary><p class="run-meta"><strong>Resources:</strong> ${resourceDisplay(usage!, "inputTokens")} input / ${resourceDisplay(usage!, "outputTokens")} output tokens · ${resourceDisplay(usage!, "latencyMs")} summed request time · ${resourceDisplay(usage!, "cost")} estimated cost</p><h3>Saved primitive and cases</h3><pre>${esc(JSON.stringify(run.suite, null, 2))}</pre></details>`}
 </div>`;
  const resultsMarkup = `${run ? `<div class="results-workspace-toolbar"><div class="view-switch" aria-label="Results view"><button id="view-run" data-results-view="run" aria-pressed="${!grid.visible}">Run results</button><button id="view-history" data-results-view="history" aria-pressed="${grid.visible}">History grid</button></div><label>Selected run<select id="all-results-run">${runPickerOptions(historyPresentation, run, "results")}</select></label>${history.cursor !== null ? "<small>* Positions among loaded runs</small>" : ""}</div>${!grid.visible ? runResultsMarkup(run) : historyGridMarkup(run, grid, historyPresentation)}` : ""}<details id="focused-result" class="focused-result"><summary>Focused question diagnostics</summary>${selectedRunMarkup}</details><details class="comparison-history" ${comparisonHistoryOpen ? "open" : ""}><summary><strong>Question trends and run comparison</strong><span>Existing quality grids, changes, cost, tokens, and latency</span></summary>${historyMarkup}</details>`;
  return { html: resultsMarkup, historyPresentation, resultRows };
}
