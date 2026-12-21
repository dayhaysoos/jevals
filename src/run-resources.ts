import type { RunSummary, RunView } from "./types.js";

type TokenMetric = "inputTokens" | "outputTokens" | "totalTokens";
export type ResourceMetric = TokenMetric | "cost" | "latencyMs";
export type TokenCoverage = Record<TokenMetric, number> & { cases: number };

export interface RunResources {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  latencyMs: number;
  cost: number | null;
  coverage?: TokenCoverage;
  recordedRequests?: number;
}

/** Count each Case request once, even when some of its Primitives failed.
 * Numeric totals remain sums of reported usage for existing exports. */
export function runResources(run: RunView | RunSummary): RunResources {
  if ("metrics" in run) {
    const { inputTokens, outputTokens, cost, latencyMs } = run.metrics;
    return {
      inputTokens,
      outputTokens,
      totalTokens: inputTokens + outputTokens,
      cost,
      latencyMs,
      coverage: run.tokenCoverage,
      recordedRequests: run.recordedRequests,
    };
  }
  const coverage = {
    cases: run.suite.cases.length,
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
  };
  let inputTokens = 0,
    outputTokens = 0,
    latencyMs = 0;
  let cost: number | null = 0;
  for (const request of run.results) {
    if (request.inputTokens != null) {
      inputTokens += request.inputTokens;
      coverage.inputTokens++;
    }
    if (request.outputTokens != null) {
      outputTokens += request.outputTokens;
      coverage.outputTokens++;
    }
    if (request.inputTokens != null && request.outputTokens != null)
      coverage.totalTokens++;
    latencyMs += request.latencyMs;
    if (request.cost == null) cost = null;
    else if (cost !== null) cost += request.cost;
  }
  return {
    inputTokens,
    outputTokens,
    totalTokens: inputTokens + outputTokens,
    latencyMs,
    cost,
    coverage,
    recordedRequests: run.results.length,
  };
}

function incompleteCoverage(resources: RunResources, key: ResourceMetric) {
  const { coverage } = resources;
  if (!coverage) return;
  const measured =
    key === "cost" || key === "latencyMs"
      ? resources.recordedRequests
      : coverage[key];
  if (measured === undefined || measured >= coverage.cases) return;
  // A partial token pair still contributes to the reported subtotal.
  const reported =
    key === "totalTokens"
      ? coverage.inputTokens + coverage.outputTokens
      : measured;
  return { measured, cases: coverage.cases, reported };
}

/** Comparisons and charts require complete evidence for the chosen metric. */
export function measuredResource(resources: RunResources, key: ResourceMetric) {
  return incompleteCoverage(resources, key) ? null : resources[key];
}

export function resourceAmount(key: ResourceMetric, value: number | null) {
  if (value === null) return "—";
  if (key === "cost") return `$${value.toFixed(8)}`;
  if (key === "latencyMs") return `${(value / 1000).toFixed(2)}s`;
  return value.toLocaleString();
}

export function resourceDisplay(resources: RunResources, key: ResourceMetric) {
  // An unpriced request makes the cost unknown, even with complete rows.
  const partial = incompleteCoverage(resources, key);
  if (resources[key] === null || partial?.reported === 0) return "Unavailable";
  const amount = resourceAmount(key, resources[key]);
  return partial
    ? `${amount} reported (${partial.measured} of ${partial.cases} cases measured)`
    : amount;
}

export { resourceDisplay as tokenAmount };

export function resourceChanges(before: RunView, after: RunView) {
  const old = runResources(before),
    next = runResources(after);
  const difference = (key: ResourceMetric) => {
    const a = measuredResource(old, key),
      b = measuredResource(next, key);
    return a === null || b === null ? null : b - a;
  };
  return {
    before: old,
    after: next,
    delta: {
      inputTokens: difference("inputTokens"),
      outputTokens: difference("outputTokens"),
      totalTokens: difference("totalTokens"),
      cost: difference("cost"),
      latencyMs: difference("latencyMs"),
    },
  };
}
