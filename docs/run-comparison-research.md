# Run history and comparison research

Research date: 2026-09-18

## Question

How should Jevals help someone understand performance across a history of runs, especially when one Jeval contains Noul, Choice, and Score questions?

## Evalite

Matt Pocock's project is **Evalite**. Its public UI implements the longitudinal pattern directly:

- The evaluation page renders a History area chart when more than one historical evaluation exists. Clicking a point navigates to that historical evaluation by timestamp. [Evaluation route](https://github.com/mattpocock/evalite/blob/e18a793789400b9292f92465d1084344340aef9b/apps/evalite-ui/app/routes/eval.%24name.tsx#L380-L399)
- The chart plots run date on the horizontal axis and a score scaled to 0-100 on the vertical axis. Hovering exposes the date and score; the active point is clickable. [Line chart](https://github.com/mattpocock/evalite/blob/e18a793789400b9292f92465d1084344340aef9b/apps/evalite-ui/app/components/ui/line-chart.tsx)
- Evalite loads every completed or failed evaluation with the same name, orders them chronologically, and computes one `average_score` across all stored scores for all results in that evaluation. [Server history projection](https://github.com/mattpocock/evalite/blob/e18a793789400b9292f92465d1084344340aef9b/packages/evalite/src/server.ts#L286-L325)
- When a historical run is open, individual result scores are compared with the immediately preceding evaluation by matching the input and scorer name. [Result comparison](https://github.com/mattpocock/evalite/blob/e18a793789400b9292f92465d1084344340aef9b/apps/evalite-ui/app/routes/eval.%24name.tsx#L105-L132)
- Evalite later added repeated trials so nondeterministic evaluations can measure variance, with each trial stored separately. [Evalite changelog](https://github.com/mattpocock/evalite/blob/e18a793789400b9292f92465d1084344340aef9b/packages/evalite/CHANGELOG.md#L41-L47)

The chart-and-drill-down interaction is relevant to Jevals. Evalite's single averaged score is not: it mixes all scorer values and does not expose an equivalent of Jevals' dataset compatibility key.

## Broader evaluation practice

Several primary sources converge on the same structure:

1. **Use a many-run overview to find candidates, then drill into individual examples.** Braintrust's experiments table exposes aggregate score, errors, duration, tokens, and cost before a selected comparison shows which cases improved or regressed. [Braintrust analysis guide](https://www.braintrust.dev/foundations/how-to-analyze-your-eval-results)
2. **Hold the evaluation set constant before interpreting movement.** Phoenix defines experiments as versions run against the same inputs and evaluation criteria. [Phoenix experiments overview](https://arize.com/docs/phoenix/quickstart)
3. **Compare paired examples, not only aggregate averages.** NVIDIA NeMo classifies matched examples as improvements, regressions, or unchanged and uses paired statistical analysis because equal averages can hide offsetting flips. [NeMo run comparison](https://docs.nvidia.com/nemo/evaluator/nightly/tutorials/compare)
4. **Expose multiple metric dimensions rather than forcing one winner.** NeMo Studio can plot evaluations against cost, latency, or any evaluator score; users choose the axes. [NeMo Studio experiments](https://docs.nvidia.com/nemo-platform/documentation/studio/experiments)
5. **Treat combined scores as explicitly authored metrics, not an automatic convenience.** LangSmith describes composite metrics as deliberately weighted combinations, distinct from per-evaluator and summary metrics. [LangSmith evaluation types](https://docs.langchain.com/langsmith/evaluation-types)
6. **Keep configuration lineage connected to results.** MLflow links prompt versions to evaluation runs and exposes scorer-level changes, including cases where one scorer improves while another drops. [MLflow prompt evaluation](https://mlflow.org/docs/latest/genai/eval-monitor/running-evaluation/prompts/)

## Implications for Jevals

- The Runs page should become a longitudinal analysis surface, with all loaded runs visible together.
- Runs should be divided into comparable dataset cohorts. Lines must stop at a dataset change rather than visually connecting incomparable points.
- Mixed primitives should appear as separate question lanes or selectable series. There should be no synthesized score across questions.
- Primary quality measures can share a 0-100 scale without being combined: accuracy for Noul/Choice and within-tolerance pass rate for Score. Each question still needs its native secondary error measure: Brier or mean absolute error.
- The best marker should mean **best observed for this question and dataset cohort**, not best Jeval overall. With stochastic judgments and small case sets, the highest point is not necessarily a statistically reliable winner.
- Definition changes should appear as event annotations on the timeline. Dataset/answer-key changes are cohort boundaries; prompt, threshold, criteria wording, or model changes are comparable interventions when the dataset key remains stable.
- Cost, tokens, and latency belong in separate run-level trends because they cover the shared request rather than individual questions.
- Clicking a run point should select that historical run and populate an inspection panel. Pairwise differences can exist as a drill-down from two selected points, but should not define the primary experience.

## Recommended first concept

A shared horizontal run timeline with vertically stacked metric lanes:

1. One quality lane per question, using its primary metric.
2. One shared resources lane with a metric switcher for cost, tokens, and latency.
3. Dataset changes shown as breaks and labeled cohort boundaries.
4. Prompt/model/criteria changes shown as small event markers.
5. The highest eligible point in each question lane ringed and labeled `Best observed`.
6. A run inspector below the chart for definition changes, per-question metrics, changed cases, resources, and a link to full Results.

This preserves a collective view of all runs while keeping comparison claims scoped to compatible datasets and native primitive metrics.
