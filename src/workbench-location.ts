import type { RunHistorySnapshot } from "./run-history-workflow.js";

/** Keep existing run-only and legacy Runs links readable. */
export function readRoute(location: Pick<Location, "pathname" | "search">) {
  const match = location.pathname.match(
    /^\/evaluations\/([^/]+)(?:\/(results|cases|definition|runs))?$/,
  );
  const legacy = match?.[2] === "runs";
  const query = new URLSearchParams(location.search);
  return {
    legacy,
    id: match ? decodeURIComponent(match[1]) : null,
    tab: legacy ? "results" : (match?.[2] ?? "results"),
    runId: query.get("run"),
    traceCase: query.get("trace"),
    questionId: query.get("question"),
  };
}

export function resultsPath(
  id: string,
  runId?: string | null,
  questionId?: string | null,
  traceCase?: string | null,
) {
  const query = new URLSearchParams();
  if (runId) query.set("run", runId);
  if (traceCase) query.set("trace", traceCase);
  if (questionId) query.set("question", questionId);
  return `/evaluations/${encodeURIComponent(id)}/results${query.size ? "?" + query : ""}`;
}

/** A Run link with no Primitive always means its first Primitive. Scope
 * trace links explicitly, even for that first Primitive. */
export function selectionPath(
  selection: Pick<
    RunHistorySnapshot,
    "evaluationId" | "run" | "selectedQuestionId"
  >,
  traceCase?: string | null,
  pinRun = true,
) {
  const { evaluationId, run, selectedQuestionId } = selection;
  if (!evaluationId) throw Error("No evaluation is open.");
  const question =
    traceCase || run?.suite.questions[0]?.id !== selectedQuestionId
      ? selectedQuestionId
      : undefined;
  return resultsPath(
    evaluationId,
    pinRun || traceCase ? run?.id : null,
    question,
    traceCase,
  );
}

/** A native jump to a fragment also fires popstate. Only a change to the
 * page or its selection needs another read. Remember committed URLs so
 * a failed or pending page change cannot masquerade as a local jump. */
export class WorkbenchLocation {
  private page?: string;
  private hash?: string;

  commit(path?: string, push = true) {
    if (path !== undefined) {
      if (push) history.pushState({}, "", path);
      else history.replaceState({}, "", path);
    }
    this.page = location.pathname + location.search;
    this.hash = location.hash;
  }

  followedFragment() {
    if (
      this.page === location.pathname + location.search &&
      this.hash !== location.hash
    ) {
      this.hash = location.hash;
      return true;
    }
    this.page = undefined;
    return false;
  }
}
