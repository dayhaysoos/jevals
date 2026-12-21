# Choice and Score result design patterns

Research date: 2026-09-20  
Scope: primary sources only (official product documentation, official design
systems, and official statistical-library guidance).

## Recommendation

Keep one shared results shell, but give each primitive a different diagnostic
center:

1. a one-sentence run interpretation;
2. three or four primitive-native summary measures;
3. a case table that puts the input, Jev's returned value, expected value, and
   outcome in one scan line;
4. a persistent case inspector with the complete distribution, rationale, and
   trace link; and
5. shared request resources in a separate section.

For **Choice**, the primary surface should be a review-first classification
table plus a compact label summary. For **Score**, it should be a review-first
ordered-distance table with a small expected-versus-returned scale in every
row. Neither needs a prominent run chart when the page is explaining one run.

This follows the clearest common pattern in eval products. Braintrust keeps a
row per complete trace and opens the input, output, expected value, scores,
explanations, timing, and tokens in details. Weights & Biases Weave's dataset
results similarly place input, expected output, actual output, latency, tokens,
and scores together, with row-level drill-down. Phoenix explicitly models an
evaluator as `(input, output, expected) -> score`. The useful unit is therefore
the **case exchange**, not an isolated correctness badge.
[Braintrust result interpretation](https://www.braintrust.dev/docs/evaluate/interpret-results),
[W&B Evaluation Playground results](https://docs.wandb.ai/weave/guides/tools/evaluation_playground),
[Phoenix evaluators](https://arize.com/docs/phoenix/datasets-and-experiments/how-to-experiments/using-evaluators)

## Choice: what deserves immediate prominence

### Top summary

Show:

- **Matched answer key:** `8 / 8` and `100%`;
- **Cases to review:** count of incorrect, errored, or low-separation cases;
- **Mean probability on the expected answer:** a plain-language measure of how
  much support Jev assigned to the authored answer; and
- **Multiclass Brier error:** a secondary, explicitly `lower is better`
  calibration/error measure.

The first sentence should interpret those numbers, for example:

> All 8 cases matched the answer key. Six were clear; two had competing
> answers worth reviewing.

Do not make Jev's separate `confidence` field a headline or default table
column. It does not answer “what value came back?” and is too easily mistaken
for correctness. Show it in the inspector under an **Additional model signal**
label only after the selected label and its probability distribution are clear.

Brier belongs in the summary because it evaluates the complete probability
prediction, whereas accuracy evaluates only the selected category.
Scikit-learn's metric guidance makes this distinction explicit: zero-one loss
(and therefore accuracy) evaluates categorical predictions, while Brier and log
loss evaluate multiclass probability predictions. It also warns that metric
choice must follow the decision being made.
[Scikit-learn metric selection](https://scikit-learn.org/stable/modules/model_evaluation.html#which-scoring-function-should-i-use)

### Primary case table

Use these columns:

| Input | Jev returned | Expected | Outcome |
| --- | --- | --- | --- |
| Readable case field(s), not only the case name | Human label and its probability; show the runner-up when close | Human expected label | Correct, incorrect, or error |

Example:

```text
Strong fundamentals, ideally with a degree…
Mixed or unclear · 55%       Preference · 41%
Expected: Mixed or unclear                         Correct · review
```

Sort by review value by default:

1. errors;
2. incorrect choices;
3. correct choices with the smallest top-two probability margin;
4. remaining correct choices.

The margin is a **review-order signal**, not another quality score. Label the
state in words such as `Close choice`; do not force users to infer it from a
yellow cell.

### Choice case inspector

Selecting a row should show:

- complete input/state;
- **Jev returned**: selected human-readable option;
- a horizontal bar for every option, sorted in the primitive's authored order;
- the expected option, visibly marked on the same distribution;
- a short diagnosis such as `Correct, but preference was only 14 points
  behind`;
- expected-answer rationale in a separately labeled section;
- the additional confidence field, if present;
- request error, if present; and
- `View request trace` and `Raw JSON` as deeper actions.

Keep the exact probabilities visible as text beside the bars. Carbon's chart
guidance says tooltips should repeat exact axis values and other relevant
details, while its accessibility guidance notes that a data table is necessary
when graphical marks cannot expose every value. Jevals should not make hover or
color the only way to recover a result.
[Carbon chart anatomy](https://carbondesignsystem.com/data-visualization/chart-anatomy/)

### Choice label summary

Below the headline, add a compact table before considering a chart:

| Expected label | Cases | Correct | Avg. support for expected |
| --- | ---: | ---: | ---: |

This immediately reveals that `100%` may cover a class represented by only one
case. If there are enough examples, an **Expected × Returned confusion matrix**
can become a secondary visualization. A confusion matrix's rows and columns
show which real category was predicted as which other category; normalization
can show ratios rather than raw counts. Per-class precision, recall, and support
are standard companions, but support must remain visible so tiny classes do not
look conclusive.
[Scikit-learn confusion matrix](https://scikit-learn.org/stable/modules/model_evaluation.html#confusion-matrix),
[Scikit-learn classification report](https://scikit-learn.org/stable/modules/generated/sklearn.metrics.classification_report.html)

For very small Jevals, prefer the label table over a large sparse confusion
matrix. It uses the screen for actual cases rather than mostly empty cells.

## Score: what deserves immediate prominence

Score is ordered. The most valuable facts are therefore distance and direction,
not whether two labels are exactly equal.

### Top summary

Show:

- **Within tolerance:** `6 / 8` and pass rate;
- **Mean absolute error:** `0.34 levels`, not merely `0.340`;
- **Direction of misses:** for example `1 scored too high · 1 too low`; and
- **Worst miss:** case name and distance, as a link into its inspector.

The interpretation should read like:

> Six of eight scores were within their allowed range. Jev was 0.34 rubric
> levels away on average; the two misses went in opposite directions.

Mean absolute error is directly interpretable as the average absolute distance
between predicted and expected values. It should retain the rubric-level unit
and `lower is better` label.
[Scikit-learn mean absolute error](https://scikit-learn.org/stable/modules/model_evaluation.html#mean-absolute-error)

### Primary case table with an inline ordered scale

Use:

| Input | Expected ↔ Jev returned | Distance | Outcome |
| --- | --- | ---: | --- |
| Readable case field(s) | Small ordered scale with expected marker, tolerance band, and returned marker | Signed and absolute level error | Within or outside tolerance |

The scale is a compact dumbbell/range display:

```text
0 Not present ── 1 Weak ── 2 Strong ── 3 Explicit
                    [ tolerance ]
                    E──────J
Expected 1.0 · Jev 1.7     +0.7 levels · Outside tolerance
```

Sort outside-tolerance cases first, then by largest absolute error. Keep the
signed difference (`+0.7`, scored too high) and absolute difference (`0.7
levels`) together: magnitude tells how wrong; direction tells how the judgment
was biased.

Use rubric descriptions as the dominant labels. A fractional value such as
`1.7` is meaningful only when the user can see it lies between `Weak` and
`Strong`. Do not display a bare number as though the scale were universal.

### Score case inspector

Selecting a case should show:

- full input/state;
- the ordered rubric from low to high;
- expected score and its tolerance band;
- returned fractional score on the same scale;
- a probability bar for each ordered level, kept in rubric order;
- a diagnosis such as `0.7 levels above expected; tolerance was ±0.5`;
- authored expected-answer rationale;
- additional confidence, trace, and raw JSON after the judgment; and
- explicit missing/error states rather than a zero.

An aggregate histogram of signed errors can be useful later when a run has many
cases, but it is secondary. The inline scale preserves case identity and makes
the actual returned value readable immediately.

## Shared interaction and layout

```text
Run interpretation
  Plain-language sentence + review count

Primitive-native summary
  Choice: matches | review cases | expected support | Brier
  Score: within tolerance | MAE in levels | high/low misses | worst miss

Case results
  Search/filter: All | Needs review | Incorrect/outside | Errors
  Readable input -> Jev returned -> Expected -> Outcome

Selected case inspector
  Full distribution/ordered scale -> rationale -> trace -> raw JSON

Shared request resources
  Cost | tokens | summed request latency
```

Braintrust supports list, grid, and summary layouts while retaining row detail;
W&B lets users choose metrics and page through the same input across models;
LangSmith allows numeric precision and color gradients per result column. Those
are useful precedents for linked summary/detail and restrained cell color, but
not reasons to replace exact values with a dashboard of charts.
[Braintrust table layouts](https://www.braintrust.dev/docs/evaluate/interpret-results),
[W&B comparison workflow](https://docs.wandb.ai/weave/guides/evaluation/evaluation_logger),
[LangSmith column display overrides](https://docs.langchain.com/langsmith/smith-api/experiment-view-overrides/create-new-experiment-view-override-configuration-for-a-dataset)

When a heat map is useful, use it only for a genuine matrix such as a Choice
confusion matrix or run-by-case history. Carbon recommends sequential color for
one-direction positive values and diverging color around a meaningful midpoint
for values that move in two directions. That maps cleanly to Score's signed
errors around zero, but not to unordered Choice labels.
[Carbon heat-map guidance](https://carbondesignsystem.com/data-visualization/spatial-charts/)

## What not to aggregate or imply

- Do not combine Noul, Choice, and Score into one quality number.
- Do not average Choice probabilities across different labels and call the
  result confidence.
- Do not hide class support behind overall Choice accuracy; accuracy can be
  misleading on imbalanced classes.
  [Google classification metrics](https://developers.google.com/machine-learning/crash-course/classification/accuracy-precision-recall)
- Do not treat a Score level as a percentage. It is a position on this
  primitive's authored rubric.
- Do not compare Score pass rates when tolerance, rubric levels, or cases
  changed; do not compare Choice metrics when option sets or cases changed.
- Do not compare runs from unrelated case sets. Braintrust likewise requires a
  stable comparison key to align the same examples and warns that mismatched
  inputs produce blank comparison rows.
  [Braintrust experiment comparison](https://www.braintrust.dev/docs/evaluate/compare-experiments)
- Do not put cost, tokens, or shared request latency inside a primitive quality
  score. Show them beside quality as tradeoffs.
- Do not call the expected answer ground truth or claim human review unless its
  provenance is actually stored.
- Do not let green `Correct` be the only visible result. Always show the value
  returned, the reference value, and the evidence behind the comparison.

## Recommended implementation order

1. Replace the generic Choice and Score result tables with the readable
   input/returned/expected/outcome rows.
2. Reuse the existing persistent inspector pattern for full probability and
   rubric detail.
3. Add the plain-language run interpretation and review-first ordering/filter.
4. Add Choice label summary and Score high/low/worst-miss summary.
5. Add a Choice confusion matrix only when case volume makes it informative;
   add Score signed-error distribution only when it provides more signal than
   the case rows.

This order fixes comprehension before adding visualization complexity.
