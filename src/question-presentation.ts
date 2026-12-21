import type { CaseTransition } from "./run-comparison.js";
import { noulDecision } from "./noul-decision.js";
import { primitiveMetrics } from "./primitive-metrics.js";
import type {
  Question,
  ExpectedAnswer,
  StateField,
  EvaluationSummary,
  RunSummary,
} from "./types.js";
import type { metrics, questionResults } from "./questions.js";
export const esc = (value: unknown) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ]!,
  );

/** Keep accessible field names friendly while showing the SDK request mapping. */
export function sdkLabel(label: string, path: string): string {
  return `<span class="field-heading"><span>${label}</span><code class="sdk-field" aria-hidden="true">${esc(path)}</code></span>`;
}

export function primitiveInstructionHelp(type: Question["type"]): string {
  return type === "noul"
    ? "Ask a yes/no question or state something Jev should judge."
    : type === "choice"
      ? "Tell Jev what it should classify or choose."
      : "Tell Jev what it should rate against the ordered levels.";
}

function instructionReferences(instructions: string): string[] {
  return [
    ...new Set(
      [...instructions.matchAll(/`([^`\n]+)`/g)].map((match) => match[1]),
    ),
  ];
}

export function questionReferencesMarkup(
  instructions: string,
  q: Question,
  stateFields: StateField[],
): string {
  const references = instructionReferences(instructions);
  if (!references.length)
    return '<span class="question-references" data-question-references hidden></span>';
  const fields = new Map(stateFields.map((field) => [field.key, field]));
  const optionLabels = new Set(
    q.type === "choice" ? Object.keys(q.criteria) : [],
  );
  return `<span class="question-references" data-question-references aria-live="polite"><span class="question-references-label">Referenced names</span><span class="question-reference-list" role="list">${references
    .map((reference) => {
      const field = fields.get(reference);
      const kind = field
        ? "state"
        : optionLabels.has(reference)
          ? "option"
          : "unknown";
      const detail =
        field?.label ??
        (kind === "option" ? "Choice option" : "Not found in state or options");
      return `<span class="question-reference ${kind}" data-reference-kind="${kind}" role="listitem"><code>${esc(reference)}</code><small>${esc(detail)}</small></span>`;
    })
    .join("")}</span></span>`;
}

export function expectationLabel(
  q: Question,
  expected: ExpectedAnswer | undefined,
): string {
  if (!expected) return "Needs expected answer";
  return `Expected ${q.type === "noul" ? (expected.value === true ? "yes" : "no") : expected.value}`;
}
export function resultHeaders(q: Question | undefined): string {
  return `<th>Case</th>${q?.type === "score" ? "<th>Score</th><th>Confidence</th><th>Absolute error</th>" : q?.type === "choice" ? "<th>Choice</th><th>Confidence</th>" : "<th>P(yes)</th>"}<th>Expected</th><th>Result</th>`;
}
export function resultRow(
  row: ReturnType<typeof questionResults>[number],
  i: number,
  q: Question | undefined,
): string {
  const { answer: a, expected } = row;
  const result =
    !a || a.error || a.correct === null
      ? "Error"
      : a.correct
        ? "Correct"
        : "Incorrect";
  const output =
    q?.type === "score"
      ? `<td>${a?.type === "score" ? (a.score?.toFixed(3) ?? "—") : "—"}${
          a?.type === "score" && a.probabilities
            ? `<details class="choice-distribution"><summary>Level probabilities</summary><dl>${Object.entries(
                a.probabilities,
              )
                .map(
                  ([level, p]) =>
                    `<div><dt>${esc(level)}: ${esc(q.criteria[Number(level)])}</dt><dd>${p.toFixed(3)}</dd></div>`,
                )
                .join("")}</dl></details>`
            : ""
        }</td><td>${a?.type === "score" ? (a.confidence?.toFixed(3) ?? "—") : "—"}</td><td>${a?.type === "score" && a.score !== null && typeof expected?.value === "number" ? Math.abs(a.score - expected.value).toFixed(3) : "—"}</td>`
      : q?.type === "choice"
        ? `<td>${esc(a?.type === "choice" ? (a.choice ?? "—") : "—")}${
            a?.type === "choice" && a.probabilities
              ? `<details class="choice-distribution"><summary>Probabilities</summary><dl>${Object.entries(
                  a.probabilities,
                )
                  .map(
                    ([label, p]) =>
                      `<div><dt>${esc(label)}</dt><dd>${p.toFixed(3)}</dd></div>`,
                  )
                  .join("")}</dl></details>`
              : ""
          }</td><td>${a?.type === "choice" ? (a.confidence?.toFixed(3) ?? "—") : "—"}</td>`
        : `<td>${a?.type === "noul" && q?.type === "noul" ? noulDecision(a.probability, q.threshold).decimal : "—"}</td>`;
  return `<tr><td><button class="trace-link" data-trace="${i}">${esc(row.case.name)}</button></td>${output}<td>${typeof expected?.value === "boolean" ? (expected.value ? "Yes" : "No") : esc(expected?.value ?? "—")}${q?.type === "score" && expected ? ` ± ${esc(expected.tolerance ?? 0.5)}` : ""}</td><td><span class="verdict ${result === "Correct" ? "good" : "bad"}">${q?.type === "score" && result !== "Error" ? (result === "Correct" ? "Within tolerance" : "Outside tolerance") : result}</span></td></tr>`;
}
export function metricDetails(
  q: Question | undefined,
  m: ReturnType<typeof metrics>,
): string {
  if (q?.type === "noul")
    return `<p class="run-meta">False positives: ${m.falsePositive} · False negatives: ${m.falseNegative} · Yes threshold: ${q.threshold}</p>`;
  if (q?.type === "score")
    return `<p class="run-meta">Scale: 0–${q.criteria.length - 1}. Pass rate uses each case’s tolerance (default 0.5 levels). Lower mean absolute error is better. Confidence is separate from correctness.</p>`;
  if (q?.type !== "choice") return "";
  return `<p class="run-meta">Confidence describes the distribution; it does not establish correctness. Multiclass Brier sums squared errors across all options (0–2).</p>${m.confusion.length ? `<details><summary>Confusion counts</summary><div class="table-wrap"><table><thead><tr><th>Expected option</th><th>Selected option</th><th>Cases</th></tr></thead><tbody>${m.confusion.map((r) => `<tr><td>${esc(r.expected)}</td><td>${esc(r.predicted)}</td><td>${r.count}</td></tr>`).join("")}</tbody></table></div></details>` : ""}`;
}

export function runOutcomeMarkup(outcome: RunSummary["outcome"]) {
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

/** Home filters describe today's definition. The result belongs to the saved Run. */
export function latestResultMarkup(run: EvaluationSummary["latestRun"]) {
  if (!run) return "Not run yet";
  const primitives = Object.values(run.questionMetrics ?? {});
  const [only] = primitives;
  if (run.status === "complete" && primitives.length === 1) {
    const { primary, primaryLabel } = primitiveMetrics(only.type, only);
    if (primary !== null)
      return `${(primary * 100).toFixed(0)}% ${primaryLabel}`;
  }
  return (
    runOutcomeMarkup(run.outcome ?? run.status) +
    (primitives.length > 1 ? " · View primitives" : "")
  );
}

export function signed(value: number | null, scale = 1, suffix = "") {
  if (value === null) return "—";
  const amount = value * scale;
  return `${amount > 0 ? "+" : ""}${amount.toFixed(scale === 100 ? 1 : 3)}${suffix}`;
}

export function transitionLabel(value: CaseTransition) {
  return {
    improved: "Improved",
    regressed: "Regressed",
    unchanged: "Unchanged",
    "newly-errored": "New error",
    pending: "Pending",
    unavailable: "Unavailable",
    recovered: "Recovered",
  }[value];
}
