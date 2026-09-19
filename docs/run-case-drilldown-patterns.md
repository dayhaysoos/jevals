# Run-history case drill-down patterns

Research date: 2026-09-19  
Scope: primary sources only (official product documentation, design systems, and
W3C accessibility guidance).

## Recommendation

Use a **persistent, selection-driven inspector directly below the run-by-case
grid**. Clicking a cell should visibly select it and update the inspector in
place. Keep keyboard focus on the cell so a person can continue moving through
the grid and compare neighboring results quickly.

This is a better fit than a modal because investigating failures is exploratory:
the grid is the map, and the inspector explains the selected point without
temporarily disabling the map. A right-side drawer is a credible alternative,
but Jevals' matrix already needs horizontal space; a drawer either obscures run
columns or squeezes the grid.

Reserve a modal or dedicated trace view for the deeper provider request and
response. That is a distinct, attention-heavy task rather than the first layer
of diagnosis.

## Evidence from evaluation products

- **Braintrust:** selecting a dataset row and opening `Runs` in the persistent
  right panel shows that case's metrics across experiments. Braintrust frames
  this as a way to find consistently weak, failing, ambiguous, or high-variance
  cases. This is the closest direct precedent for `select case -> inspect its
longitudinal evidence without leaving the overview`.
  [Track dataset performance](https://www.braintrust.dev/docs/annotate/datasets/track-performance)
- **Arize Phoenix:** its experiment comparison exposes details in a slideover
  without leaving the experiment list, and subsequently added trace links from
  that slideover. This supports a layered flow: compact comparison evidence
  first, full trace second.
  [Experiment comparison slideover](https://arize.com/docs/phoenix/release-notes/09-2025/09-17-2025-experiment-compare-details-slideover-in-list-view),
  [trace links in comparison](https://arize.com/docs/phoenix/release-notes/10-2025/10-13-2025-view-traces-in-compare-experiments)
- **Phoenix's evaluation model:** evaluations answer whether an output was good;
  traces explain what happened during execution. Evaluation results live beside
  trace data, while the trace viewer provides the deeper prompt, reasoning,
  output, and timing evidence. Jevals should mirror that separation rather than
  placing raw trace payloads in the first drill-down.
  [Evaluation overview](https://arize.com/docs/phoenix/evaluation/llm-evals),
  [evaluation and trace workflow](https://arize.com/docs/phoenix/get-started/get-started-evaluations)
- **Weights & Biases Weave:** a table row opens a detail drawer with inputs,
  outputs, latency, and metadata; the user can then open the full trace. Its
  documentation also notes that moving into trace view does not preserve the
  prior scroll state, illustrating why trace navigation should be secondary to
  an in-context inspector.
  [Trace threads and detail drawer](https://docs.wandb.ai/weave/guides/tracking/threads)

## Three viable interaction approaches

### 1. Persistent panel below the grid — recommended

The panel occupies the full content width immediately after the matrix. One
cell is selected at a time; clicking another cell updates the same panel.

Strengths:

- preserves every run column and the matrix's horizontal comparison space;
- supports fast repeated exploration without opening and closing anything;
- gives long case inputs, expected-answer rationale, and distributions enough
  width; and
- naturally becomes a stacked section on narrow screens.

Tradeoff: the selected cell and inspector may not fit in the viewport together.
Counter this with a strong selected-cell outline, a compact sticky inspector
heading when useful, and previous/next controls. Do not force-scroll on every
selection; that would make neighboring-cell comparison frustrating.

MUI describes master-detail panels as a way to expose extended information
without navigating away from a grid, with controlled single-panel expansion,
keyboard activation, and lazy loading. Jevals should use that principle, but
not literal row expansion: its selection is a **case × run cell**, and expanding
an entire case row would make the selected run ambiguous.
[MUI X master-detail](https://mui.com/x/react-data-grid/master-detail/),
[AG Grid master-detail](https://www.ag-grid.com/javascript-data-grid/master-detail/)

### 2. Non-modal right-side drawer

Open a persistent inspector aligned with the selected cell's page. Keep the
cell selected while the drawer is open and allow other cells to remain
clickable so the drawer updates in place.

Strengths:

- details remain visible while scanning vertically;
- familiar in evaluation tools such as Braintrust and Phoenix; and
- clear spatial separation between overview and diagnosis.

Tradeoff: an overlay hides rightmost runs, while a layout-shifting drawer makes
an already-wide grid narrower. If chosen, overlay rather than resize, preserve
the grid's scroll position, and provide an obvious close control. On narrow
screens, adapt it to a bottom sheet or full detail page.

### 3. Modal dialog

Open a centered dialog for the selected case/run pair.

Strengths:

- strong focus for a complex raw trace;
- predictable single-task surface; and
- straightforward full-screen adaptation on mobile.

Tradeoff: a modal makes the grid inert and requires an open/close cycle for
every neighboring result. W3C requires moving focus into the dialog, trapping
`Tab` and `Shift+Tab`, supporting `Escape`, and restoring focus to the invoking
cell. Those behaviors are correct for an exclusive task, but they work against
rapid comparative exploration.
[WAI-ARIA modal dialog pattern](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/)

## Inspector information hierarchy

The first screenful should explain the miss without requiring metric expertise:

1. **Identity and verdict** — case name, run number/time, and a plain-language
   state such as `Miss` or `Near threshold`.
2. **Why it received that state** — for example, `Expected No; the model gave
No 54%; this run required at least 60% support.` This matters because a 54%
   expected-answer probability can still be a miss when the saved threshold is
   60%.
3. **Expected versus returned judgment** — authored expected answer and
   rationale beside the model's complete Noul probability (`Yes 46% / No 54%`),
   not merely the chosen label.
4. **Error contribution** — per-case Brier error, followed by a small expansion
   such as `(1 - 0.54)^2 = 0.212`. Label lower as better. Keep it subordinate to
   the plain-language diagnosis.
5. **Case evidence** — input/context for the case, with long values formatted
   for reading rather than shown as an undifferentiated JSON dump.
6. **Run context** — model, prompt/instruction version, criteria, saved
   threshold, and run timestamp. Highlight which of these changed relative to
   the nearest comparable run.
7. **Deeper actions** — `Open full case result` and `View request trace` when a
   trace exists. Load the trace only on demand.

The panel should also offer `Previous issue` and `Next issue` controls so the
user can review red/yellow cells without manually hunting through the matrix.
That is navigation over the current filtered cohort, not a new aggregate score.

## Keyboard and accessibility baseline

- A true interactive ARIA grid should use arrow keys for cell navigation and
  keep only one contained element in the page tab sequence. `Enter` or `Space`
  should select the focused cell. If Jevals retains a semantic HTML table with
  buttons, every button can remain in normal tab order, but it should not claim
  the richer `grid` interaction model unless arrow-key behavior is implemented.
  [WAI-ARIA grid pattern](https://www.w3.org/WAI/ARIA/apg/patterns/grid/)
- Expose selection programmatically (`aria-selected` on appropriate grid cells,
  or a clearly named pressed/selected button state) and visually with more than
  color.
- For the recommended in-page inspector, leave focus on the invoking cell when
  the inspector updates. Announce the new summary through a restrained live
  region, and provide a deliberate `Jump to details` control rather than moving
  focus automatically.
- Closing a drawer or modal must restore focus to the exact cell that opened it.
- Do not rely on hover-only tooltips. The same values must be available on
  keyboard focus and in persistent details.

## Proposed Jevals behavior

```text
Click 54% Miss
  -> cell gains selected outline
  -> persistent Case diagnosis panel updates below the grid

Case diagnosis
  Turkey wrap question · Run 7 · Miss
  Expected No · No support 54% · threshold 60%
  Brier contribution 0.212 (lower is better)

  Expected                 Model judgment
  No                       Yes 46% / No 54%
  Authored rationale       Decision: Yes at the saved threshold

  Case input/context
  Run context and relevant definition changes

  [Previous issue] [Next issue] [Open full result] [View request trace]
```

This keeps the first click explanatory and cheap. The user only enters the
heavy trace surface after deciding the model's output needs deeper inspection.
