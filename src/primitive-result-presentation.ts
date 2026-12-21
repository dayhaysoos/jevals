import {
  friendlyResultLabel,
  inputPreview,
  savedCaseMarkup,
  rationaleForDisplay,
} from "./saved-case-presentation.js";
export { friendlyResultLabel } from "./saved-case-presentation.js";
import { primitiveMetrics } from "./primitive-metrics.js";
import { esc, metricDetails } from "./question-presentation.js";
import {
  unreceivedAnswer,
  type metrics,
  type questionResults,
} from "./questions.js";
import type { ChoiceQuestion, RunView, ScoreQuestion } from "./types.js";

type ResultRow = ReturnType<typeof questionResults>[number];
type Metrics = ReturnType<typeof metrics>;

function percent(value: number | null | undefined): string {
  return value === null || value === undefined
    ? "—"
    : `${Math.round(value * 100)}%`;
}

function verdict(row: ResultRow, score = false): string {
  const answer = row.answer;
  if (!answer || answer.error || answer.correct === null)
    return '<span class="verdict bad">Error</span>';
  if (score)
    return `<span class="verdict ${answer.correct ? "good" : "bad"}">${answer.correct ? "Within tolerance" : "Outside tolerance"}</span>`;
  return `<span class="verdict ${answer.correct ? "good" : "bad"}">${answer.correct ? "Matched" : "Did not match"}</span>`;
}

function choiceReviewPriority(row: ResultRow): number {
  const answer = row.answer;
  if (!answer || answer.type !== "choice" || answer.error) return -100;
  if (!answer.correct) return -50;
  const probabilities = Object.values(answer.probabilities ?? {}).sort(
    (a, b) => b - a,
  );
  const support = answer.probabilities?.[String(row.expected?.value)] ?? 0;
  const margin = (probabilities[0] ?? 0) - (probabilities[1] ?? 0);
  return Math.min(support, margin);
}

function scoreDistance(row: ResultRow): number {
  const answer = row.answer;
  if (!answer || answer.type !== "score" || answer.error) return Infinity;
  if (answer.score === null || typeof row.expected?.value !== "number")
    return Infinity;
  return Math.abs(answer.score - row.expected.value);
}

function compareScoreRows(a: ResultRow, b: ResultRow) {
  // A larger distance can still pass when Cases have different tolerances.
  const priority = ({ answer }: ResultRow) =>
    !answer || answer.error || answer.correct === null
      ? 0
      : answer.correct
        ? 2
        : 1;
  return priority(a) - priority(b) || scoreDistance(b) - scoreDistance(a);
}

export function defaultPrimitiveCaseId(
  rows: ResultRow[],
  type: "choice" | "score",
): string | null {
  const ordered = [...rows].sort(
    type === "choice"
      ? (a, b) => choiceReviewPriority(a) - choiceReviewPriority(b)
      : compareScoreRows,
  );
  return ordered[0]?.case.id ?? null;
}

function choiceNeedsReview(row: ResultRow): boolean {
  const answer = row.answer;
  if (!answer || answer.type !== "choice" || answer.error || !answer.correct)
    return true;
  const probabilities = Object.values(answer.probabilities ?? {}).sort(
    (a, b) => b - a,
  );
  const expectedSupport =
    answer.probabilities?.[String(row.expected?.value)] ?? 0;
  return (
    expectedSupport < 0.8 ||
    (probabilities[0] ?? 0) - (probabilities[1] ?? 0) <= 0.15
  );
}

function probabilityBars(
  entries: [string, number][],
  expected: string,
  labelFor: (key: string) => string,
): string {
  return `<div class="probability-bars">${entries
    .sort((a, b) => b[1] - a[1])
    .map(([key, value]) => {
      const label = labelFor(key);
      return `<div class="probability-row ${key === expected ? "expected" : ""}"><div><span>${esc(label)}</span>${key === expected ? "<small>Expected</small>" : ""}<strong>${percent(value)}</strong></div><div class="probability-track" aria-hidden="true"><span style="width:${Math.max(0, Math.min(100, value * 100))}%"></span></div></div>`;
    })
    .join("")}</div>`;
}

function choiceInspector(
  run: RunView,
  labelFor: (key: string) => string,
  rows: ResultRow[],
  row: ResultRow,
): string {
  const index = rows.indexOf(row);
  const answer = row.answer?.type === "choice" ? row.answer : null;
  const selected = answer?.choice ?? "—";
  const expected = String(row.expected?.value ?? "—");
  const selectedSupport = answer?.probabilities?.[selected] ?? null;
  const expectedSupport = answer?.probabilities?.[expected] ?? null;
  const status =
    !answer || answer.error
      ? "No usable classification was returned."
      : answer.correct
        ? `Jev returned ${labelFor(selected)}, matching the expected answer with ${percent(expectedSupport)} support.`
        : `Jev returned ${labelFor(selected)} with ${percent(selectedSupport)} support. The expected answer was ${labelFor(expected)}, which received ${percent(expectedSupport)}.`;
  return `<section class="primitive-inspector" aria-labelledby="primitive-inspector-title"><div class="primitive-inspector-heading"><h3 id="primitive-inspector-title">${esc(row.case.name)}</h3><button class="button" type="button" data-trace="${index}">View request trace</button></div><p class="primitive-diagnosis">${esc(status)}</p><div class="primitive-inspector-grid"><section><h4>Classification</h4>${answer?.probabilities ? probabilityBars(Object.entries(answer.probabilities), expected, labelFor) : `<p class="error">${esc(answer?.error ?? "Probabilities unavailable")}</p>`}<dl class="primitive-signal-list"><div><dt>Expected-answer support</dt><dd>${percent(expectedSupport)}</dd></div><div><dt>Additional model signal</dt><dd>Confidence ${percent(answer?.confidence)}</dd></div></dl></section><section><h4>Case input</h4>${savedCaseMarkup(run, row.case.state, "inspector")}</section></div>${rationaleForDisplay(row.expected?.rationale) ? `<div class="expected-rationale"><h4>Why this is the expected answer</h4><p>${esc(rationaleForDisplay(row.expected?.rationale))}</p></div>` : ""}<details class="structured-result"><summary>Structured result</summary><pre>${esc(JSON.stringify(answer, null, 2))}</pre></details></section>`;
}

function choiceCoverage(
  run: RunView,
  question: ChoiceQuestion,
  rows: ResultRow[],
  labelFor: (key: string) => string,
): string {
  const counts = new Map<string, { expected: number; returned: number }>(
    Object.keys(question.criteria).map((key) => [
      key,
      { expected: 0, returned: 0 },
    ]),
  );
  for (const item of run.suite.cases) {
    const expected = String(item.expectations[question.id]?.value ?? "");
    if (counts.has(expected)) counts.get(expected)!.expected++;
  }
  for (const row of rows) {
    const returned =
      row.answer?.type === "choice" ? String(row.answer.choice ?? "") : "";
    if (counts.has(returned)) counts.get(returned)!.returned++;
  }
  return `<details class="class-coverage"><summary>Class coverage</summary><div class="table-wrap"><table><thead><tr><th>Option</th><th>Expected cases</th><th>Returned cases</th></tr></thead><tbody>${[
    ...counts,
  ]
    .map(
      ([key, count]) =>
        `<tr><th scope="row">${esc(labelFor(key))}</th><td>${count.expected}</td><td>${count.returned}</td></tr>`,
    )
    .join("")}</tbody></table></div></details>`;
}

function missingInspector(run: RunView, caseId: string) {
  const item = run.suite.cases.find((c) => c.id === caseId);
  const pending = item && unreceivedAnswer(run.status) === "pending";
  return `<section class="primitive-inspector" aria-labelledby="primitive-inspector-title"><h3 id="primitive-inspector-title">${esc(item?.name ?? "Case unavailable")}</h3><p role="status">${pending ? "Waiting for this case’s answer…" : "This case result is unavailable."}</p></section>`;
}

function choiceMarkup(
  run: RunView,
  question: ChoiceQuestion,
  rows: ResultRow[],
  m: Metrics,
  selectedCaseId: string,
): string {
  const { secondaryLabel, secondary } = primitiveMetrics(question.type, m);
  const labels = Object.keys(question.criteria);
  // Readable names must still distinguish every exact option label.
  const labelFor =
    new Set(labels.map(friendlyResultLabel)).size === labels.length
      ? friendlyResultLabel
      : (key: string) => key;
  const missing = m.total - rows.length;
  const pending =
    missing && unreceivedAnswer(run.status) === "pending" ? missing : 0;
  const reviewCount = rows.filter(choiceNeedsReview).length + missing - pending;
  const review = reviewCount
    ? `${reviewCount} ${reviewCount === 1 ? "case needs" : "cases need"} review because the result was wrong, unavailable, or not decisive.`
    : pending
      ? ""
      : "Every classification was decisive.";
  const progress = pending
    ? `${pending} ${pending === 1 ? "case" : "cases"} pending.`
    : "";
  const supports = rows
    .map((row) => {
      if (row.answer?.type !== "choice") return undefined;
      return row.answer.probabilities?.[String(row.expected?.value)];
    })
    .filter((value): value is number => typeof value === "number");
  const meanSupport = supports.length
    ? supports.reduce((sum, value) => sum + value, 0) / supports.length
    : null;
  const selected = rows.find((row) => row.case.id === selectedCaseId);
  const tableRows = [...rows]
    .sort((a, b) => choiceReviewPriority(a) - choiceReviewPriority(b))
    .map((row) => {
      const answer = row.answer?.type === "choice" ? row.answer : null;
      const selectedAnswer = answer?.choice ?? "—";
      const selectedProbability = answer?.probabilities?.[selectedAnswer];
      const distribution = Object.entries(answer?.probabilities ?? {}).sort(
        (a, b) => b[1] - a[1],
      );
      const runnerUp = distribution.find(([key]) => key !== selectedAnswer);
      const returned = `<strong>${esc(labelFor(selectedAnswer))}</strong><small>${selectedProbability === undefined ? "Probability unavailable" : `${percent(selectedProbability)} selected`}${choiceNeedsReview(row) && runnerUp ? ` · ${esc(labelFor(runnerUp[0]))} ${percent(runnerUp[1])}` : ""}</small>`;
      return `<tr class="${row.case.id === selected?.case.id ? "selected-result-row" : ""}"><td><button class="result-case-button" type="button" data-result-case="${esc(row.case.id)}"><strong>${esc(inputPreview(row.case))}</strong><small>${esc(row.case.name)}</small></button></td><td>${returned}</td><td>${esc(labelFor(String(row.expected?.value ?? "—")))}</td><td>${verdict(row)}</td></tr>`;
    })
    .join("");
  const qualityMetrics = `<dl class="primitive-summary"><div><dt>Matched</dt><dd>${m.correct} / ${m.total}</dd></div><div><dt>Cases to review</dt><dd>${reviewCount}</dd></div><div><dt>Mean expected support</dt><dd>${percent(meanSupport)}</dd></div><div><dt>${secondaryLabel} ↓</dt><dd>${secondary?.toFixed(3) ?? "—"}</dd></div></dl><p class="metric-explainer">Expected support is the probability Jev assigned to the authored answer. Brier also accounts for probability placed on every wrong option; lower is better.</p>`;
  return `<div class="table-wrap primitive-results-table"><table><thead><tr><th>Input</th><th>Jev returned</th><th>Expected</th><th>Outcome</th></tr></thead><tbody>${tableRows}</tbody></table></div>${selected ? choiceInspector(run, labelFor, rows, selected) : missingInspector(run, selectedCaseId)}<details class="run-quality-summary"><summary>Run quality summary</summary><p class="run-interpretation"><strong>${m.correct} of ${m.total} cases matched the authored answer.</strong> ${review} ${progress}</p>${qualityMetrics}${choiceCoverage(run, question, rows, labelFor)}${metricDetails(question, m)}</details>`;
}

function scoreTrack(
  question: ScoreQuestion,
  score: number | null,
  expected: number | null,
  tolerance: number,
): string {
  const max = Math.max(1, question.criteria.length - 1);
  const position = (value: number) =>
    Math.max(0, Math.min(100, (value / max) * 100));
  const low = expected === null ? 0 : position(expected - tolerance);
  const high = expected === null ? 0 : position(expected + tolerance);
  return `<div class="score-scale" role="img" aria-label="${score === null ? "Score unavailable" : `Returned ${score.toFixed(2)}`}${expected === null ? "" : `; expected ${expected.toFixed(2)} plus or minus ${tolerance.toFixed(2)}`}"><div class="score-track">${expected === null ? "" : `<span class="tolerance-band" style="left:${low}%;width:${high - low}%"></span><span class="expected-marker" style="left:${position(expected)}%"></span>`}${score === null ? "" : `<span class="returned-marker" style="left:${position(score)}%"></span>`}</div><div class="score-scale-labels"><span>0 · ${esc(question.criteria[0])}</span><span>${max} · ${esc(question.criteria[max])}</span></div></div>`;
}

function scoreInspector(
  run: RunView,
  question: ScoreQuestion,
  rows: ResultRow[],
  row: ResultRow,
): string {
  const index = rows.indexOf(row);
  const answer = row.answer?.type === "score" ? row.answer : null;
  const expected =
    typeof row.expected?.value === "number" ? row.expected.value : null;
  const tolerance = row.expected?.tolerance ?? 0.5;
  const difference =
    answer?.score !== null && answer?.score !== undefined && expected !== null
      ? answer.score - expected
      : null;
  const diagnosis =
    difference === null || answer?.correct == null || answer.error
      ? "No usable score was returned."
      : answer.correct
        ? `Jev returned ${answer!.score!.toFixed(2)}, within the allowed ±${tolerance.toFixed(2)} levels of the expected ${expected!.toFixed(2)}.`
        : `Jev returned ${answer!.score!.toFixed(2)}, ${Math.abs(difference).toFixed(2)} levels ${difference > 0 ? "higher" : "lower"} than expected and outside the allowed ±${tolerance.toFixed(2)}.`;
  return `<section class="primitive-inspector" aria-labelledby="primitive-inspector-title"><div class="primitive-inspector-heading"><h3 id="primitive-inspector-title">${esc(row.case.name)}</h3><button class="button" type="button" data-trace="${index}">View request trace</button></div><p class="primitive-diagnosis">${esc(diagnosis)}</p><div class="score-inspector-scale">${scoreTrack(question, answer?.score ?? null, expected, tolerance)}<div class="score-marker-key"><span><i class="returned"></i>Jev returned</span><span><i class="expected"></i>Expected</span><span><i class="tolerance"></i>Allowed range</span></div></div><div class="primitive-inspector-grid"><section><h4>Level probabilities</h4>${answer?.probabilities ? probabilityBars(Object.entries(answer.probabilities), String(expected), (key) => `${key}: ${question.criteria[Number(key)]}`) : `<p class="error">${esc(answer?.error ?? "Probabilities unavailable")}</p>`}<dl class="primitive-signal-list"><div><dt>Distance from expected</dt><dd>${difference === null ? "—" : `${difference > 0 ? "+" : ""}${difference.toFixed(2)} levels`}</dd></div><div><dt>Additional model signal</dt><dd>Confidence ${percent(answer?.confidence)}</dd></div></dl></section><section><h4>Case input</h4>${savedCaseMarkup(run, row.case.state, "inspector")}</section></div>${rationaleForDisplay(row.expected?.rationale) ? `<div class="expected-rationale"><h4>Why this is the expected answer</h4><p>${esc(rationaleForDisplay(row.expected?.rationale))}</p></div>` : ""}<details class="structured-result"><summary>Structured result</summary><pre>${esc(JSON.stringify(answer, null, 2))}</pre></details></section>`;
}

function scoreMarkup(
  run: RunView,
  question: ScoreQuestion,
  rows: ResultRow[],
  m: Metrics,
  selectedCaseId: string,
): string {
  const { secondaryLabel, secondary } = primitiveMetrics(question.type, m);
  const valid = rows.filter(
    (row) => row.answer?.type === "score" && row.answer.score !== null,
  );
  const signedDifferences = valid.map((row) => {
    const answer = row.answer;
    return answer?.type === "score" && typeof row.expected?.value === "number"
      ? answer.score! - row.expected.value
      : 0;
  });
  const misses = signedDifferences.filter(
    (_, i) => valid[i].answer?.correct === false,
  );
  const tooHigh = misses.filter((value) => value > 0).length;
  const tooLow = misses.filter((value) => value < 0).length;
  const worst = misses.length ? Math.max(...misses.map(Math.abs)) : null;
  const selected = rows.find((row) => row.case.id === selectedCaseId);
  const tableRows = [...rows]
    .sort(compareScoreRows)
    .map((row) => {
      const answer = row.answer?.type === "score" ? row.answer : null;
      const expected =
        typeof row.expected?.value === "number" ? row.expected.value : null;
      const tolerance = row.expected?.tolerance ?? 0.5;
      const difference =
        answer?.score !== null &&
        answer?.score !== undefined &&
        expected !== null
          ? answer.score - expected
          : null;
      return `<tr class="${row.case.id === selected?.case.id ? "selected-result-row" : ""}"><td><button class="result-case-button" type="button" data-result-case="${esc(row.case.id)}"><strong>${esc(inputPreview(row.case))}</strong><small>${esc(row.case.name)}</small></button></td><td>${scoreTrack(question, answer?.score ?? null, expected, tolerance)}<small class="score-values">Expected ${expected?.toFixed(2) ?? "—"} ± ${tolerance.toFixed(2)} · Jev ${answer?.score?.toFixed(2) ?? "—"}</small></td><td><strong>${difference === null ? "—" : `${difference > 0 ? "+" : ""}${difference.toFixed(2)}`}</strong><small>${difference === null ? "Unavailable" : difference === 0 ? "Exact" : `${Math.abs(difference).toFixed(2)} levels ${difference > 0 ? "high" : "low"}`}</small></td><td>${verdict(row, true)}</td></tr>`;
    })
    .join("");
  return `<div class="score-marker-key table-key"><span><i class="returned"></i>Jev returned</span><span><i class="expected"></i>Expected</span><span><i class="tolerance"></i>Allowed range</span></div><div class="table-wrap primitive-results-table score-results-table"><table><thead><tr><th>Input</th><th>Expected ↔ Jev returned</th><th>Distance</th><th>Outcome</th></tr></thead><tbody>${tableRows}</tbody></table></div>${selected ? scoreInspector(run, question, rows, selected) : missingInspector(run, selectedCaseId)}<details class="run-quality-summary"><summary>Run quality summary</summary><p class="run-interpretation"><strong>${m.correct} of ${m.total} scores fell within their authored tolerance.</strong> ${tooHigh + tooLow ? `${tooHigh} ran high and ${tooLow} ran low.` : "No scores missed their allowed range."}</p><dl class="primitive-summary"><div><dt>Within tolerance</dt><dd>${m.correct} / ${m.total}</dd></div><div><dt>${secondaryLabel} ↓</dt><dd>${secondary?.toFixed(2) ?? "—"} levels</dd></div><div><dt>Outside range</dt><dd>${tooHigh} high · ${tooLow} low</dd></div><div><dt>Worst miss ↓</dt><dd>${worst?.toFixed(2) ?? "—"} levels</dd></div></dl><p class="metric-explainer">Distance is measured in rubric levels. The allowed range comes from each case’s tolerance; lower error is better.</p></details>`;
}

export function primitiveResultsMarkup(
  run: RunView,
  question: ChoiceQuestion | ScoreQuestion,
  rows: ResultRow[],
  m: Metrics,
  selectedCaseId: string,
): string {
  return question.type === "choice"
    ? choiceMarkup(run, question, rows, m, selectedCaseId)
    : scoreMarkup(run, question, rows, m, selectedCaseId);
}
