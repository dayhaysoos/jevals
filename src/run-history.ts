import type { RunSummary } from "./types.js";

export interface RunHistoryChange {
  datasetChanged: boolean;
  labels: string[];
}

/** Canonical chronological order for every run-history surface. */
export function orderedRunSummaries(runs: RunSummary[]) {
  return [...runs].sort(
    (a, b) => a.sequence - b.sequence || a.id.localeCompare(b.id),
  );
}

/** Shared change vocabulary for chart annotations and textual history. */
export function runHistoryChanges(
  before: RunSummary,
  after: RunSummary,
): RunHistoryChange {
  const labels: string[] = [];
  const datasetChanged = before.datasetKey !== after.datasetKey;
  if (datasetChanged) labels.push("Case set changed");
  if (before.model !== after.model) labels.push("Model changed");
  if (before.definition.membership !== after.definition.membership)
    labels.push("Question set changed");
  const ids = new Set([
    ...Object.keys(before.definition.questions),
    ...Object.keys(after.definition.questions),
  ]);
  for (const id of ids) {
    const oldQuestion = before.definition.questions[id];
    const newQuestion = after.definition.questions[id];
    if (!oldQuestion || !newQuestion) continue;
    const name =
      after.questions.find((question) => question.id === id)?.name ?? id;
    if (oldQuestion.type !== newQuestion.type) {
      labels.push(`${name}: primitive changed`);
      continue;
    }
    if (oldQuestion.name !== newQuestion.name)
      labels.push(`${name}: name changed`);
    if (oldQuestion.instructions !== newQuestion.instructions)
      labels.push(`${name}: instructions changed`);
    if (oldQuestion.criteria !== newQuestion.criteria)
      labels.push(`${name}: criteria changed`);
    if (oldQuestion.threshold !== newQuestion.threshold)
      labels.push(`${name}: threshold changed`);
  }
  return { datasetChanged, labels };
}
