import { resultsPath } from "./workbench-location.js";
import * as Plot from "@observablehq/plot";
import type { RunHistoryPresentation } from "./run-history-presentation.js";
import type { RunSummary } from "./types.js";
import { measuredResource, type ResourceMetric } from "./run-resources.js";
export type { ResourceMetric } from "./run-resources.js";

interface ResourceDatum {
  run: RunSummary;
  runId: string;
  index: number;
  value: number;
  segment: string;
  label: string;
}

function resourceLabel(metric: ResourceMetric) {
  switch (metric) {
    case "cost":
      return "Estimated cost";
    case "inputTokens":
      return "Input tokens";
    case "outputTokens":
      return "Output tokens";
    case "totalTokens":
      return "Total tokens";
    case "latencyMs":
      return "Summed request latency";
  }
}

function formatResource(metric: ResourceMetric, value: number) {
  if (metric === "cost") return `$${value.toFixed(6)}`;
  if (metric === "latencyMs") return `${(value / 1000).toFixed(2)}s`;
  return value.toLocaleString();
}

function decorateLinks(container: HTMLElement, runs: Map<string, RunSummary>) {
  for (const link of container.querySelectorAll<SVGAElement>("a")) {
    const href =
      link.getAttribute("href") ??
      link.getAttributeNS("http://www.w3.org/1999/xlink", "href") ??
      link.href?.baseVal ??
      "";
    const id = new URL(href, location.href).searchParams.get("run");
    const run = id ? runs.get(id) : undefined;
    if (!run) continue;
    link.dataset.historyRun = id!;
    link.setAttribute(
      "aria-label",
      link.querySelector("title")?.textContent ??
        `Select run from ${new Date(run.createdAt).toLocaleString()}`,
    );
  }
}

export interface RunHistoryChartOptions {
  overview?: HTMLElement;
  quality?: HTMLElement;
  status: HTMLElement;
  resources: HTMLElement;
  presentation: RunHistoryPresentation;
  selectedId?: string;
  selectedQuestionId?: string;
  evaluationId: string;
  resourceMetric: ResourceMetric;
  onSelect: (
    runId: string,
    source: "overview" | "quality" | "status" | "resources",
    ariaLabel: string,
  ) => void;
}

/** Owns Plot rendering and resize behavior; application selection stays outside. */
export function mountRunHistoryCharts(options: RunHistoryChartOptions) {
  const { runs, overview, selected, markers, segments, statusRows, showBest } =
    options.presentation;
  const byId = new Map(runs.map((run) => [run.id, run]));
  const runTick = (value: number) => {
    const run = runs[value - 1];
    return run ? `#${options.presentation.numberFor(run.id)}` : "";
  };
  const render = () => {
    const activeLink = (
      document.activeElement as Element | null
    )?.closest<SVGAElement>("a[data-history-run]");
    const activeContainer = activeLink?.closest<HTMLElement>(
      "#question-overview-chart, #quality-history-chart, #status-history-chart, #resource-history-chart",
    );
    const activeLabel = activeLink?.getAttribute("aria-label");
    const width = Math.max(
      620,
      options.overview?.clientWidth ||
        options.quality?.clientWidth ||
        options.resources.clientWidth ||
        620,
    );
    const href = (runId: string) => {
      const questions = byId.get(runId)?.questions;
      const selected =
        questions?.findIndex((q) => q.id === options.selectedQuestionId) ?? -1;
      return resultsPath(
        options.evaluationId,
        runId,
        selected > 0 ? options.selectedQuestionId : undefined,
      );
    };
    const qualityPlot = (
      container: HTMLElement | undefined,
      data: RunHistoryPresentation["overview"],
    ) => {
      if (!container) return;
      const complete = data.rows.filter((row) => !row.partial);
      const selected = data.rows.filter(
        (row) => row.runId === options.selectedId,
      );
      const plot = Plot.plot({
        width,
        height: Math.max(230, data.lanes.length * 148 + 60),
        marginTop: 22,
        marginRight: 28,
        marginBottom: 42,
        marginLeft: 54,
        style: { fontFamily: "Inter, sans-serif", fontSize: "12px" },
        x: {
          domain: [1, Math.max(1, runs.length)],
          label: "Saved run →",
          ticks: Math.min(10, runs.length),
          tickFormat: runTick,
        },
        y: {
          domain: [0, 1],
          label: null,
          grid: true,
          insetTop: 22,
          insetBottom: 4,
          ticks: 3,
          tickFormat: (value) => `${Math.round(Number(value) * 100)}%`,
        },
        fy: {
          axis: null,
          domain: data.lanes.map((lane) => lane.key),
          label: null,
          padding: 0.22,
        },
        marks: [
          ...markers.map((marker) =>
            Plot.ruleX([marker], {
              x: "index",
              stroke: marker.dataset ? "#3155bf" : "#b8b8b8",
              strokeDasharray: marker.dataset ? "5,4" : "2,4",
              strokeWidth: marker.dataset ? 1.5 : 1,
              title: "label",
            }),
          ),
          Plot.lineY(complete, {
            x: "index",
            y: "value",
            fy: "lane",
            z: "segment",
            stroke: "#525252",
            strokeWidth: 1.75,
          }),
          Plot.dot(data.rows, {
            x: "index",
            y: "value",
            fy: "lane",
            fill: (row) => (row.partial ? "#a46711" : "#ffffff"),
            stroke: (row) => (row.partial ? "#a46711" : "#404040"),
            strokeWidth: 1.5,
            r: 4,
            href: (row) => href(row.runId),
            title: "label",
          }),
          Plot.dot(
            data.rows.filter((row) => showBest && row.best),
            {
              x: "index",
              y: "value",
              fy: "lane",
              fill: "none",
              stroke: "#3155bf",
              strokeWidth: 2,
              r: 7,
              title: (row) => `Best observed · ${row.label}`,
              pointerEvents: "none",
            },
          ),
          Plot.dot(selected, {
            x: "index",
            y: "value",
            fy: "lane",
            fill: "#171717",
            stroke: "#ffffff",
            strokeWidth: 2,
            r: 6,
            title: "label",
            pointerEvents: "none",
          }),
          Plot.text(data.lanes, {
            fy: "key",
            text: "label",
            frameAnchor: "top-left",
            dx: 4,
            dy: 4,
            fontWeight: 600,
            fill: "#404040",
          }),
          Plot.tip(
            data.rows,
            Plot.pointerX({
              x: "index",
              y: "value",
              fy: "lane",
              title: "label",
            }),
          ),
        ],
      });
      container.replaceChildren(plot);
    };
    qualityPlot(options.overview, overview);
    qualityPlot(options.quality, selected);

    const status = Plot.plot({
      width,
      height: 54,
      marginTop: 8,
      marginRight: 28,
      marginBottom: 8,
      marginLeft: 54,
      style: { fontFamily: "Inter, sans-serif", fontSize: "12px" },
      x: { domain: [1, Math.max(1, runs.length)], axis: null },
      y: { domain: [-1, 1], axis: null },
      marks: [
        Plot.ruleY([0], { stroke: "#e5e5e5" }),
        ...markers.map((marker) =>
          Plot.ruleX([marker], {
            x: "index",
            stroke: marker.dataset ? "#3155bf" : "#b8b8b8",
            strokeDasharray: marker.dataset ? "5,4" : "2,4",
            title: "label",
          }),
        ),
        Plot.dot(statusRows, {
          x: "index",
          y: "value",
          fill: (row) =>
            row.run.outcome === "failed"
              ? "#9b3028"
              : row.run.outcome === "partial"
                ? "#a46711"
                : row.run.outcome === "running"
                  ? "#3155bf"
                  : "#737373",
          r: (row) => (row.run.outcome === "complete" ? 2.5 : 5),
          href: (row) => href(row.runId),
          title: "label",
        }),
      ],
    });
    options.status.replaceChildren(status);

    let gap = 0;
    const resourceRows: ResourceDatum[] =
      options.presentation.tableRows.flatMap(({ run, index, resources }) => {
        const value = measuredResource(resources, options.resourceMetric);
        // Do not join two measured points across a Run with missing usage.
        if (value === null) gap++;
        return value === null
          ? []
          : [
              {
                run,
                runId: run.id,
                index,
                value,
                segment: `${segments[run.id]}-${gap}`,
                label: `${resourceLabel(options.resourceMetric)}: ${formatResource(options.resourceMetric, value)} · run ${options.presentation.numberFor(run.id)} · ${new Date(run.createdAt).toLocaleString()}`,
              },
            ];
      });
    const resource = Plot.plot({
      width,
      height: 190,
      marginTop: 18,
      marginRight: 28,
      marginBottom: 42,
      marginLeft: 86,
      style: { fontFamily: "Inter, sans-serif", fontSize: "12px" },
      x: {
        domain: [1, Math.max(1, runs.length)],
        label: "Saved run →",
        ticks: Math.min(10, runs.length),
        tickFormat: runTick,
      },
      y: {
        label: resourceLabel(options.resourceMetric),
        grid: true,
        tickFormat: (value) =>
          formatResource(options.resourceMetric, Number(value)),
      },
      marks: [
        Plot.lineY(resourceRows, {
          x: "index",
          y: "value",
          z: "segment",
          stroke: "#3155bf",
          strokeWidth: 1.75,
        }),
        Plot.dot(resourceRows, {
          x: "index",
          y: "value",
          fill: (row) =>
            row.runId === options.selectedId ? "#3155bf" : "#ffffff",
          stroke: "#3155bf",
          strokeWidth: 1.5,
          r: (row) => (row.runId === options.selectedId ? 6 : 4),
          href: (row) => href(row.runId),
          title: "label",
        }),
        Plot.tip(
          resourceRows,
          Plot.pointerX({ x: "index", y: "value", title: "label" }),
        ),
      ],
    });
    options.resources.replaceChildren(resource);
    if (options.overview) decorateLinks(options.overview, byId);
    if (options.quality) decorateLinks(options.quality, byId);
    decorateLinks(options.status, byId);
    decorateLinks(options.resources, byId);
    if (activeContainer && activeLabel)
      activeContainer
        .querySelector<SVGAElement>(
          `a[aria-label="${CSS.escape(activeLabel)}"]`,
        )
        ?.focus({ preventScroll: true });
  };
  const click = (event: Event) => {
    const link = (event.target as Element).closest<SVGAElement>("a");
    if (!link) return;
    const runId =
      link.dataset.historyRun ??
      new URL(
        link.getAttribute("href") ?? link.href?.baseVal ?? "",
        location.href,
      ).searchParams.get("run");
    if (!runId) return;
    event.preventDefault();
    const source = options.overview?.contains(link)
      ? "overview"
      : options.quality?.contains(link)
        ? "quality"
        : options.status.contains(link)
          ? "status"
          : "resources";
    options.onSelect(runId, source, link.getAttribute("aria-label") ?? "");
  };
  options.overview?.addEventListener("click", click);
  options.quality?.addEventListener("click", click);
  options.status.addEventListener("click", click);
  options.resources.addEventListener("click", click);
  render();
  const observer = new ResizeObserver(() => render());
  observer.observe(options.overview ?? options.quality ?? options.resources);
  return () => {
    observer.disconnect();
    options.overview?.removeEventListener("click", click);
    options.quality?.removeEventListener("click", click);
    options.status.removeEventListener("click", click);
    options.resources.removeEventListener("click", click);
  };
}
