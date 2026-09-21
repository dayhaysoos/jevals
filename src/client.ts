import { authoringDialog } from "./authoring-dialog.js";
import { Disclosures } from "./disclosures.js";
import {
  editQuestion,
  removeQuestion,
  upsertQuestion,
} from "./question-authoring.js";
import "./style.css";
import {
  type EvaluationSummary,
  type NoulCaseQuality,
  type RunView,
} from "./types.js";
import { metrics, questionResults, runOutcome } from "./questions.js";
import {
  esc,
  sdkLabel,
  questionEditor,
  questionReferencesMarkup,
  expectationLabel,
  expectationOptions,
  expectedValue,
  resultHeaders,
  resultRow,
  metricDetails,
} from "./question-presentation.js";
import {
  defaultPrimitiveCaseId,
  primitiveResultsMarkup,
} from "./primitive-result-presentation.js";
import { EvaluationWorkspace } from "./workspace.js";
import { decodeSuite } from "./snapshots.js";
import { api } from "./api.js";
import { registerWebMCP } from "./webmcp.js";
import { animate } from "motion";
import { stateObject, stateErrors, validateSchema } from "./state-schema.js";
import { compareRuns, type CaseTransition } from "./run-comparison.js";
import {
  mountRunHistoryCharts,
  type ResourceMetric,
} from "./run-history-chart.js";
import { orderedRunSummaries } from "./run-history.js";
import {
  prepareRunHistory,
  type RunHistoryPresentation,
} from "./run-history-presentation.js";
import {
  RunHistoryWorkflow,
  type RunHistoryFailureTarget,
} from "./run-history-workflow.js";
const root = document.querySelector<HTMLDivElement>("#app")!;
let evaluations: EvaluationSummary[] = [];
let tab = "results";
let search = "";
let statusFilter = "all";
let archiveFilter = "active";
let questionTypeFilter = "all";
let creationTrigger = "new-evaluation";
const workspace = new EvaluationWorkspace({
  read: async (id, signal, view) => {
    const query = new URLSearchParams();
    if (view?.includeRun) query.set("includeRun", "1");
    if (view?.runId) query.set("run", view.runId);
    const document = await api(
      `/api/evaluations/${encodeURIComponent(id)}${query.size ? `?${query}` : ""}`,
      "GET",
      undefined,
      signal,
    );
    return {
      ...document,
      suite: decodeSuite(document.suite),
      runs: document.runs,
    };
  },
  write: (id, snapshot, expectedRevision, signal) =>
    api(
      `/api/evaluations/${encodeURIComponent(id)}`,
      "PUT",
      { suite: snapshot, revision: expectedRevision },
      signal,
    ),
  archive: (id, archived, expectedRevision, signal) =>
    api(
      `/api/evaluations/${encodeURIComponent(id)}/${archived ? "archive" : "restore"}`,
      "POST",
      { revision: expectedRevision },
      signal,
    ),
});
const runHistory = new RunHistoryWorkflow({
  historyPage: (id, cursor, signal) => {
    const query = new URLSearchParams();
    if (cursor !== undefined) query.set("before", String(cursor));
    return api(
      `/api/evaluations/${encodeURIComponent(id)}/runs${query.size ? `?${query}` : ""}`,
      "GET",
      undefined,
      signal,
    );
  },
  async runView(id, runId, signal) {
    const selected = await api(
      `/api/runs/${encodeURIComponent(runId)}/view`,
      "GET",
      undefined,
      signal,
    );
    if (selected.run.evaluationId !== id)
      throw Error("Run not found in this evaluation.");
    return selected.run;
  },
  noulQuality: (id, questionId, datasetKey, signal) => {
    const query = new URLSearchParams({
      question: questionId,
      dataset: datasetKey,
    });
    return api(
      `/api/evaluations/${encodeURIComponent(id)}/noul-quality?${query}`,
      "GET",
      undefined,
      signal,
    );
  },
});
let configured = false;
let draftQuestion = "judgment";
let resourceMetric: ResourceMetric = "cost";
let disposeHistoryCharts: (() => void) | null = null;
let noulGridScrollLeft = 0;
let historyFocusRestore: string | null = null;
let historyFocusCommitted = false;
let historyFocusOwner: symbol | null = null;
let requestedTraceCase: string | null = null;
let traceView: {
  runId: string;
  questionId: string;
  caseId: string;
  markup: string;
} | null = null;
let primitiveResultSelection: {
  runId: string;
  questionId: string;
  caseId: string;
} | null = null;
let comparisonHistoryOpen = false;
const pendingRuns = new Set<string>();
const historySnapshot = () => runHistory.snapshot();
const historyFailure = (target: RunHistoryFailureTarget) =>
  historySnapshot().failures.find((item) => item.target === target);
function isRunning(id: string) {
  return (
    pendingRuns.has(id) ||
    evaluations.some((e) => e.id === id && e.latestRun?.status === "running") ||
    (workspace.id === id &&
      historySnapshot().runs.some((r) => r.status === "running"))
  );
}
const disclosures = new Disclosures(() => render());
let stateView: "form" | "json" = "form";
let schemaOpen = false;
let traceRequest = 0;
function clearTrace() {
  traceRequest++;
  traceView = null;
}
function traceMarkup(runId: string, questionId: string) {
  return traceView?.runId === runId && traceView.questionId === questionId
    ? traceView.markup
    : "";
}
const money = (n: number | null) =>
  n === null ? "Unavailable" : `$${n.toFixed(8)}`;
function rationaleForDisplay(value: string | undefined) {
  return (value ?? "").replace(
    /^Proposed\s+—\s+awaiting\s+.+?(?:’s|'s)\s+review\.\s*/u,
    "",
  );
}
function runOutcomeMarkup(outcome: ReturnType<typeof runOutcome>) {
  const label = {
    running: "Running",
    complete: "Complete",
    partial: "Partial success",
    failed: "Failed",
  }[outcome];
  const icon =
    outcome === "partial"
      ? '<path d="M12 3 2 21h20L12 3Z"/><path d="M12 9v5m0 3h.01"/>'
      : outcome === "failed"
        ? '<path d="m6 6 12 12M18 6 6 18"/>'
        : "";
  return `<span class="run-outcome ${outcome}" data-run-outcome="${outcome}">${icon ? `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icon}</svg>` : ""}${label}</span>`;
}
function orderedHistory() {
  return orderedRunSummaries(historySnapshot().runs);
}
function percent(value: number | null) {
  return value === null ? "—" : `${(value * 100).toFixed(1)}%`;
}
function fitTextareaToContent(textarea: HTMLTextAreaElement) {
  textarea.style.height = "auto";
  const border = textarea.offsetHeight - textarea.clientHeight;
  textarea.style.height = `${textarea.scrollHeight + border}px`;
}
let questionInputResizeFrame = 0;
function refitQuestionInputs() {
  cancelAnimationFrame(questionInputResizeFrame);
  questionInputResizeFrame = requestAnimationFrame(() => {
    root
      .querySelectorAll<HTMLTextAreaElement>("textarea.question-input")
      .forEach(fitTextareaToContent);
  });
}
function signed(value: number | null, scale = 1, suffix = "") {
  if (value === null) return "—";
  const amount = value * scale;
  return `${amount > 0 ? "+" : ""}${amount.toFixed(scale === 100 ? 1 : 3)}${suffix}`;
}
function resourceAmount(key: ResourceMetric, value: number | null) {
  if (value === null) return "—";
  if (key === "cost") return money(value);
  if (key === "latencyMs") return `${(value / 1000).toFixed(2)}s`;
  return value.toLocaleString();
}
function transitionLabel(value: CaseTransition) {
  return {
    improved: "Improved",
    regressed: "Regressed",
    unchanged: "Unchanged",
    "newly-errored": "New error",
    recovered: "Recovered",
  }[value];
}
function selectedMetricRows(run: RunView) {
  return run.suite.questions
    .map((question) => {
      const value = metrics(run, question.id);
      const primary = question.type === "score" ? "Pass rate" : "Accuracy";
      const secondary =
        question.type === "score"
          ? "Mean absolute error"
          : question.type === "choice"
            ? "Multiclass Brier"
            : "Brier error";
      const secondaryValue =
        question.type === "score" ? value.meanAbsoluteError : value.brier;
      return `<tr><th scope="row"><strong>${esc(question.name)}</strong><small>${esc(question.type)}</small></th><td>${primary}<small>${percent(value.accuracy)}</small></td><td>${secondary}<small>${secondaryValue?.toFixed(3) ?? "—"}</small></td></tr>`;
    })
    .join("");
}
function selectedMetricsMarkup(run: RunView) {
  return `<div class="comparison-section"><h3>Primitive metrics</h3><div class="table-wrap"><table class="metric-change-table selected-metric-table"><thead><tr><th>Primitive</th><th>Primary metric</th><th>Secondary metric</th></tr></thead><tbody>${selectedMetricRows(run)}</tbody></table></div></div>`;
}
function comparisonInspectorMarkup(run: RunView | null) {
  if (!run) return "";
  const history = historySnapshot();
  const runFailure = historyFailure("run");
  const summary = history.runs.find((item) => item.id === run.id);
  const base = `<div class="inspector-heading"><div><h2>Selected run</h2><p>${new Date(run.createdAt).toLocaleString()} · ${esc(run.suite.model)} · ${runOutcomeMarkup(runOutcome(run))}</p></div><a class="button" href="#selected-run-results">View run details</a></div><dl class="run-facts"><div><dt>Case set</dt><dd>${summary ? `Cohort ${esc(summary.datasetKey.slice(0, 8))}` : "Saved dataset"}</dd></div><div><dt>Input tokens</dt><dd>${metrics(run).inputTokens.toLocaleString()}</dd></div><div><dt>Output tokens</dt><dd>${metrics(run).outputTokens.toLocaleString()}</dd></div><div><dt>Latency</dt><dd>${(metrics(run).latencyMs / 1000).toFixed(2)}s</dd></div><div><dt>Estimated cost</dt><dd>${money(metrics(run).cost)}</dd></div></dl>`;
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
      const primaryClass =
        item.primaryDelta === null || item.primaryDelta === 0
          ? ""
          : item.primaryDelta > 0
            ? "good"
            : "bad";
      const secondaryClass =
        item.secondaryDelta === null || item.secondaryDelta === 0
          ? ""
          : item.secondaryDelta < 0
            ? "good"
            : "bad";
      return `<tr><th scope="row"><strong>${esc(item.questionName)}</strong><small>${esc(item.type)}</small></th><td>${esc(item.primaryLabel)}<small>${percent(item.primaryBefore)} → ${percent(item.primaryAfter)}</small></td><td class="${primaryClass}">${signed(item.primaryDelta, 100, " pts")}</td><td>${esc(item.secondaryLabel)}<small>${item.secondaryBefore?.toFixed(3) ?? "—"} → ${item.secondaryAfter?.toFixed(3) ?? "—"}</small></td><td class="${secondaryClass}">${signed(item.secondaryDelta)}</td></tr>`;
    })
    .join("");
  const definitionMarkup = comparison.definitions.length
    ? `<div class="definition-changes"><h3>Definition changes</h3>${comparison.definitions.map((change) => `<details><summary>${esc(change.label)}</summary><div class="change-pair"><div><strong>Previous</strong><p>${esc(change.before ?? "Not present")}</p></div><div><strong>Selected</strong><p>${esc(change.after ?? "Not present")}</p></div></div></details>`).join("")}</div>`
    : '<div class="definition-changes"><h3>Definition changes</h3><p class="hint">No model, instructions, criteria, threshold, rubric, option, or primitive-set changes.</p></div>';
  const transitionOrder: CaseTransition[] = [
    "regressed",
    "newly-errored",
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
  return `${base}<p class="comparison-baseline">Compared with the nearest earlier run on this exact case set · ${beforeDate}</p><div class="comparison-section"><h3>Metric changes</h3><div class="table-wrap"><table class="metric-change-table"><thead><tr><th>Primitive</th><th>Primary metric</th><th>Δ</th><th>Secondary metric</th><th>Δ</th></tr></thead><tbody>${metricRows}</tbody></table></div></div>${definitionMarkup}<div class="comparison-section"><h3>Case × primitive changes</h3>${caseMarkup || '<p class="hint">No comparable case results are available.</p>'}</div><div class="comparison-section"><h3>Resource changes</h3><div class="table-wrap"><table><thead><tr><th>Measure</th><th>Previous</th><th>Selected</th><th>Δ</th></tr></thead><tbody>${resourceKeys.map((key) => `<tr><th scope="row">${resourceNames[key]}</th><td>${resourceAmount(key, resources.before[key])}</td><td>${resourceAmount(key, resources.after[key])}</td><td>${resourceAmount(key, resources.delta[key])}</td></tr>`).join("")}</tbody></table></div></div>`;
}
function historyQuestion(run: RunView | null) {
  if (!run) return null;
  const questionId = historySnapshot().selectedQuestionId;
  return (
    run.suite.questions.find((question) => question.id === questionId) ??
    run.suite.questions[0] ??
    null
  );
}
function noulCellState(
  cell: NoulCaseQuality,
  threshold: number,
): "strong" | "near" | "miss" | "unavailable" {
  if (cell.probability === null || cell.correct === null || cell.error)
    return "unavailable";
  if (!cell.correct) return "miss";
  return Math.abs(cell.probability - threshold) <= 0.1 ? "near" : "strong";
}
function noulIssueCells(run: RunView) {
  const question = historyQuestion(run);
  const noulQualityState = historySnapshot().noulQuality;
  const noulQuality =
    noulQualityState.status === "ready" ? noulQualityState.history : null;
  if (!noulQuality || question?.type !== "noul") return [];
  return noulQuality.runs.flatMap((qualityRun) =>
    qualityRun.cases.flatMap((cell) => {
      const state = noulCellState(cell, qualityRun.threshold);
      return state === "near" || state === "miss"
        ? [{ run: qualityRun, cell, state }]
        : [];
    }),
  );
}
function caseStateMarkup(run: RunView, state: string) {
  try {
    const parsed = JSON.parse(state) as unknown;
    if (
      parsed &&
      typeof parsed === "object" &&
      !Array.isArray(parsed) &&
      Object.values(parsed).every((value) => typeof value === "string")
    ) {
      const labels = new Map(
        (run.suite.stateSchema ?? []).map((field) => [field.key, field.label]),
      );
      return `<dl class="case-diagnosis-state">${Object.entries(parsed)
        .map(
          ([key, value]) =>
            `<div><dt>${esc(labels.get(key) ?? key)}</dt><dd>${esc(value)}</dd></div>`,
        )
        .join("")}</dl>`;
    }
  } catch {
    // Plain-text case state is valid and is rendered below.
  }
  return `<p class="case-state-text">${esc(state)}</p>`;
}
function noulCaseInspectorMarkup(run: RunView) {
  const question = historyQuestion(run);
  const history = historySnapshot();
  const selection = history.selectedCase;
  const noulQuality =
    history.noulQuality.status === "ready" ? history.noulQuality.history : null;
  const base = `<section id="case-diagnosis" class="case-diagnosis" aria-labelledby="case-diagnosis-title">`;
  if (!selection)
    return `${base}<div class="case-diagnosis-empty"><h3 id="case-diagnosis-title">Case diagnosis</h3><p>Select a percentage in the grid to explain that case result, its threshold decision, and its Brier contribution.</p></div></section>`;
  const qualityRun = noulQuality?.runs.find(
    (item) => item.runId === selection.runId,
  );
  const cell = qualityRun?.cases.find(
    (item) => item.caseId === selection.caseId,
  );
  const result = run.results.find((item) => item.case.id === selection.caseId);
  if (!qualityRun || !cell || !result || question?.type !== "noul")
    return `${base}<div class="case-diagnosis-empty"><h3 id="case-diagnosis-title">Case diagnosis</h3><p>This saved case result is unavailable.</p></div></section>`;
  const order = new Map(
    orderedHistory().map((item, index) => [item.id, index + 1]),
  );
  const runNumber = order.get(qualityRun.runId) ?? qualityRun.sequence;
  const state = noulCellState(cell, qualityRun.threshold);
  const stateLabel =
    state === "strong"
      ? "Comfortable match"
      : state === "near"
        ? "Near threshold"
        : state === "miss"
          ? "Miss"
          : "Unavailable";
  const yes = cell.probability;
  const no = yes === null ? null : 1 - yes;
  const predicted = yes === null ? null : yes >= qualityRun.threshold;
  const expectedLabel = cell.expected ? "Yes" : "No";
  const predictedLabel =
    predicted === null ? "Unavailable" : predicted ? "Yes" : "No";
  const threshold = `${Math.round(qualityRun.threshold * 100)}% Yes threshold`;
  const explanation =
    yes === null
      ? cell.error || "This run did not return a usable probability."
      : `Expected ${expectedLabel}. The model gave ${Math.round(yes * 100)}% to Yes and ${Math.round(no! * 100)}% to No. At this run’s ${threshold}, that produced ${predictedLabel}${cell.correct ? ", matching the authored expectation." : ", which missed the authored expectation."}`;
  const expected = result.case.expectations[question.id];
  const issues = noulIssueCells(run);
  const issueIndex = issues.findIndex(
    (item) =>
      item.run.runId === selection.runId &&
      item.cell.caseId === selection.caseId,
  );
  const previousIssue =
    issueIndex >= 0 && issues.length > 1
      ? issues[(issueIndex - 1 + issues.length) % issues.length]
      : null;
  const nextIssue =
    issueIndex < 0
      ? (issues[0] ?? null)
      : issues.length > 1
        ? issues[(issueIndex + 1) % issues.length]
        : null;
  const selectedRunIndex = noulQuality!.runs.findIndex(
    (item) => item.runId === qualityRun.runId,
  );
  const previousRun =
    selectedRunIndex > 0 ? noulQuality!.runs[selectedRunIndex - 1] : null;
  const previousCell = previousRun?.cases.find(
    (item) => item.caseId === cell.caseId,
  );
  const previousState =
    previousRun && previousCell
      ? noulCellState(previousCell, previousRun.threshold)
      : null;
  const comparison = previousCell
    ? `<p class="case-diagnosis-previous"><strong>Previous comparable run #${order.get(previousRun!.runId) ?? previousRun!.sequence}:</strong> ${previousCell.expectedSupport === null ? "unavailable" : `${Math.round(previousCell.expectedSupport * 100)}% expected-answer support`} · ${previousState === "strong" ? "comfortable match" : previousState === "near" ? "near threshold" : previousState === "miss" ? "miss" : "unavailable"}${previousCell.expectedSupport !== null && cell.expectedSupport !== null ? ` · ${signed(cell.expectedSupport - previousCell.expectedSupport, 100, " pts")}` : ""}</p>`
    : '<p class="case-diagnosis-previous"><strong>First comparable result for this case.</strong></p>';
  const issueButton = (label: string, issue: (typeof issues)[number] | null) =>
    issue
      ? `<button type="button" data-quality-nav-run="${esc(issue.run.runId)}" data-quality-nav-case="${esc(issue.cell.caseId)}">${label}</button>`
      : "";
  return `${base}<p class="sr-only" role="status">Case diagnosis updated: ${esc(cell.caseName)}, run #${runNumber}, ${stateLabel}. ${esc(explanation)}</p><div class="case-diagnosis-heading"><div><div class="case-diagnosis-title-line"><h3 id="case-diagnosis-title">${esc(cell.caseName)}</h3><span class="diagnosis-state ${state}">${stateLabel}</span></div><p>Run #${runNumber} · ${new Date(qualityRun.createdAt).toLocaleString()} · Noul</p></div><a class="button" href="/evaluations/${encodeURIComponent(workspace.id!)}/results?run=${encodeURIComponent(qualityRun.runId)}&trace=${encodeURIComponent(cell.caseId)}&question=${encodeURIComponent(question.id)}#selected-run-results">View request trace</a></div><p class="diagnosis-explanation">${esc(explanation)}</p><div class="diagnosis-measures"><div><span>Expected answer</span><strong>${expectedLabel}</strong><small>${esc(rationaleForDisplay(expected?.rationale) || "No authored rationale")}</small></div><div><span>Model judgment</span><strong>${yes === null ? "Unavailable" : `Yes ${Math.round(yes * 100)}%`}</strong><small>Decision ${predictedLabel} at the saved threshold</small></div><div><span>Brier contribution ↓</span><strong>${cell.brier?.toFixed(3) ?? "—"}</strong><small>0 means perfect · 1 means confidently wrong</small></div></div>${comparison}<div class="diagnosis-detail-stack"><section class="diagnosis-input"><h4>Case input</h4>${caseStateMarkup(run, result.case.state)}</section><section class="diagnosis-context"><h4>Evaluation setup</h4><dl class="diagnosis-context-facts"><div><dt>Model</dt><dd>${esc(run.suite.model)}</dd></div><div><dt>Yes threshold</dt><dd>${Math.round(qualityRun.threshold * 100)}%</dd></div></dl><dl class="diagnosis-prompt-context"><div><dt>Instructions</dt><dd>${esc(question.instructions)}</dd></div><div><dt>Yes criteria</dt><dd>${esc(question.yes)}</dd></div><div><dt>No criteria</dt><dd>${esc(question.no)}</dd></div></dl></section></div><div class="case-diagnosis-actions">${issueButton("Previous flagged result", previousIssue)}${issueButton("Next flagged result", nextIssue)}<a href="#selected-run-results">View run details</a></div></section>`;
}
function noulQualityGridMarkup(run: RunView) {
  const question = historyQuestion(run);
  const history = historySnapshot();
  const qualityState = history.noulQuality;
  if (qualityState.status === "loading")
    return '<div class="quality-loading" role="status">Loading case quality history…</div>';
  if (qualityState.status === "error")
    return `<div class="quality-loading error" role="alert"><strong>Could not load case quality history.</strong><span>${esc(qualityState.failure.detail)}</span><button type="button" id="retry-noul-quality">Retry</button></div>`;
  if (qualityState.status !== "ready" || question?.type !== "noul")
    return '<div class="quality-loading" role="status">Preparing case quality history…</div>';
  const noulQuality = qualityState.history;
  const runs = noulQuality.runs;
  const selected = runs.find((item) => item.runId === run.id) ?? runs.at(-1);
  if (!selected || !runs.length)
    return '<div class="quality-loading">No comparable Noul case results are available.</div>';
  const order = new Map(
    orderedHistory().map((item, index) => [item.id, index + 1]),
  );
  const cases = selected.cases;
  const byRun = new Map(
    runs.map((item) => [
      item.runId,
      new Map(item.cases.map((cell) => [cell.caseId, cell])),
    ]),
  );
  const headers = runs
    .map((item) => {
      const valid = item.cases.filter((cell) => cell.correct !== null);
      const correct = valid.filter((cell) => cell.correct).length;
      const label = `Run #${order.get(item.runId) ?? item.sequence}`;
      return `<th scope="col" class="quality-run ${item.runId === run.id ? "selected" : ""}"><button type="button" data-history-run="${esc(item.runId)}" aria-label="Select ${label} from ${new Date(item.createdAt).toLocaleString()}"><strong>#${order.get(item.runId) ?? item.sequence}</strong><span>${valid.length ? `${correct}/${valid.length} correct` : "No valid answers"}</span><small>Mean Brier ${item.meanBrier?.toFixed(3) ?? "—"}</small></button></th>`;
    })
    .join("");
  const rows = cases
    .map((reference) => {
      const cells = runs
        .map((item) => {
          const cell = byRun.get(item.runId)?.get(reference.caseId);
          if (!cell)
            return '<td class="quality-cell unavailable"><span>—</span><small>Unavailable</small></td>';
          const state = noulCellState(cell, item.threshold);
          const support =
            cell.expectedSupport === null
              ? "—"
              : `${Math.round(cell.expectedSupport * 100)}%`;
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
            history.selectedCase?.runId === item.runId &&
            history.selectedCase.caseId === reference.caseId;
          return `<td class="quality-cell ${state} ${item.runId === run.id ? "selected" : ""} ${selected ? "inspecting" : ""}"><button type="button" data-quality-run="${esc(item.runId)}" data-quality-case="${esc(reference.caseId)}" aria-pressed="${selected}" aria-label="${esc(`${reference.caseName}, run #${order.get(item.runId) ?? item.sequence}: ${details}. ${selected ? "Selected for case diagnosis." : "Select for case diagnosis."}`)}" title="${esc(details)}"><strong>${support}</strong>${state === "strong" ? "" : `<small>${state === "near" ? "Near" : state === "miss" ? "Miss" : "Unavailable"}</small>`}</button></td>`;
        })
        .join("");
      return `<tr><th scope="row"><strong>${esc(reference.caseName)}</strong><small>Expected ${reference.expected ? "Yes" : "No"}</small></th>${cells}</tr>`;
    })
    .join("");
  return `<div class="quality-legend" aria-label="Case quality legend"><span><i class="quality-swatch strong"></i>Comfortable match</span><span><i class="quality-swatch near"></i>Near threshold</span><span><i class="quality-swatch miss"></i>Does not match</span><span><i class="quality-swatch unavailable"></i>Unavailable</span></div><div class="noul-grid-scroll" tabindex="0" aria-label="Noul case quality by comparable saved run"><table class="noul-quality-grid"><thead><tr><th scope="col" class="quality-case-heading">Case</th>${headers}</tr></thead><tbody>${rows}</tbody></table></div><p class="quality-note">Percentages show probability assigned to the authored expected answer. Mean Brier is the average squared probability error; lower is better. Colors use each run’s saved threshold.</p>`;
}
function historyTableMarkup(presentation: RunHistoryPresentation) {
  return `<details class="history-data"><summary>Select a run or view exact values and changes</summary><div class="table-wrap"><table><thead><tr><th>Run</th><th>Status</th><th>Case set</th><th>Changes</th><th>Best observed</th>${presentation.questions.map((question) => `<th>${esc(question.name)}<small>${question.type} · ${question.type === "score" ? "Pass rate" : "Accuracy"}</small></th>`).join("")}<th>Cost</th><th>Tokens</th><th>Latency</th></tr></thead><tbody>${presentation.tableRows.map((row) => `<tr class="${row.run.id === historySnapshot().run?.id ? "selected-run-row" : ""}"><th scope="row"><button class="table-run-link" data-history-run="${esc(row.run.id)}">#${row.index}<small>${new Date(row.run.createdAt).toLocaleString()}</small></button></th><td>${runOutcomeMarkup(row.run.outcome)}</td><td>${esc(row.run.datasetKey.slice(0, 8))}</td><td>${esc(row.changes.join(" · ") || "None")}</td><td>${presentation.showBest ? esc(row.bestQuestions.join(" · ") || "—") : "Pending complete history"}</td>${presentation.questions.map((question) => `<td>${percent(row.questionValues[question.key])}</td>`).join("")}<td>${money(row.resources.cost)}</td><td>${row.resources.totalTokens.toLocaleString()}</td><td>${(row.resources.latencyMs / 1000).toFixed(2)}s</td></tr>`).join("")}</tbody></table></div></details>`;
}
function runHistoryMarkup(
  run: RunView | null,
  presentation: RunHistoryPresentation,
) {
  const history = historySnapshot();
  const runs = presentation.runs;
  const historyError = historyFailure("history");
  const loading = history.historyStatus === "loading";
  if (!runs.length)
    return `<section class="run-history-surface"><div class="history-title"><div><h2>Run history</h2><p>Quality and resource trends will appear here after the first saved run.</p></div></div><div class="empty"><h3>Your first point starts the timeline.</h3><p>Run this jeval to save its immutable definition, case set, results, and resources.</p></div></section>`;
  const question = historyQuestion(run);
  const questionPicker = run
    ? `<label class="history-question-picker">Primitive<select id="history-question">${run.suite.questions.map((item) => `<option value="${esc(item.id)}" ${item.id === question?.id ? "selected" : ""}>${esc(item.name)} · ${esc(item.type)}</option>`).join("")}</select></label>`
    : "";
  const quality =
    run && question?.type === "noul"
      ? `${noulQualityGridMarkup(run)}${noulCaseInspectorMarkup(run)}`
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
  return `<section class="run-history-surface" aria-labelledby="run-history-heading"><div class="history-title"><div><h2 id="run-history-heading">Run history</h2><p>${runs.length} saved run${runs.length === 1 ? "" : "s"}${historyState}</p></div></div>${legend}${overviewBeforeQuality}<div class="history-controls">${questionPicker}<label class="run-picker">Selected run<select id="history-run-picker">${runs.map((item, index) => `<option value="${esc(item.id)}" ${item.id === run?.id ? "selected" : ""}>Run #${index + 1} · ${new Date(item.createdAt).toLocaleString()} · ${esc(item.outcome)}</option>`).join("")}</select></label></div><div id="history-load-status" class="sr-only" role="status">${historyError ? `Could not load complete history. ${esc(historyError.detail)}` : loading ? "Loading older run summaries." : "Complete run history loaded."}</div><div class="quality-heading"><h3>${question?.type === "noul" ? "Selected primitive case quality" : "Selected primitive trend"}</h3><p>${question?.type === "noul" ? "Each row is one case. Compare continuous probability quality and thresholded decisions without combining primitives." : "Inspect this primitive in detail using its native metric."}</p></div>${quality}<div class="history-after-diagnosis">${overviewAfterQuality}<div class="status-track"><strong>Run status and changes</strong><div class="history-chart-scroll" tabindex="0" aria-label="Run status and definition change events. Exact statuses are also listed in the run history table."><div id="status-history-chart" class="history-chart"></div></div></div><div class="resource-heading"><div><h3>Shared request resources</h3><p>Resources cover the whole batched run, not an individual primitive.</p></div><label>Measure<select id="resource-metric"><option value="cost" ${resourceMetric === "cost" ? "selected" : ""}>Estimated cost</option><option value="totalTokens" ${resourceMetric === "totalTokens" ? "selected" : ""}>Total tokens</option><option value="inputTokens" ${resourceMetric === "inputTokens" ? "selected" : ""}>Input tokens</option><option value="outputTokens" ${resourceMetric === "outputTokens" ? "selected" : ""}>Output tokens</option><option value="latencyMs" ${resourceMetric === "latencyMs" ? "selected" : ""}>Summed latency</option></select></label></div><div class="history-chart-scroll" tabindex="0" aria-label="Run resource trend. Use the run history table below for a text equivalent."><div id="resource-history-chart" class="history-chart resource-chart"></div></div>${historyTableMarkup(presentation)}<section id="run-inspector" class="run-inspector" aria-live="polite">${comparisonInspectorMarkup(run)}</section></div></section>`;
}
function updateSaveState() {
  const archiveButton = document.querySelector<HTMLButtonElement>(
    "#archive-evaluation",
  );
  if (archiveButton)
    archiveButton.disabled =
      workspace.dirty || (!!workspace.id && workspace.isSaving(workspace.id));
  const saveButton = document.querySelector<HTMLButtonElement>("#save");
  if (saveButton && workspace.id)
    saveButton.disabled = workspace.isSaving(workspace.id);
  updateRunControls();
  const el = document.querySelector("#save-state");
  if (el) el.textContent = workspace.dirty ? " · Unsaved changes" : "";
}
const unsubscribeWorkspace = workspace.subscribe(updateSaveState);
import.meta.hot?.dispose(unsubscribeWorkspace);
function updateRunControls() {
  root
    .querySelectorAll<HTMLButtonElement>("[data-sidebar-run]")
    .forEach((button) => {
      const id = button.dataset.sidebarRun!;
      const busy = isRunning(id);
      const hasDraft = workspace.hasUnsavedChanges(id);
      const name = evaluations.find((e) => e.id === id)?.name ?? "jeval";
      button.disabled =
        !configured || !!hasDraft || busy || workspace.isSaving(id);
      button.classList.toggle("is-running", busy);
      button.setAttribute("aria-busy", String(busy));
      button.setAttribute(
        "aria-label",
        `${busy ? "Running" : "Run saved"} ${name}`,
      );
      button.title = busy
        ? "Running…"
        : hasDraft
          ? "Save changes before running"
          : !configured
            ? "Configure an API key to run"
            : `Run saved ${name}`;
      button.innerHTML = busy
        ? '<span class="run-spinner" aria-hidden="true"></span>'
        : '<svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14l11-7z" fill="currentColor"/></svg>';
    });
  const button = document.querySelector<HTMLButtonElement>("#run");
  if (button && workspace.id) {
    const busy = isRunning(workspace.id);
    button.disabled =
      !!workspace.archivedAt || busy || workspace.isSaving(workspace.id);
    button.setAttribute("aria-busy", String(busy));
    button.innerHTML = busy
      ? '<span class="run-spinner" aria-hidden="true"></span><span class="sr-only">Running evaluation</span>'
      : "Run evaluation";
  }
}
function markDirty() {
  workspace.markDirty();
  updateSaveState();
}
function notify(message: string, error = false) {
  const el = document.querySelector<HTMLElement>("#notice")!;
  el.textContent = message;
  el.className = error ? "notice error" : "notice";
}
function creationDialogMarkup() {
  return `<dialog id="create-dialog" aria-labelledby="create-title"><form id="create-evaluation" class="create-evaluation"><h2 id="create-title">New evaluation</h2><p id="create-error" role="alert"></p><p>Primitives share the same case state. Add Noul, Choice, or Score primitives in Definition.</p><label>Evaluation name<input id="new-name" required maxlength="200" placeholder="For example, refund requests"></label><label>Description <span class="hint">Optional</span><textarea id="new-description" rows="4" maxlength="20000" placeholder="Describe what this jeval tests."></textarea></label><div class="actions"><button type="submit" class="primary">Create evaluation</button><button type="button" id="cancel-create">Cancel</button></div></form></dialog>`;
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
function shellStart() {
  return `<header><a class="brand" href="/" data-home>jevals<span>Evaluation workbench</span></a><span class="connection">${configured ? "API key configured" : "API key needed"}</span></header><div class="app-layout"><aside class="sidebar"><nav aria-label="Main navigation"><a href="/" data-home class="nav-home ${!workspace.id ? "selected" : ""}">Evaluations</a><h2>Saved evaluations</h2>${evaluations
    .filter((e) => !e.archivedAt)
    .map((e) => {
      const hasDraft = workspace.hasUnsavedChanges(e.id);
      const running = isRunning(e.id);
      const disabled =
        !configured || hasDraft || running || workspace.isSaving(e.id);
      const title = hasDraft
        ? "Save changes before running"
        : !configured
          ? "Configure an API key to run"
          : running
            ? "Running…"
            : `Run saved ${e.name}`;
      return `<div class="sidebar-evaluation ${workspace.id === e.id ? "selected" : ""}"><a href="/evaluations/${e.id}/results" data-evaluation="${e.id}" class="nav-evaluation"><span>${esc(e.name)}</span><small>${e.questionCount} primitive${e.questionCount === 1 ? "" : "s"} · ${e.caseCount} cases</small></a><button type="button" class="sidebar-run ${running ? "is-running" : ""}" data-sidebar-run="${e.id}" aria-label="${running ? "Running" : "Run saved"} ${esc(e.name)}" aria-busy="${running}" title="${esc(title)}" ${disabled ? "disabled" : ""}>${running ? '<span class="run-spinner" aria-hidden="true"></span>' : '<svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14l11-7z" fill="currentColor"/></svg>'}</button></div>`;
    })
    .join(
      "",
    )}</nav><div class="sidebar-actions"><button id="sidebar-glossary" type="button" aria-haspopup="dialog" aria-controls="glossary-dialog">Glossary</button><button id="sidebar-create" class="primary" type="button">Create jeval</button></div></aside>${creationDialogMarkup()}${glossaryMarkup()}`;
}
function bindNavigation() {
  const glossary = root.querySelector<HTMLDialogElement>("#glossary-dialog")!;
  root.querySelector<HTMLButtonElement>("#sidebar-glossary")!.onclick = () => {
    disclosures.open(
      glossary,
      root.querySelector<HTMLButtonElement>("#sidebar-glossary")!,
    );
  };
  root.querySelector<HTMLButtonElement>("#close-glossary")!.onclick = () =>
    glossary.close();

  root.querySelectorAll<HTMLAnchorElement>("[data-home]").forEach(
    (el) =>
      (el.onclick = (e) => {
        e.preventDefault();
        void navigate(null);
      }),
  );
  root.querySelectorAll<HTMLAnchorElement>("[data-evaluation]").forEach(
    (el) =>
      (el.onclick = (e) => {
        e.preventDefault();
        void navigate(el.dataset.evaluation!);
      }),
  );
  root.querySelectorAll<HTMLButtonElement>("[data-sidebar-run]").forEach(
    (button) =>
      (button.onclick = async (event) => {
        event.stopPropagation();
        const id = button.dataset.sidebarRun!;
        if (isRunning(id)) return;
        if (!workspace.canMutate(id)) {
          notify("Finish saving changes before running this jeval.", true);
          return;
        }
        pendingRuns.add(id);
        let runError: string | null = null;
        updateRunControls();
        try {
          const result = await api("/api/runs", "POST", { evaluationId: id });
          await navigate(id, "results", true, result.id);
        } catch (e) {
          runError = (e as Error).message;
        } finally {
          pendingRuns.delete(id);
          render();
          notify(
            runError ?? "Run started. Results are saved locally.",
            !!runError,
          );
        }
      }),
  );
  bindCreationDialog();
}
async function navigate(
  id: string | null,
  nextTab = "results",
  push = true,
  runId: string | null = null,
  traceCase: string | null = null,
  questionId: string | null = null,
) {
  try {
    if (nextTab === "runs") nextTab = "results";
    if (!["results", "cases", "definition"].includes(nextTab))
      throw Error("Unknown evaluation page.");
    let list: { evaluations: EvaluationSummary[]; configured: boolean };
    const previousEvaluation = workspace.id;
    const opened = await workspace.navigate(
      id,
      async () => {
        list = await api("/api/evaluations");
      },
      {
        includeRun: nextTab === "results",
        ...(runId ? { runId } : {}),
      },
    );
    if (!opened) return;
    tab = nextTab;
    evaluations = list!.evaluations;
    configured = list!.configured;
    requestedTraceCase = nextTab === "results" ? traceCase : null;
    const document = opened === true ? null : opened;
    if (nextTab === "results" && id && document) {
      runHistory.open({
        evaluationId: id,
        runs: document.runs,
        cursor: document.runCursor,
        run: document.selectedRun,
        selectedQuestionId:
          questionId ??
          (previousEvaluation === id
            ? historySnapshot().selectedQuestionId
            : draftQuestion),
      });
    } else {
      await runHistory.send({
        type: previousEvaluation === id && id ? "suspend" : "close",
      });
    }
    clearTrace();
    if (previousEvaluation !== id) {
      noulGridScrollLeft = 0;
      comparisonHistoryOpen = false;
    }
    schemaOpen = false;
    disclosures.clear();
    if (push)
      history.pushState(
        {},
        "",
        id
          ? `/evaluations/${id}/${nextTab}${runId && nextTab === "results" ? `?run=${encodeURIComponent(runId)}${traceCase ? `&trace=${encodeURIComponent(traceCase)}` : ""}${questionId ? `&question=${encodeURIComponent(questionId)}` : ""}` : ""}`
          : "/",
      );
    render();
  } catch (e) {
    if (document.querySelector("#notice")) notify((e as Error).message, true);
    else
      root.innerHTML = `${shellStart()}<main><h1>Could not open this evaluation</h1><p>${esc((e as Error).message)}</p><a href="/">Back to evaluations</a></main></div>`;
  }
}
function renderHome() {
  root.innerHTML = `${shellStart()}<main class="home"><div class="intro"><div><h1>Evaluations</h1><p>Create a judgment, review its cases, and follow its results.</p></div><button id="new-evaluation" class="primary">New jeval</button></div><p id="notice" class="notice" role="status">${evaluations.length} saved evaluation${evaluations.length === 1 ? "" : "s"}</p><div class="home-toolbar"><label>Search evaluations<input id="search" type="search" value="${esc(search)}" placeholder="Search by name"></label><label>Show<select id="archive-filter"><option value="active">Active</option><option value="archived">Archived</option><option value="all">All evaluations</option></select></label><label>Primitive types<select id="question-type-filter"><option value="all">All types</option><option value="noul">Noul only</option><option value="choice">Choice only</option><option value="score">Score only</option><option value="mixed">Mixed primitives</option></select></label><label>Run status<select id="status-filter"><option value="all">All statuses</option><option value="never">Not run yet</option><option value="complete">Complete</option><option value="failed">Failed</option><option value="running">Running</option></select></label></div><div id="evaluation-list"></div><p class="hint">Each evaluation owns its definition, state schema, cases, and run history. Results from different evaluations are kept separate.</p></main></div>`;
  bindNavigation();
  renderEvaluationList();
  const scope = document.querySelector<HTMLSelectElement>("#archive-filter")!;
  scope.value = archiveFilter;
  scope.onchange = () => {
    archiveFilter = scope.value;
    renderEvaluationList();
  };
  const filter = document.querySelector<HTMLSelectElement>("#status-filter")!;
  filter.value = statusFilter;
  filter.onchange = () => {
    statusFilter = filter.value;
    renderEvaluationList();
  };
  const types = document.querySelector<HTMLSelectElement>(
    "#question-type-filter",
  )!;
  types.value = questionTypeFilter;
  types.onchange = () => {
    questionTypeFilter = types.value;
    renderEvaluationList();
  };
  document.querySelector<HTMLInputElement>("#search")!.oninput = (e) => {
    search = (e.target as HTMLInputElement).value;
    renderEvaluationList();
  };
}
function bindCreationDialog() {
  const dialog = document.querySelector<HTMLDialogElement>("#create-dialog")!;
  dialog.onkeydown = (event) => {
    if (event.key !== "Tab") return;
    const controls = [
      ...dialog.querySelectorAll<HTMLElement>(
        "input:not(:disabled), textarea:not(:disabled), button:not(:disabled)",
      ),
    ];
    const first = controls[0],
      last = controls.at(-1);
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first?.focus();
    }
  };
  for (const id of ["new-evaluation", "sidebar-create"]) {
    const trigger = document.getElementById(id);
    if (trigger)
      trigger.onclick = () => {
        creationTrigger = id;
        disclosures.open(dialog, trigger);
      };
  }
  document.querySelector<HTMLButtonElement>("#cancel-create")!.onclick = () =>
    dialog.close();
  document.querySelector<HTMLFormElement>("#create-evaluation")!.onsubmit =
    async (e) => {
      e.preventDefault();
      const form = e.currentTarget as HTMLFormElement;
      const button = form.querySelector<HTMLButtonElement>('[type="submit"]')!;
      button.disabled = true;
      try {
        const name = document
          .querySelector<HTMLInputElement>("#new-name")!
          .value.trim();
        const created = await api("/api/evaluations", "POST", {
          name,
          description:
            document.querySelector<HTMLTextAreaElement>("#new-description")!
              .value,
          questions: [],
          model: "jev-1.13.0",
          stateSchema: [],
          cases: [],
        });
        disclosures.clear();
        dialog.close();
        await navigate(created.id, "definition");
      } catch (e) {
        document.querySelector("#create-error")!.textContent = (
          e as Error
        ).message;
        button.disabled = false;
      }
    };
}
function renderEvaluationList() {
  const visible = evaluations.filter(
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
  document.querySelector("#evaluation-list")!.innerHTML = visible.length
    ? `<div class="table-wrap"><table class="evaluation-table"><thead><tr><th>Evaluation</th><th>Primitives</th><th>Cases</th><th>Latest result</th><th>Last run</th></tr></thead><tbody>${visible.map((e) => `<tr><td><a href="/evaluations/${e.id}/results" data-evaluation="${e.id}">${esc(e.name)}</a>${e.archivedAt ? ' <span class="type-badge">Archived</span>' : ""}</td><td>${e.questionCount} · ${e.questionTypes.length ? esc(e.questionTypes.join(", ")) : "None yet"}</td><td>${e.caseCount}</td><td>${e.latestRun ? `${e.latestRun.status === "complete" && e.latestRun.metrics.accuracy !== null && e.questionCount === 1 ? `${(e.latestRun.metrics.accuracy * 100).toFixed(0)}% ${e.latestRun.metrics.type === "score" ? "pass rate" : "accuracy"}` : `${runOutcomeMarkup(e.latestRun.outcome ?? e.latestRun.status)}${e.questionCount > 1 ? " · View primitives" : ""}`}` : "Not run yet"}</td><td>${e.latestRun ? new Date(e.latestRun.createdAt).toLocaleString() : "—"}${e.archivedAt ? `<button data-restore="${e.id}" data-revision="${e.revision}" type="button" aria-label="Restore ${esc(e.name)}">Restore</button>` : ""}</td></tr>`).join("")}</tbody></table></div>`
    : `<div class="empty"><h2>No evaluations match.</h2><p>Try a different search or create a new evaluation.</p></div>`;
  bindNavigation();
  root.querySelectorAll<HTMLButtonElement>("[data-restore]").forEach(
    (button) =>
      (button.onclick = async () => {
        button.disabled = true;
        try {
          await changeArchive(
            button.dataset.restore!,
            false,
            Number(button.dataset.revision),
          );
          await refresh();
          notify("Evaluation restored.");
        } catch (e) {
          notify((e as Error).message, true);
          button.disabled = false;
        }
      }),
  );
}
async function changeArchive(
  id: string,
  archived: boolean,
  expectedRevision: number,
) {
  return workspace.changeArchive(id, archived, expectedRevision);
}
function schemaEditor() {
  const fields = workspace.suite.stateSchema ?? [];
  return `<details id="schema-editor" ${schemaOpen ? "open" : ""}><summary>State schema · ${fields.length} fields</summary><p class="hint">Define fields once for every case. Defaults initialize new cases. Renaming or removing fields keeps existing JSON values.</p>${fields.map((f, i) => `<div class="schema-field" data-schema-key="${esc(f.key)}"><div class="pair"><label>Field key<input data-field="key" data-field-index="${i}" value="${esc(f.key)}"></label><label>Label<input data-field="label" data-field-index="${i}" value="${esc(f.label)}"></label></div><div class="pair"><label>Type<select data-field="type" data-field-index="${i}"><option value="text" ${f.type === "text" ? "selected" : ""}>Text</option><option value="long-text" ${f.type === "long-text" ? "selected" : ""}>Long text</option></select></label><label class="checkbox-label"><input type="checkbox" data-field="required" data-field-index="${i}" ${f.required ? "checked" : ""}> Required</label></div><label>Default for new cases<textarea data-field="defaultValue" data-field-index="${i}" rows="2">${esc(f.defaultValue)}</textarea></label><button class="danger" data-remove-field="${i}">Remove field</button></div>`).join("")}<button id="add-field" class="primary">Add state field</button><p class="hint">With no schema, cases can use plain text or raw JSON.</p></details>`;
}
function caseStateEditor(state: string) {
  const fields = workspace.suite.stateSchema ?? [];
  if (!fields.length)
    return `<label>State <small>Plain text or JSON</small><textarea class="code" data-case="state" rows="7">${esc(state)}</textarea></label>`;
  const object = stateObject(state);
  const valid =
    object &&
    fields.every(
      (f) => object[f.key] === undefined || typeof object[f.key] === "string",
    );
  const form = stateView === "form" && valid;
  return `<div class="section-title"><h2>State</h2><div class="view-switch" aria-label="State editor view"><button data-state-view="form" aria-pressed="${stateView === "form"}">Form</button><button data-state-view="json" aria-pressed="${stateView === "json"}">JSON</button></div></div>${form ? fields.map((f, i) => `<label>${sdkLabel(`${esc(f.label)} ${f.required ? "<small>Required</small>" : "<small>Optional</small>"}`, `state[${JSON.stringify(f.key)}]`)}${f.type === "long-text" ? `<textarea data-state-field="${i}" data-state-key="${esc(f.key)}" rows="4">${esc(object![f.key] ?? "")}</textarea>` : `<input data-state-field="${i}" data-state-key="${esc(f.key)}" value="${esc(object![f.key] ?? "")}">`}</label>`).join("") : `${stateView === "form" ? '<p class="hint">This state cannot be displayed as a text-field form. Its original content is preserved below. Edit it into a JSON object with text values to use the form.</p>' : ""}<label>${sdkLabel("State JSON", "state")}<textarea class="code" data-case="state" rows="8">${esc(state)}</textarea></label>`}<p id="state-errors" class="schema-errors" role="status">${esc(stateErrors({ ...workspace.suite, cases: [workspace.suite.cases[workspace.selected]] }).join(" "))}</p>${form ? `<details><summary>JSON preview · exact state sent to Jev</summary><pre id="state-preview">${esc(state)}</pre></details>` : ""}`;
}
function bindCaseState() {
  const caseId = workspace.suite.cases[workspace.selected]?.id;
  root.querySelectorAll<HTMLElement>("[data-state-view]").forEach(
    (el) =>
      (el.onclick = () => {
        stateView = el.dataset.stateView as "form" | "json";
        render();
      }),
  );
  root
    .querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
      "[data-state-field]",
    )
    .forEach((el) =>
      el.addEventListener("input", () => {
        try {
          validateSchema(workspace.suite.stateSchema);
        } catch (e) {
          notify((e as Error).message, true);
          return;
        }
        const c = workspace.suite.cases.find((c) => c.id === caseId);
        if (!c) return;
        const state = stateObject(c.state);
        const field = workspace.suite.stateSchema?.find(
          (f) => f.key === el.dataset.stateKey,
        );
        if (!state || !field) {
          notify(
            "The state schema changed. Refresh the form before editing this field.",
            true,
          );
          return;
        }
        state[field.key] = el.value;
        c.state = JSON.stringify(state, null, 2);
        markDirty();
        document.querySelector("#state-preview")!.textContent = c.state;
        document.querySelector("#state-errors")!.textContent = stateErrors({
          ...workspace.suite,
          cases: [c],
        }).join(" ");
      }),
    );
  document
    .querySelector<HTMLTextAreaElement>('#state-panel [data-case="state"]')
    ?.addEventListener("input", (e) => {
      const c = workspace.suite.cases.find((c) => c.id === caseId);
      if (!c) return;
      c.state = (e.target as HTMLTextAreaElement).value;
      markDirty();
      const errors = document.querySelector("#state-errors");
      if (errors)
        errors.textContent = stateErrors({
          ...workspace.suite,
          cases: [c],
        }).join(" ");
    });
}
function refreshCaseState() {
  if (!workspace.suite.cases[workspace.selected]) return;
  document.querySelector("#state-panel")!.innerHTML = caseStateEditor(
    workspace.suite.cases[workspace.selected].state,
  );
  bindCaseState();
}
let diagnosisAnimations: ReturnType<typeof animate>[] = [];
let diagnosisRenderPending = false;
let historyRenderHold: symbol | null = null;
let historyRenderDeferred = false;
function renderBackgroundUpdate() {
  if (diagnosisAnimations.length) {
    diagnosisRenderPending = true;
    return;
  }
  render();
}
runHistory.subscribe((snapshot) => {
  queueMicrotask(() => {
    if (
      tab !== "results" ||
      snapshot !== historySnapshot() ||
      snapshot.evaluationId !== workspace.id
    )
      return;
    if (historyRenderHold) {
      historyRenderDeferred = true;
      return;
    }
    renderBackgroundUpdate();
  });
});
function beginHistoryRenderHold() {
  const token = Symbol("history selection");
  historyRenderHold = token;
  historyRenderDeferred = false;
  return token;
}
function releaseHistoryRenderHold(token: symbol, rendered: boolean) {
  if (historyRenderHold !== token) return;
  historyRenderHold = null;
  const deferred = historyRenderDeferred;
  historyRenderDeferred = false;
  if (deferred && !rendered) renderBackgroundUpdate();
}
function renderDiagnosisChange(shouldAnimate: boolean) {
  const previousContentTop = document
    .querySelector<HTMLElement>(".history-after-diagnosis")
    ?.getBoundingClientRect().top;
  diagnosisAnimations.forEach((animation) => animation.stop());
  diagnosisAnimations = [];
  diagnosisRenderPending = false;
  render();
  if (!shouldAnimate || matchMedia("(prefers-reduced-motion: reduce)").matches)
    return;
  const diagnosis = document.querySelector<HTMLElement>("#case-diagnosis");
  const followingContent = document.querySelector<HTMLElement>(
    ".history-after-diagnosis",
  );
  if (!diagnosis || !followingContent || previousContentTop === undefined)
    return;
  const contentOffset =
    previousContentTop - followingContent.getBoundingClientRect().top;
  const animations = [
    animate(
      diagnosis,
      {
        opacity: [0.42, 1],
        clipPath: ["inset(0 0 18% 0)", "inset(0 0 0 0)"],
        transform: ["translateY(-10px)", "translateY(0)"],
      },
      { duration: 0.32, ease: [0.16, 1, 0.3, 1] },
    ),
  ];
  // Moving the following stack through a tall diagnosis causes visible overlap
  // on narrow screens. Keep the diagnosis motion, but let mobile layout settle.
  if (!matchMedia("(max-width: 760px)").matches)
    animations.push(
      animate(
        followingContent,
        {
          opacity: [0, 1],
          transform: [`translateY(${contentOffset}px)`, "translateY(0px)"],
        },
        { duration: 0.32, ease: [0.16, 1, 0.3, 1] },
      ),
    );
  diagnosisAnimations = animations;
  void Promise.allSettled(
    animations.map((animation) => animation.finished),
  ).then(() => {
    if (diagnosisAnimations !== animations) return;
    diagnosisAnimations = [];
    if (diagnosisRenderPending) {
      diagnosisRenderPending = false;
      render();
    }
  });
}
async function selectHistoryRun(
  runId: string,
  cell: { runId: string; caseId: string } | null = null,
  animateDiagnosis = false,
  restoreFocus: string | null = null,
) {
  const renderToken = beginHistoryRenderHold();
  const id = historySnapshot().evaluationId;
  const previousDataset = historySnapshot().runs.find(
    (item) => item.id === historySnapshot().run?.id,
  )?.datasetKey;
  clearTrace();
  historyFocusRestore = restoreFocus;
  historyFocusCommitted = false;
  historyFocusOwner = renderToken;
  try {
    const transition = await runHistory.send(
      cell
        ? { type: "select-case", runId, caseId: cell.caseId }
        : { type: "select-run", runId },
    );
    if (transition.status !== "committed") {
      if (historyFocusOwner === renderToken) {
        historyFocusRestore = null;
        historyFocusCommitted = false;
        historyFocusOwner = null;
      }
      releaseHistoryRenderHold(renderToken, false);
      if (transition.status === "failed")
        notify(
          historyFailure("run")?.detail ?? "Could not load the selected run.",
          true,
        );
      return;
    }
    const nextDataset = transition.snapshot.runs.find(
      (item) => item.id === transition.snapshot.run?.id,
    )?.datasetKey;
    if (previousDataset !== nextDataset) noulGridScrollLeft = 0;
    tab = "results";
    history.pushState(
      {},
      "",
      `/evaluations/${workspace.id}/results?run=${encodeURIComponent(runId)}`,
    );
    renderDiagnosisChange(animateDiagnosis);
    releaseHistoryRenderHold(renderToken, true);
    if (restoreFocus)
      document.querySelector<HTMLElement>(restoreFocus)?.focus({
        preventScroll: true,
      });
    if (historyFocusOwner === renderToken) historyFocusCommitted = true;
    if (
      historyFocusOwner === renderToken &&
      transition.snapshot.historyStatus !== "loading" &&
      transition.snapshot.baseline.status !== "loading" &&
      transition.snapshot.baseline.status !== "pending-history" &&
      transition.snapshot.noulQuality.status !== "loading" &&
      !transition.snapshot.pendingRunId
    ) {
      historyFocusRestore = null;
      historyFocusCommitted = false;
      historyFocusOwner = null;
    }
  } catch (error) {
    if (historyFocusOwner === renderToken) {
      historyFocusRestore = null;
      historyFocusCommitted = false;
      historyFocusOwner = null;
    }
    releaseHistoryRenderHold(renderToken, false);
    if (historySnapshot().evaluationId === id)
      notify((error as Error).message, true);
  }
}
async function selectNoulCase(
  runId: string,
  caseId: string,
  animateDiagnosis = true,
) {
  const run = historySnapshot().run;
  const question = historyQuestion(run);
  if (!run || question?.type !== "noul") return;
  const cell = {
    runId,
    caseId,
  };
  noulGridScrollLeft =
    document.querySelector<HTMLElement>(".noul-grid-scroll")?.scrollLeft ??
    noulGridScrollLeft;
  if (run.id === runId) {
    const renderToken = beginHistoryRenderHold();
    await runHistory.send({ type: "select-case", runId, caseId });
    renderDiagnosisChange(animateDiagnosis);
    releaseHistoryRenderHold(renderToken, true);
    return;
  }
  await selectHistoryRun(runId, cell, animateDiagnosis);
}
function mountHistorySurface(presentation: RunHistoryPresentation) {
  if (tab !== "results" || !workspace.id) return;
  const overview = document.querySelector<HTMLElement>(
    "#question-overview-chart",
  );
  const quality = document.querySelector<HTMLElement>("#quality-history-chart");
  const status = document.querySelector<HTMLElement>("#status-history-chart");
  const resources = document.querySelector<HTMLElement>(
    "#resource-history-chart",
  );
  const history = historySnapshot();
  if (status && resources && presentation.runs.length)
    disposeHistoryCharts = mountRunHistoryCharts({
      overview: overview ?? undefined,
      quality: quality ?? undefined,
      status,
      resources,
      presentation,
      selectedId: history.run?.id,
      evaluationId: workspace.id,
      resourceMetric,
      onSelect: (runId, source, ariaLabel) =>
        void selectHistoryRun(
          runId,
          null,
          false,
          `#${
            {
              overview: "question-overview-chart",
              quality: "quality-history-chart",
              status: "status-history-chart",
              resources: "resource-history-chart",
            }[source]
          } a[aria-label="${CSS.escape(ariaLabel)}"]`,
        ),
    });
  document
    .querySelector<HTMLButtonElement>("#retry-history")
    ?.addEventListener("click", () => {
      void runHistory.send({ type: "retry", target: "history" });
    });
  document
    .querySelector<HTMLButtonElement>("#retry-noul-quality")
    ?.addEventListener("click", () => {
      void runHistory.send({ type: "retry", target: "noul-quality" });
    });
  document
    .querySelector<HTMLButtonElement>("#retry-run")
    ?.addEventListener("click", () => {
      void runHistory.send({ type: "retry", target: "run" });
    });
  document
    .querySelector<HTMLButtonElement>("#retry-baseline")
    ?.addEventListener("click", () => {
      void runHistory.send({ type: "retry", target: "baseline" });
    });
  document
    .querySelector<HTMLSelectElement>("#resource-metric")
    ?.addEventListener("change", (event) => {
      resourceMetric = (event.currentTarget as HTMLSelectElement)
        .value as ResourceMetric;
      render();
    });
  document
    .querySelector<HTMLSelectElement>("#history-question")
    ?.addEventListener("change", (event) => {
      const questionId = (event.currentTarget as HTMLSelectElement).value;
      clearTrace();
      noulGridScrollLeft = 0;
      void runHistory.send({
        type: "select-question",
        questionId,
      });
    });
  document
    .querySelector<HTMLSelectElement>("#history-run-picker")
    ?.addEventListener("change", (event) => {
      void selectHistoryRun(
        (event.currentTarget as HTMLSelectElement).value,
        null,
        false,
        "#history-run-picker",
      );
    });
  document.querySelectorAll<HTMLElement>("[data-history-run]").forEach(
    (button) =>
      (button.onclick = () => {
        const runId = button.dataset.historyRun!;
        const scope = button.closest(".noul-quality-grid")
          ? ".noul-quality-grid"
          : ".history-data";
        void selectHistoryRun(
          runId,
          null,
          false,
          `${scope} [data-history-run="${CSS.escape(runId)}"]`,
        );
      }),
  );
  document
    .querySelectorAll<HTMLButtonElement>(
      "[data-quality-run][data-quality-case]",
    )
    .forEach(
      (button) =>
        (button.onclick = (event) =>
          void selectNoulCase(
            button.dataset.qualityRun!,
            button.dataset.qualityCase!,
            event.detail > 0,
          )),
    );
  document
    .querySelectorAll<HTMLButtonElement>(
      "[data-quality-nav-run][data-quality-nav-case]",
    )
    .forEach(
      (button) =>
        (button.onclick = (event) =>
          void selectNoulCase(
            button.dataset.qualityNavRun!,
            button.dataset.qualityNavCase!,
            event.detail > 0,
          )),
    );
  const qualityScroll =
    document.querySelector<HTMLElement>(".noul-grid-scroll");
  if (qualityScroll) qualityScroll.scrollLeft = noulGridScrollLeft;
  if (history.selectedCase) {
    const target = document.querySelector<HTMLButtonElement>(
      `[data-quality-run="${CSS.escape(history.selectedCase.runId)}"][data-quality-case="${CSS.escape(history.selectedCase.caseId)}"]`,
    );
    if (target && document.activeElement === document.body)
      target.focus({ preventScroll: true });
  }
  if (historyFocusRestore) {
    document.querySelector<HTMLElement>(historyFocusRestore)?.focus({
      preventScroll: true,
    });
    if (
      historyFocusCommitted &&
      history.historyStatus !== "loading" &&
      history.baseline.status !== "loading" &&
      history.baseline.status !== "pending-history" &&
      history.noulQuality.status !== "loading" &&
      !history.pendingRunId
    ) {
      historyFocusRestore = null;
      historyFocusCommitted = false;
      historyFocusOwner = null;
    }
  }
}
function render() {
  if (disclosures.blocked()) return;
  const currentQualityScroll =
    document.querySelector<HTMLElement>(".noul-grid-scroll");
  if (currentQualityScroll)
    noulGridScrollLeft = currentQualityScroll.scrollLeft;
  disposeHistoryCharts?.();
  disposeHistoryCharts = null;
  if (!workspace.id) {
    renderHome();
    return;
  }
  const q =
    workspace.suite.questions!.find((q) => q.id === draftQuestion) ??
    workspace.suite.questions![0];
  if (q && (tab === "definition" || tab === "cases")) draftQuestion = q.id;
  const c = workspace.suite.cases[workspace.selected];
  const expectation = q && c?.expectations?.[q.id];
  const originalRun = historySnapshot().run;
  const run = originalRun ?? null;
  const resultQuestionId = historySnapshot().selectedQuestionId;
  const resultQuestion = run?.suite.questions.find(
    (q) => q.id === resultQuestionId,
  );
  const resultRows = run ? questionResults(run, resultQuestionId) : [];
  const m = run ? metrics(run, resultQuestionId) : null;
  const hasPrimitiveResults =
    resultQuestion?.type === "choice" || resultQuestion?.type === "score";
  const requestedResultCase =
    hasPrimitiveResults &&
    requestedTraceCase &&
    resultRows.some((row) => row.case.id === requestedTraceCase)
      ? requestedTraceCase
      : null;
  const currentPrimitiveSelection = primitiveResultSelection;
  let selectedPrimitiveCase: string | null = null;
  if (hasPrimitiveResults) {
    selectedPrimitiveCase =
      currentPrimitiveSelection &&
      currentPrimitiveSelection.runId === run?.id &&
      currentPrimitiveSelection.questionId === resultQuestionId &&
      resultRows.some((row) => row.case.id === currentPrimitiveSelection.caseId)
        ? currentPrimitiveSelection.caseId
        : (requestedResultCase ??
          defaultPrimitiveCaseId(resultRows, resultQuestion.type));
  }
  if (run && hasPrimitiveResults && selectedPrimitiveCase)
    primitiveResultSelection = {
      runId: run.id,
      questionId: resultQuestionId,
      caseId: selectedPrimitiveCase,
    };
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
  const historyPresentation = prepareRunHistory(historySnapshot().runs, {
    selectedQuestionId: resultQuestionId,
    showBest: historySnapshot().historyStatus === "ready",
  });
  const historyMarkup = runHistoryMarkup(run, historyPresentation);
  const selectedRunMarkup = `<div id="selected-run-results" class="results-panel primary-results"><div class="section-title"><div><h2>Case results</h2>${run ? `<p>${new Date(run.createdAt).toLocaleString()} · ${esc(run.suite.model)} · ${runOutcomeMarkup(runOutcome(originalRun!))}</p>` : ""}</div>${run ? `<a class="button" href="/api/runs/${run.id}/export" download>Export JSON</a>` : ""}</div>
 ${run ? `<label class="result-question-picker">Primitive<select id="result-question">${run.suite.questions.map((item) => `<option value="${esc(item.id)}" ${item.id === resultQuestionId ? "selected" : ""}>${esc(item.name)} · ${esc(item.type)}</option>`).join("")}</select></label>` : ""}${!run ? `<div class="empty"><h3>Your first run starts here.</h3><p>${workspace.suite.cases.length ? "Review your cases and expected answers, then run the evaluation." : "Start with a primitive in Definition, then add examples in Cases."}</p><p>Noul judges yes/no; Choice selects an option; Score rates against ordered levels. Correctness comes from your answer key.</p></div>` : `${runOutcome(originalRun!) === "partial" ? '<p class="run-outcome-note">Some answers failed. Valid answers are available below; this run cannot qualify as best.</p>' : runOutcome(originalRun!) === "failed" ? '<p class="run-outcome-note">No valid answers are available. Open a case trace to inspect the error.</p>' : ""}${hasPrimitiveResults ? primitiveMarkup : `<dl class="summary"><div><dt>Correct</dt><dd>${m!.correct} / ${m!.total}</dd></div><div><dt>Accuracy</dt><dd>${m!.accuracy === null ? "Incomplete" : `${(m!.accuracy * 100).toFixed(0)}%`}</dd></div><div><dt>Brier error ↓</dt><dd>${m!.brier?.toFixed(3) ?? "—"}</dd></div></dl>${metricDetails(resultQuestion, m!)}<div class="table-wrap"><table><thead><tr>${resultHeaders(resultQuestion)}</tr></thead><tbody>${resultRows.map((row, i) => resultRow(row, i, resultQuestion)).join("")}</tbody></table></div>`}<div id="trace">${traceMarkup(run.id, resultQuestionId)}</div><details class="run-technical-details"><summary>Run details and resources</summary><p class="run-meta"><strong>Resources:</strong> ${m!.inputTokens} input / ${m!.outputTokens} output tokens · ${(m!.latencyMs / 1000).toFixed(2)}s summed request time · ${money(m!.cost)} estimated</p><h3>Saved primitive and cases</h3><pre>${esc(JSON.stringify(run.suite, null, 2))}</pre></details>`}
 </div>`;
  const resultsMarkup = hasPrimitiveResults
    ? `${selectedRunMarkup}<details class="comparison-history" ${comparisonHistoryOpen ? "open" : ""}><summary><strong>Compare saved runs</strong><span>Trends, changes, cost, tokens, and latency</span></summary>${historyMarkup}</details>`
    : `${historyMarkup}${selectedRunMarkup}`;
  root.innerHTML = `${shellStart()}
 <main><div class="intro"><div><div class="jeval-title"><h1>${esc(workspace.suite.name)}</h1><button id="about-jeval" type="button" aria-haspopup="dialog" ${workspace.suite.description?.trim() ? "" : "hidden"}>About this jeval</button></div><p>${workspace.suite.questions!.length} primitive${workspace.suite.questions!.length === 1 ? "" : "s"} · ${workspace.suite.cases.length} cases<span id="save-state">${workspace.dirty ? " · Unsaved changes" : ""}</span></p></div><div class="actions"><button id="save" class="primary">Save changes</button><button id="run" class="primary" aria-busy="${isRunning(workspace.id!)}" ${workspace.archivedAt || isRunning(workspace.id!) ? "disabled" : ""}>${isRunning(workspace.id!) ? '<span class="run-spinner" aria-hidden="true"></span><span class="sr-only">Running evaluation</span>' : "Run evaluation"}</button></div></div>
 <div id="about-popover" popover="auto" role="dialog" aria-labelledby="about-title"><div class="section-title"><h2 id="about-title">About this jeval</h2><button id="close-about" type="button" aria-label="Close description" autofocus>Close</button></div><p id="jeval-description" class="jeval-description">${esc(workspace.suite.description)}</p></div><dialog id="about-dialog" aria-labelledby="about-mobile-title"><div class="section-title"><h2 id="about-mobile-title">About this jeval</h2><button id="close-about-mobile" type="button" aria-label="Close description" autofocus>Close</button></div><p id="mobile-description" class="jeval-description">${esc(workspace.suite.description)}</p></dialog><p id="notice" class="notice" role="status">${workspace.archivedAt ? "Archived · Restore to run again." : ""}</p>
 <nav class="evaluation-tabs" aria-label="Evaluation pages">${["results", "cases", "definition"].map((t) => `<a href="/evaluations/${workspace.id}/${t}" data-tab="${t}" ${tab === t ? 'aria-current="page"' : ""}>${t[0].toUpperCase() + t.slice(1)}</a>`).join("")}</nav><div class="workspace" data-page="${tab}"><section class="editor"><div class="definition-panel"><h2>Definition</h2><label>Evaluation name<input data-suite="name" value="${esc(workspace.suite.name)}"></label><label>Description <span class="hint">Optional</span><textarea data-suite="description" rows="5" maxlength="20000" placeholder="Describe what this jeval tests, its scope, and what a good result means.">${esc(workspace.suite.description)}</textarea></label><label>${sdkLabel("Model", "model")}<input data-suite="model" value="${esc(workspace.suite.model)}"></label><div class="section-title"><h2>Primitives</h2><button id="add-question" class="primary" type="button" aria-haspopup="dialog" aria-controls="authoring-dialog">Add primitive</button></div><nav class="case-list" aria-label="Evaluation primitives">${workspace.suite.questions!.map((item) => `<button data-question-id="${esc(item.id)}" class="case ${item.id === q?.id ? "selected" : ""}" ${item.id === q?.id ? 'aria-current="true"' : ""}><span>${esc(item.name)}</span><small>${esc(item.type)}</small></button>`).join("")}</nav>${questionEditor(q, workspace.suite.stateSchema ?? [])}

 ${schemaEditor()}<div class="archive-action"><h2>${workspace.archivedAt ? "Archived evaluation" : "Archive evaluation"}</h2><p class="hint">${workspace.archivedAt ? "Restore to show this evaluation in the active list and run its primitives again." : "Hide this evaluation from the active list. Its cases and run history are preserved. Save changes before archiving."}</p><button id="archive-evaluation" type="button" ${workspace.dirty ? "disabled" : ""}>${workspace.archivedAt ? "Restore evaluation" : "Archive evaluation"}</button></div></div><div class="cases-panel">
 ${q ? `<label>Expected answer for<select id="case-question">${workspace.suite.questions!.map((item) => `<option value="${esc(item.id)}" ${item.id === q.id ? "selected" : ""}>${esc(item.name)} · ${esc(item.type)}</option>`).join("")}</select></label>` : '<p class="hint">Add primitives in Definition to label your cases.</p>'}<div class="section-title"><h2>Cases <span>${workspace.suite.cases.length}</span></h2><button id="add" class="primary" aria-haspopup="dialog" aria-controls="authoring-dialog">Add case</button></div><nav class="case-list" aria-label="Evaluation cases">${workspace.suite.cases.map((item, i) => `<button class="case ${i === workspace.selected ? "selected" : ""}" data-index="${i}"><span>${esc(item.name)}</span><small>${q && item.expectations?.[q.id] ? esc(expectationLabel(q, item.expectations[q.id])) : "Needs expected answer"}</small></button>`).join("")}</nav>
 ${c ? `<div class="case-editor"><label>Case name<input data-case="name" value="${esc(c.name)}"></label><div id="state-panel">${caseStateEditor(c.state)}</div>${q ? `<label>Expected answer${q.type === "score" ? `<input data-case="expected" type="number" min="0" max="${q.criteria.length - 1}" step="any" value="${esc(expectation?.value)}"><span class="hint">${q.criteria.map((level, i) => `${i}: ${esc(level)}`).join(" · ")}</span>` : `<select data-case="expected">${expectationOptions(q, expectation)}</select>`}</label>${q.type === "score" ? `<label>Tolerance <span class="hint">Optional · default 0.5 levels</span><input data-case="tolerance" type="number" min="0" max="${q.criteria.length - 1}" step="0.1" value="${esc(expectation?.tolerance)}" ${!expectation ? "disabled" : ""}></label>` : ""}<label>Why this answer?<textarea data-case="rationale" rows="2" ${!expectation ? "disabled" : ""}>${esc(expectation?.rationale)}</textarea></label>` : ""}<button id="remove" class="danger">Remove case</button></div>` : `<p class="hint">No cases yet. Add a case to enter state and an expected answer.</p>`}</div></section>
 <section class="results">${resultsMarkup}</section></div><footer>Local by default · Model probabilities are not proof of correctness · Example answer keys use an authored definition</footer></main></div>`;
  bindNavigation();
  const comparisonHistory = document.querySelector<HTMLDetailsElement>(
    ".comparison-history",
  );
  comparisonHistory?.addEventListener("toggle", () => {
    comparisonHistoryOpen = comparisonHistory.open;
    if (comparisonHistory.open) mountHistorySurface(historyPresentation);
    else {
      disposeHistoryCharts?.();
      disposeHistoryCharts = null;
    }
  });
  if (!comparisonHistory || comparisonHistory.open)
    mountHistorySurface(historyPresentation);
  const aboutButton =
    document.querySelector<HTMLButtonElement>("#about-jeval")!;
  const aboutPopover = document.querySelector<HTMLElement>("#about-popover")!;
  const aboutDialog =
    document.querySelector<HTMLDialogElement>("#about-dialog")!;
  aboutButton.onclick = () => {
    if (matchMedia("(max-width: 700px)").matches)
      disclosures.open(aboutDialog, aboutButton);
    else {
      const rect = aboutButton.getBoundingClientRect();
      aboutPopover.style.left = `${Math.max(16, Math.min(rect.left, innerWidth - 496))}px`;
      aboutPopover.style.top = `${Math.max(16, Math.min(rect.bottom + 8, innerHeight - 200))}px`;
      aboutPopover.style.maxHeight = `${Math.max(160, innerHeight - parseFloat(aboutPopover.style.top) - 16)}px`;
      disclosures.open(aboutPopover, aboutButton);
    }
  };
  document.querySelector<HTMLButtonElement>("#close-about")!.onclick = () =>
    aboutPopover.hidePopover();
  document.querySelector<HTMLButtonElement>("#close-about-mobile")!.onclick =
    () => aboutDialog.close();
  document.querySelector<HTMLButtonElement>("#archive-evaluation")!.onclick =
    async () => {
      const id = workspace.id!;
      const archiving = !workspace.archivedAt;
      const button = document.querySelector<HTMLButtonElement>(
        "#archive-evaluation",
      )!;
      button.disabled = true;
      try {
        await changeArchive(id, archiving, workspace.revision);
        if (workspace.id !== id) {
          await refresh();
          return;
        }
        if (archiving) {
          archiveFilter = "active";
          await navigate(null);
          notify("Evaluation archived. Find it under Show → Archived.");
        } else {
          await refresh();
          notify("Evaluation restored.");
        }
      } catch (e) {
        notify((e as Error).message, true);
        button.disabled = false;
      }
    };
  const openAuthoring = (kind: "question" | "case") => {
    const evaluationId = workspace.id;
    const baseline = JSON.stringify(workspace.suite);
    const dialog = authoringDialog(workspace.suite, kind, (value) => {
      if (
        workspace.id !== evaluationId ||
        JSON.stringify(workspace.suite) !== baseline
      )
        throw Error(
          "The evaluation changed. Cancel and reopen this form before adding it.",
        );
      if ("instructions" in value) {
        upsertQuestion(workspace.suite, value);
        draftQuestion = value.id;
      } else {
        workspace.suite.cases.push(value);
        workspace.selected = workspace.suite.cases.length - 1;
      }
      markDirty();
      disclosures.defer();
    });
    root.append(dialog);
    disclosures.open(
      dialog,
      document.getElementById(kind === "question" ? "add-question" : "add")!,
    );
  };
  document.querySelector<HTMLButtonElement>("#add-question")!.onclick = () =>
    openAuthoring("question");
  const scoreQuestion = () => {
    const current = workspace.suite.questions.find((item) => item.id === q?.id);
    return current?.type === "score" ? current : undefined;
  };
  const changeLevels = (change: (levels: string[]) => void) => {
    const current = scoreQuestion();
    if (!current) return;
    editQuestion(
      workspace.suite,
      current.id,
      (q) => {
        if (q.type === "score") change(q.criteria);
      },
      true,
    );
    markDirty();
    render();
    document.querySelector<HTMLButtonElement>("#add-score-level")?.focus();
  };
  root
    .querySelector<HTMLButtonElement>("#add-score-level")
    ?.addEventListener("click", () =>
      changeLevels((levels) => {
        if (levels.length < 10) levels.push("");
      }),
    );
  root.querySelectorAll<HTMLTextAreaElement>("[data-score-level]").forEach(
    (el) =>
      (el.oninput = () => {
        const current = scoreQuestion();
        if (current) {
          current.criteria[Number(el.dataset.scoreLevel)] = el.value;
          markDirty();
        }
      }),
  );
  for (const direction of ["up", "down", "remove"] as const)
    root
      .querySelectorAll<HTMLButtonElement>(`[data-score-${direction}]`)
      .forEach(
        (el) =>
          (el.onclick = () =>
            changeLevels((levels) => {
              const i = Number(el.getAttribute(`data-score-${direction}`));
              if (direction === "remove") levels.splice(i, 1);
              else {
                const j = i + (direction === "up" ? -1 : 1);
                [levels[i], levels[j]] = [levels[j], levels[i]];
              }
            })),
      );
  const choiceQuestion = () => {
    const current = workspace.suite.questions.find((item) => item.id === q?.id);
    return current?.type === "choice" ? current : undefined;
  };
  document
    .querySelector<HTMLButtonElement>("#add-choice-option")
    ?.addEventListener("click", () => {
      const current = choiceQuestion();
      if (!current) return;
      let n = 1;
      while (Object.hasOwn(current.criteria, `option_${n}`)) n++;
      editQuestion(workspace.suite, current.id, (q) => {
        if (q.type === "choice") q.criteria[`option_${n}`] = "";
      });
      markDirty();
      render();
      root
        .querySelector<HTMLInputElement>(`[data-choice-label="option_${n}"]`)
        ?.focus();
    });
  root.querySelectorAll<HTMLInputElement>("[data-choice-label]").forEach(
    (el) =>
      (el.onchange = () => {
        const current = choiceQuestion();
        if (!current) return;
        const old = el.dataset.choiceLabel!,
          label = el.value.trim();
        if (
          !label ||
          (label !== old && Object.hasOwn(current.criteria, label)) ||
          ["__proto__", "constructor", "prototype"].includes(label)
        ) {
          el.value = old;
          notify("Use a nonempty, distinct option label.", true);
          return;
        }
        editQuestion(workspace.suite, current.id, (q) => {
          if (q.type === "choice")
            q.criteria = Object.fromEntries(
              Object.entries(q.criteria).map(([key, value]) => [
                key === old ? label : key,
                value,
              ]),
            );
        });
        // Keep the controls mounted so blur/Tab/click reaches the intended next field.
        el.value = label;
        el.dataset.choiceLabel = label;
        const option = el.closest<HTMLElement>(".choice-option");
        const description = option?.querySelector<HTMLTextAreaElement>(
          "[data-choice-description]",
        );
        const remove = option?.querySelector<HTMLButtonElement>(
          "[data-remove-choice]",
        );
        if (description) {
          description.dataset.choiceDescription = label;
          const mapping = description
            .closest("label")
            ?.querySelector(".sdk-field");
          if (mapping)
            mapping.textContent = `criteria[${JSON.stringify(label)}]`;
        }
        if (remove) {
          remove.dataset.removeChoice = label;
          remove.setAttribute("aria-label", `Remove option ${label}`);
        }
        markDirty();
      }),
  );
  root
    .querySelectorAll<HTMLTextAreaElement>("[data-choice-description]")
    .forEach(
      (el) =>
        (el.oninput = () => {
          const current = choiceQuestion();
          if (!current) return;
          current.criteria[el.dataset.choiceDescription!] = el.value;
          markDirty();
        }),
    );
  root.querySelectorAll<HTMLButtonElement>("[data-remove-choice]").forEach(
    (el) =>
      (el.onclick = () => {
        const current = choiceQuestion();
        if (!current) return;
        const label = el.dataset.removeChoice!;
        editQuestion(workspace.suite, current.id, (q) => {
          if (q.type === "choice") delete q.criteria[label];
        });
        markDirty();
        render();
        document
          .querySelector<HTMLButtonElement>("#add-choice-option")
          ?.focus();
      }),
  );
  document
    .querySelector<HTMLButtonElement>("#remove-question")
    ?.addEventListener("click", () => {
      removeQuestion(workspace.suite, q!.id);
      draftQuestion = workspace.suite.questions[0]?.id ?? "";
      markDirty();
      render();
      document.querySelector<HTMLButtonElement>("#add-question")?.focus();
    });
  root.querySelectorAll<HTMLElement>("[data-question-id]").forEach(
    (el) =>
      (el.onclick = () => {
        draftQuestion = el.dataset.questionId!;
        render();
      }),
  );
  for (const selector of ["#case-question", "#result-question"]) {
    const select = document.querySelector<HTMLSelectElement>(selector);
    if (select)
      select.onchange = () => {
        const questionId = select.value;
        clearTrace();
        if (selector === "#result-question")
          void runHistory
            .send({
              type: "select-question",
              questionId,
            })
            .then(() =>
              document.querySelector<HTMLSelectElement>(selector)?.focus(),
            );
        else {
          render();
          document.querySelector<HTMLSelectElement>(selector)?.focus();
        }
      };
  }
  root
    .querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("[data-question]")
    .forEach((el) => {
      if (el instanceof HTMLTextAreaElement && el.matches(".question-input"))
        fitTextareaToContent(el);
      el.oninput = () => {
        if (
          el instanceof HTMLTextAreaElement &&
          el.matches(".question-input")
        ) {
          fitTextareaToContent(el);
          const references = root.querySelector<HTMLElement>(
            "[data-question-references]",
          );
          if (references && q)
            references.outerHTML = questionReferencesMarkup(
              el.value,
              q,
              workspace.suite.stateSchema ?? [],
            );
        }
        const question = workspace.suite.questions!.find(
          (item) => item.id === q?.id,
        );
        if (!question) {
          notify(
            "This primitive was removed. Open Definition to edit another primitive.",
            true,
          );
          return;
        }
        Object.assign(question, {
          [el.dataset.question!]:
            el.dataset.question === "threshold" ? Number(el.value) : el.value,
        });
        markDirty();
      };
    });
  root.querySelectorAll<HTMLAnchorElement>("[data-tab]").forEach(
    (el) =>
      (el.onclick = (e) => {
        e.preventDefault();
        void navigate(
          workspace.id,
          el.dataset.tab!,
          true,
          historySnapshot().run?.id ?? null,
        );
      }),
  );
  const schemaDetails =
    document.querySelector<HTMLDetailsElement>("#schema-editor")!;
  schemaDetails.addEventListener("toggle", () => {
    if (schemaDetails.isConnected) schemaOpen = schemaDetails.open;
  });
  root
    .querySelectorAll<
      HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
    >("[data-field]")
    .forEach((el) => {
      el.addEventListener("input", () => {
        const container = el.closest<HTMLElement>("[data-schema-key]");
        const field = workspace.suite.stateSchema?.find(
          (f) => f.key === container?.dataset.schemaKey,
        );
        if (!field) {
          notify("This schema field changed. Refresh before editing it.", true);
          return;
        }
        Object.assign(field, {
          [el.dataset.field!]:
            el.dataset.field === "required"
              ? (el as HTMLInputElement).checked
              : el.value,
        });
        if (container) container.dataset.schemaKey = field.key;
        markDirty();
        refreshCaseState();
      });
    });
  document.querySelector<HTMLButtonElement>("#add-field")!.onclick = () => {
    const fields = (workspace.suite.stateSchema ??= []);
    let key = "field";
    let n = 1;
    while (fields.some((f) => f.key === key)) key = `field_${n++}`;
    fields.push({
      key,
      label: "New field",
      type: "text",
      required: false,
      defaultValue: "",
    });
    schemaOpen = true;
    markDirty();
    render();
  };
  root.querySelectorAll<HTMLElement>("[data-remove-field]").forEach(
    (el) =>
      (el.onclick = () => {
        const key =
          el.closest<HTMLElement>("[data-schema-key]")?.dataset.schemaKey;
        const index =
          workspace.suite.stateSchema?.findIndex((f) => f.key === key) ?? -1;
        if (index < 0) return;
        workspace.suite.stateSchema!.splice(index, 1);
        schemaOpen = true;
        markDirty();
        render();
      }),
  );
  if (c) bindCaseState();
  root
    .querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("[data-suite]")
    .forEach((el) =>
      el.addEventListener("input", () => {
        const key = el.dataset.suite!;
        Object.assign(workspace.suite, {
          [key]: key === "threshold" ? Number(el.value) : el.value,
        });
        if (key === "description") {
          const description =
            document.querySelector<HTMLElement>("#jeval-description")!;
          description.textContent = el.value;
          document.querySelector("#mobile-description")!.textContent = el.value;
          document.querySelector<HTMLButtonElement>("#about-jeval")!.hidden =
            !el.value.trim();
        }
        markDirty();
      }),
    );
  root
    .querySelectorAll<
      HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
    >('[data-case]:not([data-case="state"])')
    .forEach((el) =>
      el.addEventListener("input", () => {
        const editedCase = workspace.suite.cases.find(
          (item) => item.id === c?.id,
        );
        if (!editedCase) return;
        const key = el.dataset.case!;
        const currentCase = editedCase;
        if (key === "expected" && q) {
          if (el.value === "") delete currentCase.expectations![q.id];
          else
            currentCase.expectations![q.id] = {
              value: expectedValue(q, el.value),
              rationale: currentCase.expectations![q.id]?.rationale ?? "",
              ...(currentCase.expectations[q.id]?.tolerance !== undefined
                ? { tolerance: currentCase.expectations[q.id].tolerance }
                : {}),
            };
          const tolerance = root.querySelector<HTMLInputElement>(
            '[data-case="tolerance"]',
          );
          if (tolerance) {
            tolerance.disabled = el.value === "";
            tolerance.value = String(
              currentCase.expectations[q.id]?.tolerance ?? "",
            );
          }
          const rationale = document.querySelector<HTMLTextAreaElement>(
            '[data-case="rationale"]',
          );
          if (rationale) {
            rationale.disabled = el.value === "";
            rationale.value = currentCase.expectations![q.id]?.rationale ?? "";
          }
        } else if (
          key === "tolerance" &&
          q?.type === "score" &&
          currentCase.expectations[q.id]
        ) {
          if (el.value === "") delete currentCase.expectations[q.id].tolerance;
          else currentCase.expectations[q.id].tolerance = Number(el.value);
        } else if (key === "rationale" && q && currentCase.expectations![q.id])
          currentCase.expectations![q.id].rationale = el.value;
        else Object.assign(currentCase, { [key]: el.value });
        const badge = root.querySelector<HTMLElement>(
          `[data-index="${workspace.selected}"] small`,
        );
        if (badge && q)
          badge.textContent = expectationLabel(
            q,
            currentCase.expectations[q.id],
          );
        markDirty();
      }),
    );
  root.querySelectorAll<HTMLElement>("[data-index]").forEach(
    (el) =>
      (el.onclick = () => {
        workspace.selected = Number(el.dataset.index);
        render();
      }),
  );
  root.querySelectorAll<HTMLButtonElement>("[data-result-case]").forEach(
    (button) =>
      (button.onclick = () => {
        if (!run) return;
        primitiveResultSelection = {
          runId: run.id,
          questionId: resultQuestionId,
          caseId: button.dataset.resultCase!,
        };
        clearTrace();
        const scrollY = window.scrollY;
        render();
        requestAnimationFrame(() => {
          window.scrollTo({ top: scrollY });
          root
            .querySelector<HTMLButtonElement>(
              `[data-result-case="${CSS.escape(button.dataset.resultCase!)}"]`,
            )
            ?.focus({ preventScroll: true });
        });
      }),
  );
  root.querySelectorAll<HTMLElement>("[data-trace]").forEach(
    (el) =>
      (el.onclick = async () => {
        const row = resultRows[Number(el.dataset.trace)];
        const runId = run!.id,
          questionId = resultQuestionId,
          id = workspace.id;
        const version = ++traceRequest;
        traceView = {
          runId,
          questionId,
          caseId: row.case.id,
          markup: '<p role="status">Loading request trace…</p>',
        };
        document.querySelector("#trace")!.innerHTML = traceView.markup;
        try {
          const r = await api(
            `/api/runs/${encodeURIComponent(runId)}/traces/${encodeURIComponent(row.case.id)}`,
          );
          if (
            version !== traceRequest ||
            workspace.id !== id ||
            historySnapshot().run?.id !== runId ||
            historySnapshot().selectedQuestionId !== questionId
          )
            return;
          traceView = {
            runId,
            questionId,
            caseId: row.case.id,
            markup: `<details class="request-trace" open><summary>${esc(row.case.name)} · request trace</summary><p class="trace-meta">${r.latencyMs.toFixed(0)}ms · ${money(r.cost)} estimated</p>${r.error ? `<p class="error trace-error"><strong>Request error:</strong> ${esc(r.error)}</p>` : ""}${rationaleForDisplay(row.expected?.rationale) ? `<div class="trace-rationale"><h4>Why this is the expected answer</h4><p>${esc(rationaleForDisplay(row.expected?.rationale))}</p></div>` : ""}<pre>${esc(JSON.stringify({ request: r.request, response: r.response, error: r.error, questionId, answer: row.answer }, null, 2))}</pre></details>`,
          };
          const trace = document.querySelector<HTMLElement>("#trace");
          if (trace) trace.innerHTML = traceView.markup;
        } catch (error) {
          if (version === traceRequest && workspace.id === id) {
            traceView = {
              runId,
              questionId,
              caseId: row.case.id,
              markup: `<p class="error">${esc((error as Error).message)}</p>`,
            };
            const trace = document.querySelector<HTMLElement>("#trace");
            if (trace) trace.innerHTML = traceView.markup;
          }
        }
      }),
  );
  if (tab === "results" && requestedTraceCase) {
    const traceIndex = resultRows.findIndex(
      (row) => row.case.id === requestedTraceCase,
    );
    const traceButton =
      traceIndex < 0
        ? null
        : root.querySelector<HTMLElement>(`[data-trace="${traceIndex}"]`);
    if (traceButton) {
      requestedTraceCase = null;
      traceButton.click();
    }
  }
  document.querySelector<HTMLButtonElement>("#add")!.onclick = () =>
    openAuthoring("case");
  document
    .querySelector<HTMLButtonElement>("#remove")
    ?.addEventListener("click", () => {
      workspace.suite.cases.splice(workspace.selected, 1);
      workspace.selected = Math.max(0, workspace.selected - 1);
      markDirty();
      render();
    });
  document.querySelector<HTMLButtonElement>("#save")!.onclick = async () => {
    try {
      const id = workspace.id!;
      const saving = workspace.save(id);
      updateSaveState();
      await saving;
      updateSaveState();
      const list = await api("/api/evaluations");
      evaluations = list.evaluations;
      if (workspace.id === id)
        notify(
          workspace.dirty
            ? "Snapshot saved. New edits remain unsaved."
            : "Changes saved.",
        );
    } catch (e) {
      notify((e as Error).message, true);
    } finally {
      updateSaveState();
    }
  };
  document.querySelector<HTMLButtonElement>("#run")!.onclick = async () => {
    const id = workspace.id!;
    if (isRunning(id)) return;
    pendingRuns.add(id);
    render();
    try {
      const saving = workspace.save(id);
      updateSaveState();
      await saving;
      updateSaveState();
      const result = await api("/api/runs", "POST", { evaluationId: id });
      if (workspace.id !== id) await refresh();
      else if (tab === "results") await navigate(id, tab, true, result.id);
      else await refresh();
    } catch (e) {
      notify((e as Error).message, true);
    } finally {
      pendingRuns.delete(id);
      updateSaveState();
    }
  };
  if (q) {
    // A clean focused control can outlive an externally replaced question.
    // Check before target handlers run; advance after local edits commit.
    let mountedQuestion = JSON.stringify(q);
    const currentQuestion = () =>
      workspace.suite.questions.find((item) => item.id === q.id);
    root
      .querySelectorAll<HTMLElement>(
        "[data-question],[data-score-level],[data-score-up],[data-score-down],[data-score-remove],[data-choice-label],[data-choice-description],[data-remove-choice],#add-score-level,#add-choice-option,#remove-question,[data-case=expected],[data-case=tolerance],[data-case=rationale]",
      )
      .forEach((el) => {
        for (const event of ["input", "change", "click"]) {
          el.addEventListener(
            event,
            (e) => {
              if (JSON.stringify(currentQuestion()) !== mountedQuestion) {
                e.preventDefault();
                e.stopImmediatePropagation();
                notify(
                  "This primitive changed. Refresh its controls before editing.",
                  true,
                );
                disclosures.defer();
                return;
              }
            },
            { capture: true },
          );
          el.addEventListener(event, () => {
            mountedQuestion = JSON.stringify(currentQuestion());
          });
        }
      });
  }
}
async function refresh() {
  let list: { evaluations: EvaluationSummary[]; configured: boolean };
  const [accepted] = await Promise.all([
    workspace.refresh(async () => {
      list = await api("/api/evaluations");
    }),
    tab === "results"
      ? runHistory.send({ type: "refresh" })
      : Promise.resolve(null),
  ]);
  if (!accepted) return false;
  evaluations = list!.evaluations;
  configured = list!.configured;
  updateRunControls();
  if (document.activeElement?.matches("input,textarea,select"))
    disclosures.defer();
  else render();
  return true;
}
function route() {
  const match = location.pathname.match(
    /^\/evaluations\/([^/]+)(?:\/(results|cases|definition|runs))?$/,
  );
  const legacyRuns = match?.[2] === "runs";
  if (legacyRuns)
    history.replaceState(
      {},
      "",
      `${location.pathname.replace(/\/runs$/, "/results")}${location.search}${location.hash}`,
    );
  return {
    id: match ? decodeURIComponent(match[1]) : null,
    tab: legacyRuns ? "results" : (match?.[2] ?? "results"),
    runId: new URLSearchParams(location.search).get("run"),
    traceCase: new URLSearchParams(location.search).get("trace"),
    questionId: new URLSearchParams(location.search).get("question"),
  };
}
const initial = route();
await navigate(
  initial.id,
  initial.tab,
  false,
  initial.runId,
  initial.traceCase,
  initial.questionId,
);
window.addEventListener("popstate", () => {
  const current = route();
  void navigate(
    current.id,
    current.tab,
    false,
    current.runId,
    current.traceCase,
    current.questionId,
  );
});
window.addEventListener("resize", refitQuestionInputs);
setInterval(async () => {
  if (
    !evaluations.some((e) => e.latestRun?.status === "running") &&
    historySnapshot().run?.status !== "running" &&
    !historySnapshot().runs.some((run) => run.status === "running") &&
    !disclosures.pending
  )
    return;
  try {
    await refresh();
  } catch {
    notify("Could not refresh results. Check the local server.", true);
  }
}, 1500);
await registerWebMCP({
  workspace,
  changed: async () => {
    await refresh();
  },
  open: async (id, nextTab) => {
    await navigate(id, nextTab);
  },
  authoringDialog: async (kind) => {
    if (kind === "close")
      document.querySelector<HTMLDialogElement>("#authoring-dialog")?.close();
    else {
      if (document.querySelector<HTMLDialogElement>("#authoring-dialog")?.open)
        throw Error("Close the current authoring form first.");
      if (!workspace.id) throw Error("Open an evaluation first.");
      await navigate(
        workspace.id,
        kind === "question" ? "definition" : "cases",
      );
      document
        .getElementById(kind === "question" ? "add-question" : "add")
        ?.click();
    }
  },
  creationDialog: async (action) => {
    if (action === "open") {
      creationTrigger = workspace.id ? "sidebar-create" : "new-evaluation";
      const dialog =
        document.querySelector<HTMLDialogElement>("#create-dialog")!;
      if (!dialog.open) {
        disclosures.open(dialog, document.getElementById(creationTrigger)!);
      }
    } else document.querySelector<HTMLDialogElement>("#create-dialog")?.close();
  },
  status: (message) => {
    document.documentElement.dataset.webmcpStatus = message;
  },
});
window.addEventListener("beforeunload", (e) => {
  if (
    workspace.hasUnsavedChanges() ||
    document.querySelector<HTMLDialogElement>("#authoring-dialog")?.open
  ) {
    e.preventDefault();
  }
});
