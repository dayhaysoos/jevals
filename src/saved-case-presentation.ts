import { esc } from "./question-presentation.js";
import { stateObject } from "./state-schema.js";
import type { Case, RunView } from "./types.js";

export function friendlyResultLabel(value: unknown): string {
  return String(value ?? "—")
    .replace(/[_-]+/g, " ")
    .split(" ")
    .map((word, index) =>
      index > 0 && ["and", "or", "of", "the"].includes(word.toLowerCase())
        ? word.toLowerCase()
        : word.charAt(0).toUpperCase() + word.slice(1),
    )
    .join(" ");
}

export function rationaleForDisplay(value: string | undefined): string {
  return (value ?? "").replace(
    /^Proposed\s+—\s+awaiting\s+.+?(?:’s|'s)\s+review\.\s*/u,
    "",
  );
}

function valueText(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === null || value === undefined) return "";
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}

export function inputPreview(item: Case): string {
  const state = stateObject(item.state);
  const preferred = ["passage", "input", "text", "message", "content"];
  const entry = state
    ? (preferred
        .map((key) => [key, state[key]] as const)
        .find(([, value]) => valueText(value).trim()) ??
      Object.entries(state).find(([, value]) => valueText(value).trim()))
    : null;
  const text = entry ? valueText(entry[1]) : item.state;
  return text.trim() || item.name;
}

/** Labels belong to the saved Run. Extra keys may hold arbitrary JSON
 * without changing how the declared State fields are displayed. */
export function savedCaseMarkup(
  run: RunView,
  stateText: string,
  view: "diagnosis" | "inspector",
): string {
  const state = stateObject(stateText);
  if (!state) return `<p class="case-state-text">${esc(stateText)}</p>`;
  const diagnosis = view === "diagnosis";
  const labels = new Map(
    (run.suite.stateSchema ?? []).map((field) => [field.key, field.label]),
  );
  return `<dl class="${diagnosis ? "case-diagnosis-state" : "primitive-case-state"}">${Object.entries(
    state,
  )
    .map(([key, value]) => {
      const text = valueText(value) || (diagnosis && value === "" ? "" : "—");
      const content = `<dd>${esc(text)}</dd>`;
      return `<div><dt>${esc(labels.get(key) ?? (diagnosis ? key : friendlyResultLabel(key)))}</dt>${!diagnosis && text.length > 420 ? `<details><summary>Show full value</summary>${content}</details>` : content}</div>`;
    })
    .join("")}</dl>`;
}
