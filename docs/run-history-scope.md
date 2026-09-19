# Run history analysis scope

Status: approved and implemented
Branch: `feature/run-history-comparison`  
Research: [run-comparison-research.md](./run-comparison-research.md)

## Product decision

Run comparison in Jevals should be a longitudinal analysis workflow, not a
two-run picker. Results should show the complete saved history as a set
of aligned trends, let the user select any run, and explain that run relative
to the previous comparable run.

The Results page must never create a combined quality score across questions. Each
Noul, Choice, or Score question keeps its own metric lane and its own best
marker. Run-level resources remain separate from question-level quality.

## User job

A developer tuning a Jeval should be able to answer, in order:

1. Is each question getting better, worse, or moving unpredictably?
2. Which run was best for this question on this exact case set?
3. What changed near an improvement or regression?
4. Which individual cases flipped?
5. What happened to cost, tokens, and latency?

The initial view should make the first two answers visible without selecting
or configuring anything. Selecting a point should reveal the remaining
answers without navigating away.

## Results-page history design

### 1. History overview

- Plot runs from oldest to newest at equal horizontal intervals. Run order is
  the primary axis; the exact timestamp appears on focus, hover, and in the
  inspector.
- Render one vertically aligned quality lane per question.
- Label every lane with the saved question name, primitive, and native metric:
  accuracy for Noul and Choice; within-tolerance pass rate for Score.
- Keep the quality scale at 0–100% across these lanes, while making clear that
  the lanes are separate measures rather than a combined score.
- Draw a point for every run that has a usable metric for that question.
  Complete runs use the primary line treatment. Partial runs with a usable
  question metric remain visible but use an amber point and do not qualify as
  best. Failed or unmeasured runs appear only in the shared event/status track.
- Ring and label the highest eligible point as `Best observed`. Ranking reuses
  Jevals' existing native tie-break policy and is scoped to the question and
  exact `datasetKey`.

### 2. Comparability and change track

- Split every line whenever `datasetKey` changes. Never draw a segment across
  unrelated case sets, even if an earlier dataset later returns.
- Show a labeled case-set boundary in the shared track. A short cohort label
  may be derived for display, but the full hash remains an implementation
  detail.
- Mark changes to model, question instructions, criteria, threshold, rubric,
  option labels, question membership, or primitive type.
- Treat definition changes as annotations, not explanations of causality.
  The interface may say `Prompt changed`; it must not say the change caused an
  improvement.

### 3. Resource trend

- Add one shared resource lane beneath the quality lanes.
- Provide a compact selector for estimated cost, input tokens, output tokens,
  total tokens, and summed request latency.
- Break the resource line at dataset boundaries too, since total resources
  are not directly comparable when case sets differ.
- Label costs as estimates and keep run-level resources visibly separate from
  individual question metrics.

### 4. Selected-run inspector

Clicking or keyboard-selecting a point sets that run as the active run and
opens an inspector beneath the chart. The URL retains `?run=<id>` so the state
is reloadable and shareable within the local app.

The inspector contains:

- run status, timestamp, model, dataset cohort, and resource totals;
- per-question primary and secondary metrics;
- changes in model, prompts, criteria, thresholds, rubrics, and options;
- case outcomes classified as improved, regressed, unchanged, newly errored,
  or recovered; and
- an action to open the existing full Results view for request traces and
  detailed distributions.

The default baseline is the nearest earlier run with the same `datasetKey`.
If none exists, the inspector says that no comparable earlier run exists and
shows the selected run without deltas. Pairwise arbitrary selection is not
part of the first slice.

For Noul and Choice, a case improves when it moves from incorrect to correct
and regresses when it moves from correct to incorrect. For Score, improvement
and regression are based on movement in absolute error against the authored
expected score and tolerance. Error-state transitions remain distinct from
quality transitions.

## Data and architecture

### Charting

Add `@observablehq/plot` as the only chart dependency. It is ISC-licensed and
returns local SVG/HTML elements. Keep chart construction in a focused browser
module rather than expanding the existing HTML template in `client.ts`.

The browser owns selection, URL state, focus, and the inspector. Observable
Plot owns scales and marks; it does not become an application state layer.

### Summary projection

Keep immutable run snapshots unchanged. Bump the derived summary projection
version and add only the metadata required by the history surface:

- stable per-question definition fingerprints;
- enough component fingerprints to distinguish instructions, criteria,
  threshold/rubric/options, membership, and type changes; and
- an explicit chronological position or sequence value for plotting.

The client can derive adjacent change markers after it has the complete
ordered summary list. Human-readable definition diffs should be computed only
after selecting a run by loading the selected and baseline trace-free
`RunView` records.

### History loading

- Reuse `/api/evaluations/:id/runs` and its bounded cursor pagination.
- Results should automatically continue fetching lightweight summary
  pages until history is complete, without fetching raw request or response
  traces.
- Preserve cancellation and navigation ownership so late pages cannot enter a
  different evaluation.
- Show the first chart as soon as the initial page arrives, then extend it as
  older pages load. Announce loading and completion through the existing
  status pattern.
- Results progressively renders the initial compact page, then automatically
  loads the remaining trace-free summary pages for the complete history view.

### Comparison logic

Create a pure comparison module that accepts two trace-free run views and
returns:

- comparability and the reason when comparison is refused;
- definition changes;
- per-question metric deltas using native primitive semantics;
- per-case transition groups; and
- resource deltas.

Do not place this logic in the chart or DOM renderer. Reuse the existing
`datasetKey`, `metrics`, `questionMetrics`, `runOutcome`, and ranking policy so
the graph, inspector, API, and current best labels cannot disagree.

## Work packages

1. **History contracts and projection** — extend `RunSummary`, version and
   backfill the derived summary projection, and cover historical snapshots.
2. **Full summary loading** — add Results-page paginated loading state with
   navigation cancellation and progressive rendering.
3. **Pure run comparison** — implement compatible-baseline selection,
   definition diffs, metric deltas, and case transitions with unit tests for
   Noul, Choice, Score, mixed suites, partial runs, and changed datasets.
4. **History visualization** — add Observable Plot and render quality lanes,
   cohort breaks, status/change markers, best-observed points, and the resource
   lane.
5. **Inspector integration** — connect point selection, URL state, trace-free
   baseline loading, delta summaries, case groups, and the Results link.
6. **Accessibility and responsive verification** — keyboard point selection,
   non-chart textual equivalents, focus restoration, narrow layouts, reduced
   motion, loading/error/empty states, and browser acceptance coverage.

These packages should land in order because each establishes a testable seam
for the next. The comparison module and history contracts should be reviewed
before visual implementation begins.

## Acceptance criteria

- Zero runs explains what will appear after the first run; one run renders a
  point and inspector without implying a trend.
- Twenty mixed-primitive runs render as aligned Noul, Choice, and Score lanes
  with no synthesized overall score.
- At least 200 summaries load through bounded pages without loading traces or
  freezing navigation.
- Dataset changes create visible line breaks and prevent improvement,
  regression, delta, or best claims across unrelated case sets.
- Every `Best observed` marker agrees with the existing ranking policy and
  excludes incomplete runs.
- Selecting a run works with pointer and keyboard, updates the URL, and shows
  the previous comparable baseline or an explicit no-baseline state.
- Case transitions and metric deltas are correct for all three primitives,
  including mixed Jevals and error recovery/regression.
- Prompt, criteria, model, threshold, rubric, option, membership, and type
  changes are detectable without loading raw traces.
- Cost, tokens, and latency remain run-level measures and are never attributed
  to an individual question.
- The chart has an equivalent textual summary and does not rely on color alone
  for status, selection, cohort, or best markers.
- Existing JSON exports and immutable historical snapshots remain byte-for-byte
  unaffected by projection backfills.

## Explicitly out of scope for the first slice

- A global or weighted score across questions.
- Comparison between different Jevals.
- Arbitrary two-run selection as the primary workflow.
- Statistical significance, confidence intervals, or repeated-trial variance.
- User-authored composite metrics.
- Editing definitions or cases from the history analysis surface.
- 3D, WebGL, or animated chart treatments.

## Approved baseline

The selected run is compared with **the nearest earlier run on the same exact
dataset**. Run history and selected-run details are consolidated in Results;
the former standalone Runs route redirects there.
