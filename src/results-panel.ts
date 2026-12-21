import { notify } from "./workbench-presentation.js";
import type { EvaluationDocument } from "./workspace.js";
import {
  linkedTrace,
  ResultsView,
  type ResultsIntent,
} from "./results-view.js";
import { RequestTrace } from "./request-trace.js";
import { animate } from "motion";
import { mountRunHistoryCharts } from "./run-history-chart.js";
import { readTrace } from "./api.js";
import { questionResults } from "./questions.js";
import { resultsFocusTarget } from "./results-workspace.js";
import {
  presentResults,
  historyQuestion,
  traceMarkup,
} from "./results-markup.js";
import type { ResourceMetric } from "./run-resources.js";
import type { RunHistoryPresentation } from "./run-history-presentation.js";
import type {
  RunHistoryWorkflow,
  RunHistorySnapshot,
} from "./run-history-workflow.js";
import type { WorkbenchLocation } from "./workbench-location.js";
import type { Disclosures } from "./disclosures.js";
import type { WorkbenchNavigation } from "./workbench-refresh.js";

interface Host {
  root: HTMLElement;
  runHistory: RunHistoryWorkflow;
  address: WorkbenchLocation;
  disclosures: Disclosures;
  navigation: WorkbenchNavigation;
  activeEvaluation(): string | null;
  render(): void;
}

/** One Results panel per workbench. A redraw replaces the DOM while selection,
 * pending reads, focus and scroll position survive for the next mount. */
export function createResultsPanel({
  root,
  runHistory,
  address,
  disclosures,
  navigation,
  activeEvaluation,
  render,
}: Host) {
  let resourceMetric: ResourceMetric = "cost";
  let disposeHistoryCharts: (() => void) | null = null;
  const resultsView = new ResultsView(renderBackgroundUpdate);
  // A later keyboard move takes precedence over the original selection.
  function trackFocus(event: FocusEvent) {
    const control = event.target;
    if (!(control instanceof Element)) return;
    resultsView.focusMoved(resultsFocusTarget(control));
  }
  root.addEventListener("focusin", trackFocus);
  const requestTrace = new RequestTrace(readTrace, updateTrace);
  let comparisonHistoryOpen = false;
  const historySnapshot = () => runHistory.snapshot();
  function updateTrace() {
    const history = historySnapshot();
    const trace = requestTrace.sync(history);
    const container = root.querySelector<HTMLElement>("#trace");
    if (container && history.run)
      container.innerHTML = traceMarkup(
        trace,
        questionResults(history.run, history.selectedQuestionId),
      );
  }
  let diagnosisAnimations: ReturnType<typeof animate>[] = [];
  let diagnosisRenderPending = false;
  function renderBackgroundUpdate() {
    if (diagnosisAnimations.length) {
      diagnosisRenderPending = true;
      return;
    }
    disclosures.backgroundUpdate();
  }
  const unsubscribe = runHistory.subscribe((snapshot) => {
    queueMicrotask(() => {
      if (
        !snapshot.evaluationId ||
        snapshot !== historySnapshot() ||
        snapshot.evaluationId !== activeEvaluation()
      )
        return;
      resultsView.changed();
    });
  });
  function renderDiagnosisChange(shouldAnimate: boolean) {
    const previousContentTop = document
      .querySelector<HTMLElement>(".history-after-diagnosis")
      ?.getBoundingClientRect().top;
    diagnosisAnimations.forEach((animation) => animation.stop());
    diagnosisAnimations = [];
    diagnosisRenderPending = false;
    render();
    if (
      !shouldAnimate ||
      matchMedia("(prefers-reduced-motion: reduce)").matches
    )
      return;
    const diagnosis = root.querySelector<HTMLElement>("#case-diagnosis");
    const followingContent = root.querySelector<HTMLElement>(
      ".history-after-diagnosis",
    );
    if (!diagnosis || !followingContent || previousContentTop === undefined)
      return;
    const contentOffset =
      previousContentTop - followingContent.getBoundingClientRect().top;
    const animations = [
      animate(
        diagnosis,
        {
          opacity: [0.42, 1],
          clipPath: ["inset(0 0 18% 0)", "inset(0 0 0 0)"],
          transform: ["translateY(-10px)", "translateY(0)"],
        },
        { duration: 0.32, ease: [0.16, 1, 0.3, 1] },
      ),
    ];
    // Moving the following stack through a tall diagnosis causes visible overlap
    // on narrow screens. Keep the diagnosis motion, but let mobile layout settle.
    if (!matchMedia("(max-width: 760px)").matches)
      animations.push(
        animate(
          followingContent,
          {
            opacity: [0, 1],
            transform: [`translateY(${contentOffset}px)`, "translateY(0px)"],
          },
          { duration: 0.32, ease: [0.16, 1, 0.3, 1] },
        ),
      );
    diagnosisAnimations = animations;
    void Promise.allSettled(
      animations.map((animation) => animation.finished),
    ).then(() => {
      if (diagnosisAnimations !== animations) return;
      diagnosisAnimations = [];
      if (diagnosisRenderPending) {
        diagnosisRenderPending = false;
        resultsView.changed();
      }
    });
  }
  async function selectResults(
    intent: ResultsIntent,
    animateDiagnosis = false,
    restoreFocus: string | null = null,
  ) {
    disclosures.cancelNavigation();
    navigation.cancel();
    const id = activeEvaluation();
    if (!id) return false;
    try {
      const change = await resultsView.select(
        runHistory,
        requestTrace,
        intent,
        restoreFocus,
      );
      if (!change || id !== activeEvaluation()) return false;
      if (change.path) address.commit(change.path, change.push);
      if (change.inspect === "noul") comparisonHistoryOpen = true;
      if (change.traceOnly) updateTrace();
      else renderDiagnosisChange(animateDiagnosis);
      if (change.inspect || change.reveal)
        focusInspectedAnswer(change.inspect === "noul");
      return true;
    } catch (error) {
      if (id === activeEvaluation()) notify((error as Error).message, true);
      return false;
    }
  }
  function focusInspectedAnswer(noul: boolean) {
    if (noul) {
      const diagnosis = root.querySelector<HTMLElement>("#case-diagnosis");
      if (!diagnosis) return;
      diagnosis.scrollIntoView({ block: "start" });
      diagnosis.tabIndex = -1;
      diagnosis.focus({ preventScroll: true });
      return;
    }
    const details = root.querySelector<HTMLDetailsElement>("#focused-result");
    if (!details) return;
    details.open = true;
    details.scrollIntoView({ block: "start" });
    details.querySelector("summary")?.focus();
  }
  function selectNoulCase(
    runId: string,
    caseId: string,
    animateDiagnosis = true,
  ) {
    if (historyQuestion(historySnapshot())?.type === "noul")
      return selectResults(
        { type: "select-case", runId, caseId },
        animateDiagnosis,
      );
  }
  function mountHistorySurface(presentation: RunHistoryPresentation) {
    const evaluationId = activeEvaluation();
    if (!evaluationId) return;
    const overview = root.querySelector<HTMLElement>(
      "#question-overview-chart",
    );
    const quality = root.querySelector<HTMLElement>("#quality-history-chart");
    const status = root.querySelector<HTMLElement>("#status-history-chart");
    const resources = root.querySelector<HTMLElement>(
      "#resource-history-chart",
    );
    const history = historySnapshot();
    if (status && resources && presentation.runs.length)
      disposeHistoryCharts = mountRunHistoryCharts({
        overview: overview ?? undefined,
        quality: quality ?? undefined,
        status,
        resources,
        presentation,
        selectedId: history.run?.id,
        selectedQuestionId: history.selectedQuestionId,
        evaluationId,
        resourceMetric,
        onSelect: (runId, source, ariaLabel) =>
          void selectResults(
            { type: "select-run", runId },
            false,
            `#${
              {
                overview: "question-overview-chart",
                quality: "quality-history-chart",
                status: "status-history-chart",
                resources: "resource-history-chart",
              }[source]
            } a[aria-label="${CSS.escape(ariaLabel)}"]`,
          ),
      });
  }

  function restoreResultsPosition() {
    const history = historySnapshot();
    const qualityScroll = root.querySelector<HTMLElement>(".noul-grid-scroll");
    const { left, selector } = resultsView.restore(history);
    if (qualityScroll) qualityScroll.scrollLeft = left;
    if (!selector && comparisonHistoryOpen && history.selectedCase) {
      const target = root.querySelector<HTMLButtonElement>(
        `[data-quality-run="${CSS.escape(history.selectedCase.runId)}"][data-quality-case="${CSS.escape(history.selectedCase.caseId)}"]`,
      );
      if (target && document.activeElement === document.body)
        target.focus({ preventScroll: true });
    }
    if (selector) {
      const target = root.querySelector<HTMLElement>(selector);
      const control = target?.matches(".history-pagination button:disabled")
        ? root.querySelector<HTMLElement>(".history-pagination button:enabled")
        : target;
      control?.focus({ preventScroll: true });
    }
  }

  function bindHistoryControls() {
    // Retrying a Run replays the selection that requested it, including focus
    // and URL changes. Other retries only refresh their own evidence.
    for (const target of ["history", "noul-quality", "baseline"] as const) {
      root.querySelector("#retry-" + target)?.addEventListener("click", () => {
        void runHistory.send({ type: "retry", target });
      });
    }
    root.querySelector("#retry-run")?.addEventListener("click", () => {
      void selectResults({ type: "retry", target: "run" });
    });
    const metric = root.querySelector<HTMLSelectElement>("#resource-metric");
    if (metric)
      metric.onchange = () => {
        resourceMetric = metric.value as ResourceMetric;
        render();
      };
    for (const picker of root.querySelectorAll<HTMLSelectElement>(
      "#history-run-picker, #all-results-run",
    )) {
      picker.onchange = () =>
        void selectResults(
          { type: "select-run", runId: picker.value },
          false,
          "#" + picker.id,
        );
    }
    for (const picker of root.querySelectorAll<HTMLSelectElement>(
      "#history-question, #result-question",
    )) {
      picker.onchange = () =>
        void selectResults(
          { type: "select-question", questionId: picker.value },
          false,
          "#" + picker.id,
        );
    }
    for (const button of root.querySelectorAll<HTMLElement>(
      "[data-history-run]",
    )) {
      button.onclick = () =>
        void selectResults(
          { type: "select-run", runId: button.dataset.historyRun! },
          false,
          resultsFocusTarget(button),
        );
    }
    for (const button of root.querySelectorAll<HTMLButtonElement>(
      "[data-quality-run][data-quality-case], [data-quality-nav-run][data-quality-nav-case]",
    )) {
      const { qualityRun, qualityCase, qualityNavRun, qualityNavCase } =
        button.dataset;
      button.onclick = (event) =>
        void selectNoulCase(
          qualityRun ?? qualityNavRun!,
          qualityCase ?? qualityNavCase!,
          event.detail > 0,
        );
    }
  }
  function bindGridControls() {
    root
      .querySelectorAll<HTMLButtonElement>("[data-results-view]")
      .forEach((button) => {
        button.onclick = () => {
          void selectResults(
            {
              type: "show-grid",
              visible: button.dataset.resultsView === "history",
            },
            false,
            resultsFocusTarget(button),
          );
        };
      });
    for (const [id, direction] of [
      ["history-newer", -1],
      ["history-older", 1],
    ] as const) {
      root
        .querySelector<HTMLButtonElement>(`#${id}`)
        ?.addEventListener("click", () => {
          void selectResults({ type: "page-grid", direction }, false, `#${id}`);
        });
    }
    root
      .querySelectorAll<HTMLButtonElement>("[data-history-retry]")
      .forEach((button) => {
        button.onclick = () => {
          runHistory.grid.retry(button.dataset.historyRetry!);
          render();
        };
      });
    root
      .querySelectorAll<HTMLButtonElement>("[data-answer-run]")
      .forEach((button) => {
        button.onclick = async () => {
          const { answerRun, answerQuestion, answerCase } = button.dataset;
          await selectResults(
            answerQuestion && answerCase
              ? {
                  type: "inspect-answer",
                  runId: answerRun!,
                  questionId: answerQuestion,
                  caseId: answerCase,
                }
              : { type: "select-run", runId: answerRun!, view: "run" },
          );
        };
      });
  }

  function bindInspection(
    history: RunHistorySnapshot,
    resultRows: ReturnType<typeof questionResults>,
  ) {
    const { run, selectedQuestionId: resultQuestionId } = history;
    root.querySelectorAll<HTMLButtonElement>("[data-result-case]").forEach(
      (button) =>
        (button.onclick = async () => {
          if (!run) return;
          const scrollY = window.scrollY;
          if (
            !(await selectResults({
              type: "select-case",
              runId: run.id,
              caseId: button.dataset.resultCase!,
            }))
          )
            return;
          requestAnimationFrame(() => {
            window.scrollTo({ top: scrollY });
            root
              .querySelector<HTMLButtonElement>(
                `[data-result-case="${CSS.escape(button.dataset.resultCase!)}"]`,
              )
              ?.focus({ preventScroll: true });
          });
        }),
    );
    const link = root.querySelector<HTMLAnchorElement>("a[data-trace-link]");
    if (link)
      link.onclick = (event) => {
        if (
          event.defaultPrevented ||
          event.button !== 0 ||
          event.altKey ||
          event.ctrlKey ||
          event.metaKey ||
          event.shiftKey ||
          link.target ||
          link.hasAttribute("download")
        )
          return;
        const intent = linkedTrace(link, historySnapshot());
        if (!intent) return;
        event.preventDefault();
        void selectResults(intent);
      };
    root.querySelectorAll<HTMLElement>("[data-trace]").forEach((el) => {
      el.onclick = () => {
        const row = resultRows[Number(el.dataset.trace)];
        if (row && run)
          void selectResults({
            type: "open-trace",
            runId: run.id,
            questionId: resultQuestionId,
            caseId: row.case.id,
          });
      };
    });
  }

  function mount(openLinkedTrace: boolean, hasCases: boolean) {
    const history = historySnapshot();
    const { run } = history;
    const trace = requestTrace.sync(history);
    const { html, historyPresentation, resultRows } = presentResults(history, {
      grid: runHistory.grid.snapshot(),
      trace,
      resultsView,
      hasCases,
      resourceMetric,
      comparisonHistoryOpen,
    });
    root.querySelector<HTMLElement>(".results")!.innerHTML = html;
    const answerGridPosition = resultsView.panelPosition;
    for (const input of root.querySelectorAll<HTMLDetailsElement>(
      "[data-shared-case]",
    ))
      input.open = answerGridPosition.openInputs.has(input.dataset.sharedCase!);
    const technical = root.querySelector<HTMLDetailsElement>(
      ".run-technical-details",
    );
    if (technical) technical.open = answerGridPosition.technicalOpen;
    const focusedResult =
      root.querySelector<HTMLDetailsElement>("#focused-result");
    if (focusedResult)
      focusedResult.open =
        !run || answerGridPosition.focusedOpen || (openLinkedTrace && !!trace);
    const nextGrid = root.querySelector<HTMLElement>(".answer-history-scroll");
    if (nextGrid) {
      nextGrid.scrollLeft = answerGridPosition.left;
      nextGrid.scrollTop = answerGridPosition.top;
    }

    bindGridControls();
    bindHistoryControls();
    bindInspection(history, resultRows);
    const comparisonHistory = root.querySelector<HTMLDetailsElement>(
      ".comparison-history",
    )!;

    const syncHistory = () => {
      if (!comparisonHistory.isConnected) return;
      comparisonHistoryOpen = comparisonHistory.open;
      if (comparisonHistoryOpen) {
        if (!disposeHistoryCharts) {
          mountHistorySurface(historyPresentation);
          restoreResultsPosition();
        }
      } else {
        disposeHistoryCharts?.();
        disposeHistoryCharts = null;
      }
    };
    comparisonHistory.addEventListener("toggle", syncHistory);
    syncHistory();
    if (!comparisonHistoryOpen) restoreResultsPosition();
  }
  function beforeRender() {
    const outgoing = root.querySelector<HTMLDetailsElement>("#focused-result");
    const answerGridScroll = root.querySelector<HTMLElement>(
      ".answer-history-scroll",
    );
    const currentQualityScroll =
      root.querySelector<HTMLElement>(".noul-grid-scroll");
    resultsView.beforeRender(
      historySnapshot(),
      currentQualityScroll?.clientWidth
        ? currentQualityScroll.scrollLeft
        : undefined,
      outgoing
        ? {
            focusedOpen: outgoing.open,
            historyOpen:
              root.querySelector<HTMLDetailsElement>(".history-data")?.open,
            openInputs: root.querySelector(".all-run-results")
              ? new Set(
                  Array.from(
                    root.querySelectorAll<HTMLElement>(
                      "[data-shared-case][open]",
                    ),
                    (input) => input.dataset.sharedCase!,
                  ),
                )
              : undefined,
            technicalOpen: outgoing.querySelector<HTMLDetailsElement>(
              ".run-technical-details",
            )?.open,
            left: answerGridScroll?.scrollLeft ?? 0,
            top: answerGridScroll?.scrollTop ?? 0,
          }
        : undefined,
    );
    disposeHistoryCharts?.();
    disposeHistoryCharts = null;
  }

  return {
    mount,
    beforeRender,
    changed: () => resultsView.changed(),
    cancelSelection: () => resultsView.navigate(),

    // Commit only after the page read wins. Switching tabs within one Jeval
    // suspends its history so returning can resume the same selection.
    pageChanged(
      page: EvaluationDocument | null,
      {
        previousEvaluation,
        questionId,
        traceCase,
        resumeSelection,
      }: {
        previousEvaluation: string | null;
        questionId: string | null;
        traceCase: string | null;
        resumeSelection: boolean;
      },
    ) {
      resultsView.navigate();
      const id = activeEvaluation();
      const sameEvaluation = page?.id === previousEvaluation;
      if (id && page) {
        runHistory.open({
          evaluationId: id,
          runs: page.runs,
          cursor: page.runCursor,
          run: page.selectedRun,
          selectedQuestionId: questionId,
          resumeSelection,
        });
      } else {
        void runHistory.send({ type: sameEvaluation ? "suspend" : "close" });
      }
      requestTrace.clear();
      const history = historySnapshot();
      if (
        id &&
        traceCase &&
        (!questionId || history.selectedQuestionId === questionId)
      )
        requestTrace.open(history, traceCase);
      if (!sameEvaluation) comparisonHistoryOpen = false;
    },
    dispose() {
      unsubscribe();
      root.removeEventListener("focusin", trackFocus);
      requestTrace.clear();
      disposeHistoryCharts?.();
      for (const animation of diagnosisAnimations) animation.stop();
      diagnosisAnimations = [];
    },
  };
}
