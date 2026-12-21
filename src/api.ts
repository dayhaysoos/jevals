import type { RunHistoryReadAdapter } from "./run-history-workflow.js";
import { decodeSuite } from "./snapshots.js";
import { RevisionConflict, type WorkspacePersistence } from "./workspace.js";

class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function api(
  path: string,
  method = "GET",
  body?: unknown,
  signal?: AbortSignal,
) {
  const response = await fetch(path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  });
  const data = await response.json();
  if (!response.ok)
    throw new ApiError(response.status, data.error ?? "Request failed");
  return data;
}

export const workspacePersistence: WorkspacePersistence = {
  read: async (id, signal, view) => {
    const query = new URLSearchParams();
    if (view?.includeRun) query.set("includeRun", "1");
    if (view?.runId) query.set("run", view.runId);
    const document = await api(
      `/api/evaluations/${encodeURIComponent(id)}${query.size ? `?${query}` : ""}`,
      "GET",
      undefined,
      signal,
    );
    return {
      ...document,
      suite: decodeSuite(document.suite),
      runs: document.runs,
    };
  },
  async write(id, snapshot, expectedRevision, signal) {
    try {
      return await api(
        `/api/evaluations/${encodeURIComponent(id)}`,
        "PUT",
        { suite: snapshot, revision: expectedRevision },
        signal,
      );
    } catch (error) {
      if (error instanceof ApiError && error.status === 409)
        throw new RevisionConflict(error.message);
      throw error;
    }
  },
  archive: (id, archived, expectedRevision, signal) =>
    api(
      `/api/evaluations/${encodeURIComponent(id)}/${archived ? "archive" : "restore"}`,
      "POST",
      { revision: expectedRevision },
      signal,
    ),
};

export const historyReader: RunHistoryReadAdapter = {
  historyPage: (id, cursor, signal) => {
    const query = new URLSearchParams();
    if (cursor !== undefined) query.set("before", String(cursor));
    return api(
      `/api/evaluations/${encodeURIComponent(id)}/runs${query.size ? `?${query}` : ""}`,
      "GET",
      undefined,
      signal,
    );
  },
  async runView(id, runId, signal) {
    const selected = await api(
      `/api/runs/${encodeURIComponent(runId)}/view`,
      "GET",
      undefined,
      signal,
    );
    if (selected.run.evaluationId !== id)
      throw Error("Run not found in this evaluation.");
    return selected.run;
  },
  noulQuality: (id, questionId, datasetKey, signal) => {
    const query = new URLSearchParams({
      question: questionId,
      dataset: datasetKey,
    });
    return api(
      `/api/evaluations/${encodeURIComponent(id)}/noul-quality?${query}`,
      "GET",
      undefined,
      signal,
    );
  },
};

export const readTrace = (runId: string, caseId: string, signal: AbortSignal) =>
  api(
    `/api/runs/${encodeURIComponent(runId)}/traces/${encodeURIComponent(caseId)}`,
    "GET",
    undefined,
    signal,
  );
