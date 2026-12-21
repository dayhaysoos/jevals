import type { Disclosures } from "./disclosures.js";
import type { EvaluationWorkspace } from "./workspace.js";
import type { Evaluation } from "./types.js";
import type { RunStarter } from "./run-start.js";
import { authoringDialog } from "./authoring-dialog.js";
import { bindInlineEdits, showConflicts } from "./inline-editor.js";
import { esc, sdkLabel } from "./question-presentation.js";
import {
  notify,
  bindArchiveButton,
  type ChangeArchive,
} from "./workbench-presentation.js";

type RunControls = ReturnType<RunStarter["controls"]>;
interface EditorActions {
  render(): void;
  reviewed(saved: Evaluation): void;
  updateRunControls(): void;
  changeArchive: ChangeArchive;
  selectTab(tab: string): void;
  submitEditor(action: "save" | "run"): void;
}

/** Keep the editor mounted across Results, Questions and Cases. The workspace
 * owns Drafts. This adapter owns the controls bound to a particular revision. */
export function createEvaluationEditor(
  root: HTMLElement,
  workspace: EvaluationWorkspace,
  disclosures: Disclosures,
  actions: EditorActions,
) {
  const { render, updateRunControls, submitEditor } = actions;
  let schemaOpen = false;
  function updateSaveState() {
    const archiveButton = root.querySelector<HTMLButtonElement>(
      "#archive-evaluation",
    );
    if (archiveButton && workspace.id) {
      const archiving = archiveButton.dataset.action === "archive";
      archiveButton.disabled =
        !workspace.canMutate(workspace.id) ||
        archiving === !!workspace.archivedAt ||
        Number(archiveButton.dataset.revision) !== workspace.revision;
    }
    const saveButton = document.querySelector<HTMLButtonElement>("#save");
    if (saveButton && workspace.id)
      saveButton.disabled =
        workspace.isSaving(workspace.id) ||
        workspace.reviewing ||
        workspace.conflicts.length > 0;
    showConflicts(workspace, (reviewed) => {
      if (reviewed) actions.reviewed(reviewed);
      render();
    });
    updateRunControls();
    const el = document.querySelector("#save-state");
    if (el) el.textContent = workspace.dirty ? " · Unsaved changes" : "";
  }
  function updateRunButton({ busy, editorDisabled }: RunControls) {
    const button = document.querySelector<HTMLButtonElement>("#run");
    if (button && workspace.id) {
      button.disabled =
        editorDisabled || workspace.reviewing || workspace.conflicts.length > 0;
      button.setAttribute("aria-busy", String(busy));
      button.innerHTML = busy
        ? '<span class="run-spinner" aria-hidden="true"></span><span class="sr-only">Running evaluation</span>'
        : "Run evaluation";
    }
  }
  function bindDefinitionArchive(id: string, revision: number) {
    const button = root.querySelector<HTMLButtonElement>("#archive-evaluation");
    if (!button) return;
    bindArchiveButton(
      button,
      id,
      revision,
      actions.changeArchive,
      updateSaveState,
    );
  }
  function schemaEditor() {
    const fields = workspace.suite.stateSchema ?? [];
    return `<details id="schema-editor" ${schemaOpen ? "open" : ""}><summary>State schema · ${fields.length} fields</summary><p class="hint">Define fields once for every case. Defaults initialize new cases. Renaming or removing fields keeps existing JSON values.</p>${fields.map((f, i) => `<div class="schema-field" data-schema-key="${esc(f.key)}"><div class="pair"><label>Field key<input data-field="key" data-field-index="${i}" value="${esc(f.key)}"></label><label>Label<input data-field="label" data-field-index="${i}" value="${esc(f.label)}"></label></div><div class="pair"><label>Type<select data-field="type" data-field-index="${i}"><option value="text" ${f.type === "text" ? "selected" : ""}>Text</option><option value="long-text" ${f.type === "long-text" ? "selected" : ""}>Long text</option></select></label><label class="checkbox-label"><input type="checkbox" data-field="required" data-field-index="${i}" ${f.required ? "checked" : ""}> Required</label></div><label>Default for new cases<textarea data-field="defaultValue" data-field-index="${i}" rows="2">${esc(f.defaultValue)}</textarea></label><button class="danger" data-remove-field="${i}">Remove field</button></div>`).join("")}<button id="add-field" class="primary">Add state field</button><p class="hint">With no schema, cases can use plain text or raw JSON.</p></details>`;
  }

  function markup(tab: string, runControls: RunControls) {
    const draftQuestion = workspace.selectedQuestionId;
    return `
 <main><div class="intro"><div><div class="jeval-title"><h1>${esc(workspace.suite.name)}</h1><button id="about-jeval" type="button" aria-haspopup="dialog" ${workspace.suite.description?.trim() ? "" : "hidden"}>About this jeval</button></div><p>${workspace.suite.questions!.length} primitive${workspace.suite.questions!.length === 1 ? "" : "s"} · ${workspace.suite.cases.length} cases<span id="save-state">${workspace.dirty ? " · Unsaved changes" : ""}</span></p></div><div class="actions"><button id="save" class="primary">Save changes</button><button id="run" class="primary" aria-busy="${runControls.busy}" ${runControls.editorDisabled ? "disabled" : ""}>${runControls.busy ? '<span class="run-spinner" aria-hidden="true"></span><span class="sr-only">Running evaluation</span>' : "Run evaluation"}</button></div></div>
 <div id="about-popover" popover="auto" role="dialog" aria-labelledby="about-title"><div class="section-title"><h2 id="about-title">About this jeval</h2><button id="close-about" type="button" aria-label="Close description" autofocus>Close</button></div><p id="jeval-description" class="jeval-description">${esc(workspace.suite.description)}</p></div><dialog id="about-dialog" aria-labelledby="about-mobile-title"><div class="section-title"><h2 id="about-mobile-title">About this jeval</h2><button id="close-about-mobile" type="button" aria-label="Close description" autofocus>Close</button></div><p id="mobile-description" class="jeval-description">${esc(workspace.suite.description)}</p></dialog><p id="notice" class="notice" role="status">${workspace.archivedAt ? "Archived · Restore to run again." : ""}</p>
 <div id="draft-conflicts" role="alert"></div>
 <nav class="evaluation-tabs" aria-label="Evaluation pages">${["results", "cases", "definition"].map((t) => `<a href="/evaluations/${workspace.id}/${t}" data-tab="${t}" ${tab === t ? 'aria-current="page"' : ""}>${t === "definition" ? "Questions" : t[0].toUpperCase() + t.slice(1)}</a>`).join("")}</nav><div class="workspace" data-page="${tab}"><section class="editor"><div class="definition-panel"><h2>Questions and configuration</h2><label>Evaluation name<input data-suite="name" value="${esc(workspace.suite.name)}"></label><label>Description <span class="hint">Optional</span><textarea data-suite="description" rows="5" maxlength="20000" placeholder="Describe what this jeval tests, its scope, and what a good result means.">${esc(workspace.suite.description)}</textarea></label><label>${sdkLabel("Model", "model")}<input data-suite="model" value="${esc(workspace.suite.model)}"></label><div class="section-title"><h2>Primitives</h2><button id="add-question" class="primary" type="button" aria-haspopup="dialog" aria-controls="authoring-dialog">Add primitive</button></div><nav class="case-list" aria-label="Evaluation primitives">${workspace.suite.questions!.map((item) => `<button id="edit-question-${esc(item.id)}" aria-haspopup="dialog" data-question-id="${esc(item.id)}" class="case ${item.id === draftQuestion ? "selected" : ""}" ${item.id === draftQuestion ? 'aria-current="true"' : ""}><span>${esc(item.name)}</span><small>${esc(item.type)}</small></button>`).join("")}</nav>

 ${schemaEditor()}<div class="archive-action"><h2>${workspace.archivedAt ? "Archived evaluation" : "Archive evaluation"}</h2><p class="hint">${workspace.archivedAt ? "Restore to show this evaluation in the active list and run its primitives again." : "Hide this evaluation from the active list. Its cases and run history are preserved. Save changes before archiving."}</p><button id="archive-evaluation" data-action="${workspace.archivedAt ? "restore" : "archive"}" type="button" ${workspace.dirty ? "disabled" : ""}>${workspace.archivedAt ? "Restore evaluation" : "Archive evaluation"}</button></div></div><div class="cases-panel">
 <div class="section-title"><h2>Cases <span>${workspace.suite.cases.length}</span></h2><button id="add" class="primary" aria-haspopup="dialog" aria-controls="authoring-dialog">Add case</button></div><p class="hint">Each case supplies one shared input for every question. Open a case to edit its shared input and all expected answers.</p><nav class="case-list" aria-label="Evaluation cases">${workspace.suite.cases.map((item, i) => `<button id="edit-case-${esc(item.id)}" aria-haspopup="dialog" class="case ${i === workspace.selected ? "selected" : ""}" data-index="${i}" data-case-id="${esc(item.id)}"><span>${esc(item.name)}</span><small>${Object.keys(item.expectations).length} expected answer${Object.keys(item.expectations).length === 1 ? "" : "s"}</small></button>`).join("")}</nav>${!workspace.suite.cases.length ? `<p class="hint">No cases yet. Add a case to enter shared input and expected answers.</p>` : ""}</div></section>
 ${tab === "results" ? '<section class="results"></section>' : ""}</div><footer>Local by default · Model probabilities are not proof of correctness · Example answer keys use an authored definition</footer></main>`;
  }
  function bindAbout() {
    const aboutButton =
      document.querySelector<HTMLButtonElement>("#about-jeval")!;
    const aboutPopover = document.querySelector<HTMLElement>("#about-popover")!;
    const aboutDialog =
      document.querySelector<HTMLDialogElement>("#about-dialog")!;
    aboutButton.onclick = () => {
      if (matchMedia("(max-width: 700px)").matches)
        disclosures.open(aboutDialog, aboutButton);
      else {
        const rect = aboutButton.getBoundingClientRect();
        aboutPopover.style.left = `${Math.max(16, Math.min(rect.left, innerWidth - 496))}px`;
        aboutPopover.style.top = `${Math.max(16, Math.min(rect.bottom + 8, innerHeight - 200))}px`;
        aboutPopover.style.maxHeight = `${Math.max(160, innerHeight - parseFloat(aboutPopover.style.top) - 16)}px`;
        disclosures.open(aboutPopover, aboutButton);
      }
    };
    document.querySelector<HTMLButtonElement>("#close-about")!.onclick = () =>
      aboutPopover.hidePopover();
    document.querySelector<HTMLButtonElement>("#close-about-mobile")!.onclick =
      () => aboutDialog.close();
  }
  function bind() {
    bindAbout();
    bindDefinitionArchive(workspace.id!, workspace.revision);
    const evaluationId = workspace.id!;
    const openAuthoring = (
      kind: "question" | "case",
      trigger?: HTMLElement,
    ) => {
      const id =
        kind === "question"
          ? trigger?.dataset.questionId
          : trigger?.dataset.caseId;
      let edit;
      try {
        edit = workspace.beginEdit(
          id === undefined ? undefined : { evaluationId, kind, id },
        );
      } catch (error) {
        render();
        notify((error as Error).message, true);
        return;
      }
      const { existing } = edit;
      const edited = () => {
        updateSaveState();
        disclosures.defer();
      };
      const dialog = authoringDialog(
        workspace.suite,
        kind,
        (value, scoreLevelsChanged) => {
          edit.apply(value, scoreLevelsChanged);
          edited();
        },
        existing,
        existing
          ? () => {
              edit.remove(kind, existing.id);
              edited();
              dialog.addEventListener(
                "close",
                () =>
                  document
                    .getElementById(
                      kind === "question" ? "add-question" : "add",
                    )
                    ?.focus(),
                { once: true },
              );
            }
          : undefined,
      );
      root.append(dialog);
      disclosures.open(
        dialog,
        trigger ??
          document.getElementById(
            kind === "question" ? "add-question" : "add",
          )!,
        () => true,
      );
    };
    document.querySelector<HTMLButtonElement>("#add-question")!.onclick = () =>
      openAuthoring("question");
    root
      .querySelectorAll<HTMLElement>("[data-question-id]")
      .forEach((el) => (el.onclick = () => openAuthoring("question", el)));
    root.querySelectorAll<HTMLAnchorElement>("[data-tab]").forEach(
      (el) =>
        (el.onclick = (e) => {
          e.preventDefault();
          actions.selectTab(el.dataset.tab!);
        }),
    );
    const schemaDetails =
      document.querySelector<HTMLDetailsElement>("#schema-editor")!;
    schemaDetails.addEventListener("toggle", () => {
      if (schemaDetails.isConnected) schemaOpen = schemaDetails.open;
    });
    bindInlineEdits(
      root,
      workspace,
      updateSaveState,
      () => {
        schemaOpen = true;
        render();
      },
      (message) => notify(message, true),
    );
    updateSaveState();
    root
      .querySelectorAll<HTMLElement>("[data-case-id]")
      .forEach((el) => (el.onclick = () => openAuthoring("case", el)));
    document.querySelector<HTMLButtonElement>("#add")!.onclick = () =>
      openAuthoring("case");
    document.querySelector<HTMLButtonElement>("#save")!.onclick = () =>
      void submitEditor("save");
    document.querySelector<HTMLButtonElement>("#run")!.onclick = () =>
      void submitEditor("run");
  }

  async function authoringForTool(
    kind: "question" | "case" | "close",
    openForTool: (id: string, tab: string) => Promise<void>,
  ) {
    if (kind === "close")
      document.querySelector<HTMLDialogElement>("#authoring-dialog")?.close();
    else {
      if (document.querySelector<HTMLDialogElement>("#authoring-dialog")?.open)
        throw Error("Close the current authoring form first.");
      if (!workspace.id) throw Error("Open an evaluation first.");
      await openForTool(
        workspace.id,
        kind === "question" ? "definition" : "cases",
      );
      document
        .getElementById(kind === "question" ? "add-question" : "add")
        ?.click();
      if (!document.querySelector("#authoring-dialog[open]"))
        throw Error("Could not open the authoring form.");
    }
  }
  return {
    markup,
    bind,
    updateSaveState,
    updateRunButton,
    authoringForTool,
    pageChanged() {
      schemaOpen = false;
    },
    saved(saved: Evaluation, ownSave: boolean, tab: string) {
      if (saved.id === workspace.id) {
        // Only the author's own Save advances a control without remounting it.
        // Defer background changes under focus even if the list read fails.
        if (ownSave) bindDefinitionArchive(saved.id, saved.revision);
        else if (
          tab === "definition" &&
          document.activeElement?.matches("input,textarea,select")
        )
          disclosures.defer();
      }
    },
    setTitle(name: string) {
      const heading = root.querySelector(".jeval-title h1");
      if (heading) heading.textContent = name;
    },
  };
}
