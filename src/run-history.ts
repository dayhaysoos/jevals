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
    if (newQuestion.type === "choice") {
      const oldOptions = oldQuestion.options ?? {};
      const newOptions = newQuestion.options ?? {};
      const oldLabels = Object.keys(oldOptions).sort();
      const newLabels = Object.keys(newOptions).sort();
      const labelsChanged =
        JSON.stringify(oldLabels) !== JSON.stringify(newLabels);
      if (labelsChanged) labels.push(`${name}: option labels changed`);
      const oldDescriptions = labelsChanged
        ? Object.values(oldOptions).sort()
        : oldLabels.map((label) => oldOptions[label]);
      const newDescriptions = labelsChanged
        ? Object.values(newOptions).sort()
        : newLabels.map((label) => newOptions[label]);
      if (JSON.stringify(oldDescriptions) !== JSON.stringify(newDescriptions))
        labels.push(`${name}: option descriptions changed`);
    } else if (
      newQuestion.type === "score" &&
      oldQuestion.rubric !== newQuestion.rubric
    )
      labels.push(`${name}: rubric changed`);
    else if (
      newQuestion.type === "noul" &&
      oldQuestion.criteria !== newQuestion.criteria
    )
      labels.push(`${name}: criteria changed`);
    if (oldQuestion.threshold !== newQuestion.threshold)
      labels.push(`${name}: threshold changed`);
  }
  return { datasetChanged, labels };
}
