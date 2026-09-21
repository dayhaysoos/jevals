import { rankRuns } from "./run-ranking.js";
import { orderedRunSummaries, runHistoryChanges } from "./run-history.js";
import type { Question, RunSummary } from "./types.js";

export interface RunHistoryQuestion {
  key: string;
  id: string;
  name: string;
  type: Question["type"];
  metricLabel: "accuracy" | "pass rate";
  laneLabel: string;
}

export interface RunHistoryQualityRow {
  run: RunSummary;
  runId: string;
  index: number;
  lane: string;
  value: number;
  segment: string;
  best: boolean;
  partial: boolean;
  label: string;
}

export interface RunHistoryMarker {
  index: number;
  dataset: boolean;
  label: string;
}

export interface RunHistoryTableRow {
  run: RunSummary;
  index: number;
  changes: string[];
  bestQuestions: string[];
  questionValues: Record<string, number | null>;
  resources: {
    cost: number | null;
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    latencyMs: number;
  };
}

export interface RunHistoryPresentation {
  runs: RunSummary[];
  questions: RunHistoryQuestion[];
  overview: {
    rows: RunHistoryQualityRow[];
    lanes: { key: string; label: string }[];
  };
  selected: {
    rows: RunHistoryQualityRow[];
    lanes: { key: string; label: string }[];
  };
  markers: RunHistoryMarker[];
  segments: Record<string, string>;
  statusRows: {
    run: RunSummary;
    runId: string;
    index: number;
    value: number;
    label: string;
  }[];
  tableRows: RunHistoryTableRow[];
  showBest: boolean;
}

function datasetSegments(runs: RunSummary[]) {
  const result: Record<string, string> = {};
  let segment = 0;
  let dataset: string | undefined;
  for (const run of runs) {
    if (dataset !== run.datasetKey) {
      segment++;
      dataset = run.datasetKey;
    }
    result[run.id] = `${run.datasetKey}:${segment}`;
  }
  return result;
}

function questionsFor(runs: RunSummary[]): RunHistoryQuestion[] {
  const questions = new Map<string, RunHistoryQuestion>();
  for (const run of runs)
    for (const question of run.questions) {
      const key = `${question.id}:${question.type}`;
      const metricLabel = question.type === "score" ? "pass rate" : "accuracy";
      questions.set(key, {
        ...question,
        key,
        metricLabel,
        laneLabel: `${question.name} · ${question.type} · ${metricLabel}`,
      });
    }
  return [...questions.values()];
}

function winners(
  runs: RunSummary[],
  questions: RunHistoryQuestion[],
  showBest: boolean,
) {
  const result = new Set<string>();
  if (!showBest) return result;
  for (const question of questions)
    for (const datasetKey of new Set(runs.map((run) => run.datasetKey))) {
      const winner = rankRuns(
        runs
          .filter(
            (run) =>
              run.questionMetrics[question.id] &&
              run.questions.some(
                (candidate) =>
                  candidate.id === question.id &&
                  candidate.type === question.type,
              ),
          )
          .map((run) => ({
            run,
            outcome: run.outcome,
            metrics: run.questionMetrics[question.id],
          })),
        datasetKey,
      );
      if (winner) result.add(`${question.key}:${winner.id}`);
    }
  return result;
}

function qualityRows(
  runs: RunSummary[],
  questions: RunHistoryQuestion[],
  segments: Record<string, string>,
  best: Set<string>,
) {
  const rows: RunHistoryQualityRow[] = [];
  for (const question of questions) {
    let epoch = 0;
    let previousMatchingIndex = -2;
    runs.forEach((run, index) => {
      const matchesType = run.questions.some(
        (candidate) =>
          candidate.id === question.id && candidate.type === question.type,
      );
      if (!matchesType) return;
      const value = run.questionMetrics[question.id]?.accuracy;
      if (value === null || value === undefined) return;
      if (previousMatchingIndex !== index - 1) epoch++;
      previousMatchingIndex = index;
      rows.push({
        run,
        runId: run.id,
        index: index + 1,
        lane: question.key,
        value,
        segment: `${question.key}:${segments[run.id]}:${epoch}`,
        best: best.has(`${question.key}:${run.id}`),
        partial: run.outcome !== "complete",
        label: `${question.name}: ${Math.round(value * 100)}% · run ${index + 1} · ${new Date(run.createdAt).toLocaleString()} · ${run.outcome}`,
      });
    });
  }
  return rows;
}

function laneView(
  rows: RunHistoryQualityRow[],
  questions: RunHistoryQuestion[],
) {
  return {
    rows,
    lanes: questions.map((question) => ({
      key: question.key,
      label: question.laneLabel,
    })),
  };
}

/** Shared semantic facts for the Plot and HTML Run-history adapters. */
export function prepareRunHistory(
  input: RunSummary[],
  options: { selectedQuestionId?: string; showBest: boolean },
): RunHistoryPresentation {
  const runs = orderedRunSummaries(input);
  const questions = questionsFor(runs);
  const segments = datasetSegments(runs);
  const best = winners(runs, questions, options.showBest);
  const rows = qualityRows(runs, questions, segments, best);
  const changes = runs.map((run, index) =>
    index === 0 ? null : runHistoryChanges(runs[index - 1], run),
  );
  const selectedQuestions = questions.filter(
    (question) =>
      !options.selectedQuestionId || question.id === options.selectedQuestionId,
  );
  const selectedKeys = new Set(
    selectedQuestions.map((question) => question.key),
  );
  const markers = changes.flatMap((change, index): RunHistoryMarker[] => {
    if (!change) return [];
    return change.labels.length
      ? [
          {
            index: index + 1,
            dataset: change.datasetChanged,
            label: change.labels.join(" · "),
          },
        ]
      : [];
  });
  const tableRows = runs.map((run, index): RunHistoryTableRow => ({
    run,
    index: index + 1,
    changes: changes[index]?.labels ?? ["Initial run"],
    bestQuestions: questions
      .filter((question) => best.has(`${question.key}:${run.id}`))
      .map((question) => question.name),
    questionValues: Object.fromEntries(
      questions.map((question) => [
        question.key,
        run.questions.some(
          (candidate) =>
            candidate.id === question.id && candidate.type === question.type,
        )
          ? (run.questionMetrics[question.id]?.accuracy ?? null)
          : null,
      ]),
    ),
    resources: {
      cost: run.metrics.cost,
      inputTokens: run.metrics.inputTokens,
      outputTokens: run.metrics.outputTokens,
      totalTokens: run.metrics.inputTokens + run.metrics.outputTokens,
      latencyMs: run.metrics.latencyMs,
    },
  }));
  return {
    runs,
    questions,
    overview: laneView(rows, questions),
    selected: laneView(
      rows.filter((row) => selectedKeys.has(row.lane)),
      selectedQuestions,
    ),
    markers,
    segments,
    statusRows: runs.map((run, index) => ({
      run,
      runId: run.id,
      index: index + 1,
      value: 0,
      label: `Run ${index + 1} · ${run.outcome} · ${new Date(run.createdAt).toLocaleString()}`,
    })),
    tableRows,
    showBest: options.showBest,
  };
}

/** Focused semantic test helper retained for callers that only need lanes. */
export function historyQuestionRows(runs: RunSummary[], questionId?: string) {
  const presentation = prepareRunHistory(runs, {
    selectedQuestionId: questionId,
    showBest: true,
  });
  return questionId ? presentation.selected : presentation.overview;
}
