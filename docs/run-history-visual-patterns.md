# Run-history visual patterns: aggregate trends and case-level evidence

Research date: 2026-09-19  
Scope: primary sources only (official documentation, first-party product pages,
or first-party source code).

## Short answer

There is no established single graph that explains an evaluation run containing
many cases. The strongest products split the job into three linked views:

1. an **aggregate run overview** for finding interesting runs;
2. a **case-by-case comparison** for explaining the movement; and
3. a **separate efficiency view** for cost, tokens, and latency.

That separation is the useful precedent for Jevals. A line showing one average
per run is a locator, not the evidence. The evidence is the paired case view.

## Concrete product patterns

| Product                            | What the interface actually shows                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Useful precedent for Jevals                                                                                                                                                       | Important limitation                                                                                                                                                                                                                                 |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Evalite**                        | A history area chart plots one 0–100 average score for completed or failed evaluations with the same name. Selecting a point opens that historical evaluation. Individual result scores are then matched by input and scorer to the preceding evaluation. [History route](https://github.com/mattpocock/evalite/blob/e18a793789400b9292f92465d1084344340aef9b/apps/evalite-ui/app/routes/eval.%24name.tsx#L380-L399), [history projection](https://github.com/mattpocock/evalite/blob/e18a793789400b9292f92465d1084344340aef9b/packages/evalite/src/server.ts#L286-L325), [result matching](https://github.com/mattpocock/evalite/blob/e18a793789400b9292f92465d1084344340aef9b/apps/evalite-ui/app/routes/eval.%24name.tsx#L105-L132)                                                                                                                                                            | A small history graph can be an effective run selector, with exact evidence appearing after selection.                                                                            | Its average mixes every stored scorer result. That is unsuitable for Jevals' Noul, Choice, and Score questions because the primitives have different meanings and ranges. It also does not make resource tradeoffs part of the history graph.        |
| **Promptfoo**                      | The main viewer is a dense test-result table. It can expose tokens, latency, cost, and tokens/sec per inference; filter failures, passes, errors, or differences; and diff one eval against another. Its charts are aggregate pass rate, per-prompt score histograms, and a two-prompt scatter plot in which each point represents the two scores for the same test. [Promptfoo web viewer](https://www.promptfoo.dev/docs/usage/web-ui/)                                                                                                                                                                                                                                                                                                                                                                                                                                                         | The paired scatter is a compact way to expose offsetting improvements and regressions that an average hides. The table keeps each test case inspectable.                          | Prompt columns are usually variants within an eval, not a long run timeline. Pass rate is thresholded and the score histogram loses case identity. A scatter also becomes unreadable as the number of runs grows.                                    |
| **Braintrust**                     | An experiment has a table row for every test case and a summary of high-level scores. Diff mode matches rows (by input by default), orders score summaries by regression count, and lets reviewers inspect improved or regressed cases. Duration, prompt/completion/total tokens, LLM duration, and estimated cost are computed separately from scores. [Interpret eval results](https://www.braintrust.dev/docs/guides/evals/interpret) Braintrust also presents an experiment list with aggregate score, latency, and estimated cost, followed by a two-experiment side-by-side view with green improvements and red regressions. [First-party comparison description](https://www.braintrust.dev/articles/how-to-test-ai-models)                                                                                                                                                               | This is the clearest precedent for `overview -> select two comparable runs -> inspect paired cases`. It also keeps efficiency metrics beside, but not inside, quality scores.     | The comparison is optimized for two experiments. Red/green score deltas do not by themselves express probability calibration, threshold flips, or the different semantics of Score error. Row identity must be stable for pairing to be trustworthy. |
| **LangSmith**                      | Its regression comparison view highlights improvements and regressions relative to a baseline. It treats per-example evaluators, experiment-wide summary evaluators, pairwise evaluators, and deliberately authored composite evaluators as different concepts. [Evaluation types](https://docs.langchain.com/langsmith/evaluation-types) Experiment columns can also be configured with numeric color gradients, precision, visibility, and categorical color maps. [Experiment view overrides](https://docs.langchain.com/langsmith/smith-api/experiment-view-overrides/create-new-experiment-view-override-configuration-for-a-dataset)                                                                                                                                                                                                                                                        | Color-scaled numeric cells are a direct precedent for a compact run-by-case matrix, while explicit summary/composite types reinforce that aggregation must be intentional.        | A color gradient is only a visual encoding; it does not define what a Noul, Choice, or Score cell should mean. The matrix still needs numbers, symbols, tooltips, and a non-color equivalent.                                                        |
| **Arize Phoenix**                  | A dataset experiment applies a task to every example and records evaluation results. The experiments view displays the original/reference output, the new application output, and evaluator results for each version; its comparison table can place average experiment metrics in the column headers above the examples. The Playground can compare up to four prompt/model configurations and run every configuration over every dataset example. [Experiment walkthrough](https://arize.com/docs/phoenix/get-started/ts-get-started-datasets-and-experiments), [average metrics in comparison](https://arize.com/docs/phoenix/release-notes/07-2025/07-25-2025-average-metrics-in-experiment-comparison-table), [Playground dataset comparison](https://arize.com/docs/phoenix/prompt-engineering/how-to-prompts/using-the-playground)                                                         | It makes the Cartesian structure explicit: each variant is run on each example, and the per-example evidence remains available directly beneath aggregate results.                | It is strongest for a bounded set of concurrent variants, not dozens or hundreds of chronological runs. Side-by-side output columns become too wide for longitudinal history.                                                                        |
| **Weights & Biases Weave**         | Weave aggregates scorer results for each evaluation, compares selected evaluations side by side, and allows drill-down to individual examples. Its evaluation report separates a `Dataset Results` table (input, expected, actual, latency, token usage, and scores) from a visual summary. [Evaluation playground](https://docs.wandb.ai/weave/guides/tools/evaluation_playground), [W&B Evaluations](https://wandb.ai/site/evaluations/) The EvaluationLogger comparison view also lets users choose visible metrics and page through the same input across models. [EvaluationLogger comparison](https://weave-docs.wandb.ai/guides/evaluation/evaluation_logger) NVIDIA's documented integration notes that a per-dataset-entry metric plot is available only across two runs. [NeMo Agent Toolkit Weave workflow](https://docs.nvidia.com/nemo/agent-toolkit/latest/workflows/evaluate.html) | This is strong confirmation that aggregate comparison and dataset-entry comparison should be separate but linked, and that the metric should be selectable.                       | The documented per-entry plot is pairwise. It is a drill-down, not a scalable run-by-case history surface. A metric picker can also conceal important secondary signals if the default is too coarse.                                                |
| **MLflow**                         | An evaluation creates a run with aggregate metrics; per-row results live in the run's Traces tab, where a reviewer can open the exact trace, score, and rationale. [Evaluation results FAQ](https://mlflow.org/docs/latest/genai/eval-monitor/faq/), [trace evaluation](https://mlflow.org/docs/latest/genai/eval-monitor/running-evaluation/traces/) Its monitoring dashboard gives separate time-series views for requests, latency distribution, errors, token usage, and scorer-derived quality. [Tracing dashboard](https://mlflow.org/docs/latest/genai/tracing/observe-with-traces/dashboard/)                                                                                                                                                                                                                                                                                             | MLflow cleanly separates `run summary`, `case/trace evidence`, and `operational time series`. That supports keeping Jevals resources out of the quality plot.                     | The dashboard's time axis is production traffic time, not a sequence of controlled offline experiments. It should not be copied literally for saved-run comparison.                                                                                  |
| **NVIDIA NeMo Evaluator / Studio** | `nel compare` pairs the same problem and repeat across baseline and candidate, classifies each pair as regression, improvement, or unchanged, reports score deltas, and can apply McNemar's exact test to binary flips. [Comparing evaluation runs](https://docs.nvidia.com/nemo/evaluator/nightly/tutorials/compare) NeMo Studio groups evaluations in an experiment, offers a table or Pareto plot with cost, latency, or evaluator score on either axis, then drills into test-case sessions and can compare two runs of the same case side by side. [NeMo Studio Experiments](https://docs.nvidia.com/nemo-platform/documentation/studio/experiments)                                                                                                                                                                                                                                         | Paired flips are the strongest model for explaining thresholded regressions. A separate Pareto view is useful when the decision is explicitly about quality/cost/speed tradeoffs. | McNemar is appropriate for paired binary outcomes, not for probability calibration or ordinal Score error. A Pareto plot answers “which tradeoff is efficient?” rather than “which cases changed?” and should not be the main history view.          |

## What these examples imply for Jevals

### 1. The aggregate graph remains useful, but only as navigation

One point per saved run can answer “when did this question move?” It cannot
answer “which sandwich cases moved, in which direction, and by how much?” The
selected point must therefore control a case-level view directly below it.

Do not aggregate across questions. Give each question its own lane or selected
series, because Noul/Choice probability error and Score distance are not the
same quantity. Dataset changes must break the line; otherwise the graph implies
a comparison that was never performed.

### 2. Use a run-by-case matrix for longitudinal evidence

The most direct design for the sandwich example is:

- columns: comparable saved runs, in chronological order;
- rows: the six stable case IDs;
- one matrix at a time for the selected question;
- each cell: the question's continuous case-level quality signal;
- an overlaid symbol or border: threshold/tolerance pass or fail; and
- selection: opens the exact expected answer, returned distribution/value,
  error contribution, and trace link.

This combines LangSmith's color-scaled numeric table with the paired case
semantics used by Braintrust, Weave, and NeMo. It also exposes the behavior that
an average hides: one case improving while another regresses.

None of the reviewed products clearly documents this exact chronological
`runs as columns x cases as rows` heatmap. It is a synthesis of established
table-coloring, paired-comparison, and history-navigation patterns, not a
standard component Jevals can copy unchanged.

The cell value cannot be a generic “confidence”:

- **Noul:** show probability assigned to the authored expected boolean (or its
  per-case Brier contribution), plus the thresholded correct/incorrect state.
- **Choice:** show probability assigned to the authored expected option, plus
  whether the selected option matched. Keep the full distribution in details;
  raw multiclass Brier has a different range from binary Brier.
- **Score:** show signed or absolute distance from the authored expected score,
  plus inside/outside tolerance. Keep model confidence separate from error.

Because those cell meanings differ, the matrix should be scoped to one
question and labeled with its primitive and metric. It should not use one
unlabeled color scale across mixed primitives.

### 3. Pairwise regression is a drill-down, not the primary history

When a run is selected, compare it with the nearest earlier run on the same
dataset. Summarize counts of improved, regressed, unchanged, newly errored, and
recovered cases, then list the actual cases. This follows the strongest shared
pattern in Braintrust, LangSmith, Weave, and NeMo.

For Noul and Choice, include both:

- **decision flips**, which are easy to act on; and
- **continuous probability movement**, which catches a case moving toward the
  threshold while still remaining technically correct.

For Score, use change in absolute error and tolerance status rather than
forcing the result into a binary-correctness statistic.

### 4. Keep resources in their own view

Cost, tokens, and latency describe the shared request/run, not an individual
question. Braintrust, MLflow, and NeMo all keep these as separate metrics or
axes. Jevals should do the same.

Latency also needs a precise label. Summed provider-request latency and elapsed
wall-clock run duration answer different questions when cases execute in
parallel. If Jevals records only the former, the UI should not call it simply
“run time.”

### 5. Preserve exact values and non-color cues

A heatmap is compact, but it is weak for exact comparison, accessibility, and
small numerical changes. Every cell should expose its value; regressions and
failures should have a symbol or text state in addition to color; and the
matrix needs a table/list equivalent. Missing, errored, and incomparable cells
must be visually distinct from poor scores.

## Recommended information architecture

```text
Question quality history
  Aggregate trend, one lane per question
  Select a run to inspect it

Selected question: Noul · “Is this a sandwich?”
  Run-by-case matrix
  Rows = cases; columns = comparable runs
  Color = expected-answer probability; mark = decision pass/fail

Selected run compared with previous comparable run
  Improved / regressed / unchanged / errors
  Exact case deltas and trace links

Resources
  Cost | input tokens | output tokens | total tokens | summed latency
```

This is not one magical graph. It is a coordinated overview, matrix, and
paired inspector, each answering a different question without pretending that
an aggregate score establishes what happened in every case.

## Patterns not to copy directly

- Evalite's single average across heterogeneous scorers.
- A pass-rate-only line, which hides probability movement inside the same
  threshold outcome.
- A wide side-by-side output table for every historical run.
- A red/green-only heatmap with no exact values or accessible state.
- A cost/latency Pareto plot as the default quality history.
- A production-traffic time series presented as though it were a controlled
  comparison of fixed cases.
