import { metrics, runOutcome } from "./questions.js";
import type { NoulRunQuality, Run } from "./types.js";

export type RunQualityProjection = Record<string, NoulRunQuality>;

/** Compact case judgments for history analysis; raw request/response traces stay elsewhere. */
export function qualityProjection(run: Run, sequence: number) {
  const projection: RunQualityProjection = {};
  for (const question of run.suite.questions) {
    if (question.type !== "noul") continue;
    const questionMetric = metrics(run, question.id);
    projection[question.id] = {
      runId: run.id,
      sequence,
      createdAt: run.createdAt,
      datasetKey: run.datasetKey,
      outcome: runOutcome(run),
      threshold: question.threshold,
      accuracy: questionMetric.accuracy,
      meanBrier: questionMetric.brier,
      cases: run.results.map((result) => {
        const expected = result.case.expectations[question.id];
        const answer = result.answers[question.id];
        if (
          typeof expected?.value !== "boolean" ||
          !answer ||
          answer.type !== "noul"
        ) {
          return {
            caseId: result.case.id,
            caseName: result.case.name,
            expected: expected?.value === true,
            probability: null,
            expectedSupport: null,
            brier: null,
            correct: null,
            error: answer?.error ?? result.error ?? "No usable Noul answer.",
          };
        }
        const probability = answer.probability;
        const expectedSupport =
          probability === null
            ? null
            : expected.value
              ? probability
              : 1 - probability;
        return {
          caseId: result.case.id,
          caseName: result.case.name,
          expected: expected.value,
          probability,
          expectedSupport,
          brier:
            probability === null
              ? null
              : (probability - Number(expected.value)) ** 2,
          correct: answer.correct,
          error: answer.error,
        };
      }),
    };
  }
  return projection;
}
