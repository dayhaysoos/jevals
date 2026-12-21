import { api } from "./api.js";
import type { Disclosures } from "./disclosures.js";
import { WriteRedirects } from "./workbench-refresh.js";

export function creationDialogMarkup() {
  return `<dialog id="create-dialog" aria-labelledby="create-title"><form id="create-evaluation" class="create-evaluation"><h2 id="create-title">New evaluation</h2><p id="create-error" role="alert"></p><p>Primitives share the same case state. Add Noul, Choice, or Score primitives in Definition.</p><label>Evaluation name<input id="new-name" required maxlength="200" placeholder="For example, refund requests"></label><label>Description <span class="hint">Optional</span><textarea id="new-description" rows="4" maxlength="20000" placeholder="Describe what this jeval tests."></textarea></label><div class="actions"><button type="submit" class="primary">Create evaluation</button><button type="button" id="cancel-create">Cancel</button></div></form></dialog>`;
}

export function bindCreationDialog(
  disclosures: Disclosures,
  created: (id: string, open: boolean) => Promise<void>,
  redirects = new WriteRedirects(),
) {
  const dialog = document.querySelector<HTMLDialogElement>("#create-dialog")!;
  const form = dialog.querySelector("form")!;
  const button = form.querySelector<HTMLButtonElement>('[type="submit"]')!;
  const name = form.querySelector<HTMLInputElement>("#new-name")!;
  const description =
    form.querySelector<HTMLTextAreaElement>("#new-description")!;
  const error = form.querySelector<HTMLElement>("#create-error")!;
  dialog.querySelector<HTMLButtonElement>("#cancel-create")!.onclick = () =>
    dialog.close();

  function setPending(pending: boolean) {
    button.disabled = pending;
    name.readOnly = pending;
    description.readOnly = pending;
  }

  function open(trigger: HTMLElement) {
    if (dialog.open) return;
    form.reset();
    setPending(false);
    error.textContent = "";
    // Native close events can arrive after a synchronous reopen. Each opening
    // owns a distinct submit handler, even when the dialog element is reused.
    const current = () =>
      dialog.isConnected && dialog.open && form.onsubmit === submit;
    async function submit(event: SubmitEvent) {
      event.preventDefault();
      if (button.disabled || !current()) return;
      const mayRedirect = redirects.begin();
      setPending(true);
      let saved: { id: string };
      try {
        saved = await api("/api/evaluations", "POST", {
          name: name.value.trim(),
          description: description.value,
          questions: [],
          model: "jev-1.13.0",
          stateSchema: [],
          cases: [],
        });
      } catch (e) {
        if (current()) {
          error.textContent = (e as Error).message;
          setPending(false);
        }
        return;
      }
      const active = current();
      if (active) {
        disclosures.clear();
        dialog.close();
      }
      await created(saved.id, active && mayRedirect());
    }
    form.onsubmit = submit;
    disclosures.open(
      dialog,
      trigger,
      () => !!name.value || !!description.value,
    );
  }
  for (const id of ["new-evaluation", "sidebar-create"]) {
    const trigger = document.getElementById(id);
    if (trigger) trigger.onclick = () => open(trigger);
  }
}
