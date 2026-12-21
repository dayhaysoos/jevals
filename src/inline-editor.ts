import type { EvaluationWorkspace, InlineSetting } from "./workspace.js";
import type { Evaluation, StateField } from "./types.js";
import { esc } from "./question-presentation.js";

export function bindInlineEdits(
  root: HTMLElement,
  workspace: EvaluationWorkspace,
  updateSaveState: () => void,
  renderSchema: () => void,
  notify: (message: string) => void,
) {
  root
    .querySelectorAll<HTMLElement>("[data-schema-key]")
    .forEach((row, index) => {
      const field = workspace.suite.stateSchema![index];
      const stale = () =>
        notify("This schema field changed. Refresh before editing it.");
      row
        .querySelectorAll<
          HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
        >("[data-field]")
        .forEach((el) => {
          const name = el.dataset.field as keyof StateField;
          const edit = workspace.beginInlineEdit({ field, key: name });
          el.addEventListener("input", () => {
            const value =
              name === "required" ? (el as HTMLInputElement).checked : el.value;
            if (!edit(value)) return stale();
            row.dataset.schemaKey = field.key;
            updateSaveState();
          });
        });
      row.querySelector<HTMLButtonElement>("[data-remove-field]")!.onclick =
        () => {
          if (workspace.conflicts.some((item) => item.field === field))
            return notify(
              "Resolve this field’s conflicting edits before removing it.",
            );
          if (!workspace.editStateField(field, "remove")) return stale();
          renderSchema();
        };
    });
  document.querySelector<HTMLButtonElement>("#add-field")!.onclick = () => {
    workspace.addStateField();
    renderSchema();
  };
  root
    .querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("[data-suite]")
    .forEach((el) => {
      const key = el.dataset.suite as InlineSetting;
      const edit = workspace.beginInlineEdit(key);
      el.addEventListener("input", () => {
        if (!edit(el.value)) return;
        if (key === "description") {
          const description =
            document.querySelector<HTMLElement>("#jeval-description")!;
          description.textContent = el.value;
          document.querySelector("#mobile-description")!.textContent = el.value;
          document.querySelector<HTMLButtonElement>("#about-jeval")!.hidden =
            !el.value.trim();
        }
        updateSaveState();
      });
    });
}

function display(value: unknown) {
  if (typeof value === "object") return esc(JSON.stringify(value, null, 2));
  return esc(value) || "(empty)";
}

const fieldNames = {
  name: "Name",
  description: "Description",
  model: "Model",
  stateSchema: "State fields",
  questions: "Primitives",
  cases: "Cases",
};

function versions(pair: { saved: unknown; proposed: unknown }) {
  return `<strong>Saved</strong><pre>${display(pair.saved)}</pre>
  <strong>Your draft</strong><pre>${display(pair.proposed)}</pre>`;
}

function focusReview() {
  document
    .querySelector<HTMLElement>("#draft-conflicts button, #save:enabled")
    ?.focus();
}

export function showConflicts(
  workspace: EvaluationWorkspace,
  render: (reviewed?: Evaluation) => void,
) {
  const panel = document.getElementById("draft-conflicts");
  if (!panel) return;
  // Review one field at a time. Both values survive a change of tab or Jeval.
  const conflict = workspace.conflicts[0];
  if (!conflict) {
    const review = workspace.review;
    if (!review) {
      panel.replaceChildren();
      return;
    }
    if (review.status === "offered") {
      panel.innerHTML = `<h2>A newer version is saved</h2>
      <p>Your draft is intact. Compare it with the saved version before saving or running again.</p>
      ${review.error ? `<p class="error">${esc(review.error)}</p>` : ""}
      <button type="button">Review latest changes</button>`;
      const button = panel.querySelector("button")!;
      button.disabled = workspace.isSaving(workspace.id!);
      button.onclick = () => void workspace.reviewLatest();
      return;
    }
    panel.innerHTML =
      (review.status === "loading"
        ? "<p>Loading saved changes…</p>"
        : `<h2>Review saved revision ${review.revision}</h2>
      <p>${review.archived ? "This evaluation is archived. " : ""}Apply the saved changes to your draft, then choose which overlapping edits to keep. Nothing will be saved or run.</p>
      ${
        review.changes
          .map((pair) => {
            const origin = pair.local
              ? pair.remote
                ? "Changed in both"
                : "Edited here"
              : "Changed elsewhere";
            return `<h3>${fieldNames[pair.key]} · ${origin}</h3>${versions(pair)}`;
          })
          .join("") || "<p>No definition changes.</p>"
      }`) +
      `<div class="actions">${review.status === "ready" ? '<button type="button" data-apply-review>Apply review</button>' : ""}
      <button type="button" data-cancel-review>Cancel review</button></div>`;
    panel.querySelector<HTMLButtonElement>("[data-cancel-review]")!.onclick =
      () => workspace.cancelReview();
    const apply = panel.querySelector<HTMLButtonElement>("[data-apply-review]");
    if (apply)
      apply.onclick = () => {
        render(workspace.applyReview());
        focusReview();
      };
    return;
  }
  panel.innerHTML = `<h2>Review changes to ${esc(conflict.label)}</h2>
  <p>${
    conflict.paired
      ? "Primitives and Cases changed together. Choose a complete version so each expected answer keeps its original meaning."
      : "This value changed while you were editing. Choose a version before saving or running."
  }</p>
  ${versions(conflict)}
  <div class="actions"><button data-choice="saved">Use saved value</button><button data-choice="draft">Keep my edit</button></div>`;
  for (const choice of ["saved", "draft"] as const)
    panel.querySelector<HTMLButtonElement>(
      `[data-choice="${choice}"]`,
    )!.onclick = () => {
      workspace.resolve(conflict, choice);
      render();
      focusReview();
    };
}
