import type { RunSummary } from "./types.js";
import { fingerprintDefinitionChanges } from "./question-definition.js";

export interface RunHistoryChange {
  datasetChanged: boolean;
  labels: string[];
}

function deepFreeze<T>(value: T): T {
  if (!value || typeof value !== "object" || Object.isFrozen(value))
    return value;
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

/** Copy on publication so neither readers nor adapters can mutate shared Run data. */
export function immutableHistorySnapshot<T>(value: T): T {
  return deepFreeze(structuredClone(value));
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
  labels.push(
    ...fingerprintDefinitionChanges(
      before.definition,
      after.definition,
      after.questions,
    ).map((change) => change.label),
  );
  return { datasetChanged, labels };
}
