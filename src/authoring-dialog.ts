import type { Suite, Question, Case } from "./types.js";
import {
  esc,
  sdkLabel,
  primitiveInstructionHelp,
  questionReferencesMarkup,
} from "./question-presentation.js";
import { caseStateEdit } from "./case-authoring.js";

/** Owns isolated authoring drafts. Cancelling never changes the evaluation. */
export function authoringDialog(
  suite: Suite,
  kind: "question" | "case",
  commit: (value: Question | Case, scoreLevelsChanged: boolean) => void,
  existing?: Question | Case,
  remove?: () => void,
): HTMLDialogElement {
  const dialog = document.createElement("dialog");
  dialog.id = "authoring-dialog";
  dialog.className = "authoring-dialog";
  dialog.setAttribute("aria-labelledby", "authoring-title");
  dialog.setAttribute("aria-describedby", "authoring-help");
  const fields = suite.stateSchema ?? [];
  const state = caseStateEdit(
    kind === "case" ? fields : [],
    existing && "state" in existing ? existing.state : undefined,
  );
  const stateMarkup =
    state.kind === "fields"
      ? fields
          .map(
            (f, i) =>
              `<label>${sdkLabel(`${esc(f.label)}${f.required ? "" : " · Optional"}`, `state[${JSON.stringify(f.key)}]`)}<textarea name="state_${i}" rows="${f.type === "long-text" ? 4 : 2}" ${f.required ? "required" : ""}></textarea></label>`,
          )
          .join("")
      : fields.length
        ? '<label>Shared case input · Plain text or JSON<textarea name="state" rows="12" required></textarea></label>'
        : `<label>${sdkLabel("State · Plain text or JSON", "state")}<textarea name="state" rows="5" required></textarea></label>`;
  const subject = kind === "question" ? "primitive" : "case";
  dialog.innerHTML = `<form><h2 id="authoring-title">Add ${subject}</h2><p class="hint" id="authoring-help">${kind === "question" ? "Add a Noul, Choice, or Score primitive. Every primitive evaluates the same case state independently." : "Describe an example and the answers you expect."}</p><p class="schema-errors" role="alert" id="authoring-error" tabindex="-1"></p><label>${kind === "question" ? "Primitive" : "Case"} name<input name="name" required maxlength="200" autofocus></label>${kind === "question" ? `<label>${sdkLabel("Primitive type", "type")}<select name="type"><option value="noul">Noul · Yes/no</option><option value="choice">Choice · Select an option</option><option value="score">Score · Ordered rubric</option></select></label><label>${sdkLabel("Instructions", "instructions")}<span class="hint instruction-help" id="primitive-instructions-help">${primitiveInstructionHelp("noul")}</span><textarea name="instructions" rows="3" required aria-describedby="primitive-instructions-help"></textarea></label><div id="primitive-fields"></div>` : `${stateMarkup}${suite.questions.map((q, i) => `<fieldset><legend>${esc(q.name)} · ${esc(q.type)}</legend><label>Expected answer${q.type === "score" ? `<input name="expected_${i}" type="number" min="0" max="${q.criteria.length - 1}" step="any"><span class="hint">${q.criteria.map((level, n) => `${n}: ${esc(level)}`).join(" · ")}</span></label><label>Tolerance · Optional<input name="tolerance_${i}" type="number" min="0" max="${q.criteria.length - 1}" step="any">` : `<select name="expected_${i}"><option value="">Label later</option>${(q.type === "noul" ? ["Yes", "No"] : Object.keys(q.criteria)).map((label, n) => `<option value="${n}">${esc(label)}</option>`).join("")}</select>`}</label><label>Why this answer? · Optional<textarea name="rationale_${i}" rows="2"></textarea></label></fieldset>`).join("")}`}<div class="actions"><button class="primary" type="submit">Add ${subject}</button><button type="button" id="cancel-authoring">Cancel</button></div></form>`;
  const form = dialog.querySelector("form")!;
  // Inputs strip newlines and textareas normalize them. Preserve the saved
  // value on a rename, a type round-trip or an edit that was undone.
  type Control = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
  const originals = new WeakMap<Control, { raw: string; displayed: string }>();
  const fill = (control: Control, raw: string) => {
    control.value = raw;
    originals.set(control, { raw, displayed: control.value });
  };
  const read = (control: Control | null, trim = false) => {
    if (!control || control.disabled) return "";
    const original = originals.get(control);
    if (original?.displayed === control.value) return original.raw;
    return trim ? control.value.trim() : control.value;
  };
  const set = (name: string, value: unknown) => {
    const input = form.elements.namedItem(name) as Control | null;
    if (input) fill(input, String(value ?? ""));
  };
  if (existing) {
    dialog.querySelector("h2")!.textContent =
      `Edit ${kind === "question" ? "question" : "case"}`;
    dialog.querySelector("#authoring-help")!.textContent =
      "Apply changes to return to the list, then save the evaluation. Cancel or Escape discards this edit.";
    dialog.querySelector('[type="submit"]')!.textContent = "Apply changes";
    set("name", existing.name);
    if (remove) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "danger";
      button.textContent = `Remove ${kind === "question" ? "question" : "case"}`;
      button.onclick = () => {
        try {
          remove();
          dialog.close();
        } catch (error) {
          dialog.querySelector<HTMLElement>("#authoring-error")!.textContent = (
            error as Error
          ).message;
        }
      };
      form.querySelector(".actions")!.append(button);
    }
  }
  if (kind === "case") {
    if (state.kind === "fields") {
      state.values.forEach((value, i) => set(`state_${i}`, value));
    } else {
      set("state", state.text);
    }
  }
  if (existing && "state" in existing) {
    suite.questions.forEach((q, i) => {
      const answer = existing.expectations[q.id];
      if (!answer) return;
      set(
        `expected_${i}`,
        q.type === "noul"
          ? answer.value
            ? 0
            : 1
          : q.type === "choice"
            ? Object.keys(q.criteria).indexOf(String(answer.value))
            : answer.value,
      );
      set(`tolerance_${i}`, answer.tolerance);
      set(`rationale_${i}`, answer.rationale);
    });
  }
  if (kind === "case") {
    suite.questions.forEach((_, i) => {
      const answer = form.elements.namedItem(`expected_${i}`) as
        HTMLSelectElement | HTMLInputElement;
      const rationale = form.elements.namedItem(
        `rationale_${i}`,
      ) as HTMLTextAreaElement;
      const tolerance = form.elements.namedItem(
        `tolerance_${i}`,
      ) as HTMLInputElement | null;
      const syncAnswer = () => {
        const missing = answer.value === "" && !answer.validity.badInput;
        rationale.disabled = missing;
        if (missing) rationale.value = "";
        if (tolerance) {
          tolerance.disabled = missing;
          if (missing) tolerance.value = "";
        }
      };
      answer.addEventListener("input", syncAnswer);
      syncAnswer();
    });
  }
  if (kind === "case" && !existing) {
    const defaults = fields
      .map((field, index) => ({ field, index }))
      .filter(({ field }) => field.defaultValue.trim());
    if (defaults.length) {
      const section = document.createElement("fieldset");
      section.className = "prefilled-state";
      section.innerHTML =
        '<legend>Prefilled state</legend><p class="hint">These values come from this Jeval’s state-schema defaults. Keep them as they are, or change them for this case.</p>';
      for (const { index } of defaults) {
        const label = form
          .querySelector(`[name="state_${index}"]`)!
          .closest("label")!;
        section.append(label);
      }
      form.insertBefore(section, form.querySelector(".actions"));
    }
  }

  let activeType = "";
  let scoreLevelsChanged = false;
  const primitiveDrafts = new Map<string, Record<string, string>>();
  let structuredCriteria: (() => Record<string, string> | string[]) | undefined;
  const primitive = () => {
    const container = dialog.querySelector<HTMLElement>("#primitive-fields")!;
    if (activeType)
      primitiveDrafts.set(activeType, {
        ...primitiveDrafts.get(activeType),
        ...Object.fromEntries(
          [
            ...container.querySelectorAll<
              HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
            >("[name]"),
          ].map((el) => [el.name, read(el)]),
        ),
      });
    const type = (form.elements.namedItem("type") as HTMLSelectElement).value;
    dialog.querySelector("#primitive-instructions-help")!.textContent =
      primitiveInstructionHelp(type as Question["type"]);
    dialog.querySelector("#primitive-fields")!.innerHTML =
      type === "noul"
        ? `<label>${sdkLabel("Yes means", "criteria.true")}<textarea name="yes" rows="2"></textarea></label><label>${sdkLabel("No means", "criteria.false")}<textarea name="no" rows="2"></textarea></label><label>Yes threshold<input name="threshold" type="number" min="0" max="1" step="any" value="0.5" required></label>`
        : type === "choice"
          ? `<label>${sdkLabel("Options · One label | description per line", "criteria")}<textarea name="criteria" rows="6" placeholder="sandwich | Meets the sandwich definition\nother | Does not meet the definition"></textarea></label><p class="hint">Use at least two distinct option labels.</p>`
          : `<label>${sdkLabel("Ordered levels · One description per line, lowest to highest", "criteria")}<textarea name="criteria" rows="6" required placeholder="Poor\nAcceptable\nExcellent"></textarea></label>`;
    for (const el of container.querySelectorAll<
      HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
    >("[name]")) {
      const saved = primitiveDrafts.get(type)?.[el.name];
      if (saved !== undefined) fill(el, saved);
    }
    activeType = type;
    structuredCriteria = undefined;
    if (existing && "instructions" in existing && type !== "noul") {
      const saved = primitiveDrafts.get(type);
      const initial =
        type === existing.type && existing.type !== "noul"
          ? existing.type === "choice"
            ? Object.entries(existing.criteria)
            : existing.criteria.map((description, i) => [
                "",
                description,
                String(i),
              ])
          : [
              ["", ""],
              ["", ""],
            ];
      const entries = saved?.entries
        ? (JSON.parse(saved.entries) as string[][])
        : initial;
      container.innerHTML = `<p class="hint">${type === "choice" ? "Use at least two distinct option labels." : "Ordered levels · Lowest to highest"}</p><div class="criteria-rows"></div><button type="button" class="add-criterion primary">Add ${type === "choice" ? "option" : "level"}</button>`;
      const rows = container.querySelector(".criteria-rows")!;
      const append = (
        label: string,
        description: string,
        originalLevel?: string,
      ) => {
        const row = document.createElement("fieldset");
        if (originalLevel !== undefined)
          row.dataset.originalLevel = originalLevel;
        row.innerHTML = `${type === "choice" ? "<label>Option label<input data-option-label required></label>" : ""}<label>${type === "choice" ? "Description" : "Level description"}<textarea data-option-description rows="3"></textarea></label><button type="button" class="danger">Remove ${type === "choice" ? "option" : "level"}</button>`;
        const labelInput = row.querySelector<HTMLInputElement>("input");
        if (labelInput) fill(labelInput, label);
        fill(row.querySelector("textarea")!, description);
        row.querySelector("button")!.onclick = () => {
          row.remove();
          remember();
        };
        rows.append(row);
        if (type === "score") {
          const legend = document.createElement("legend");
          row.prepend(legend);
          for (const direction of ["up", "down"] as const) {
            const button = document.createElement("button");
            button.type = "button";
            button.textContent = `Move ${direction}`;
            button.onclick = () => {
              if (direction === "up" && row.previousElementSibling)
                rows.insertBefore(row, row.previousElementSibling);
              else if (direction === "down" && row.nextElementSibling)
                rows.insertBefore(row.nextElementSibling, row);
              remember();
              button.focus();
            };
            row.append(button);
          }
        }
      };
      const values = () =>
        [...rows.querySelectorAll("fieldset")].map((row) => [
          read(row.querySelector("input")),
          read(row.querySelector("textarea")),
          row.dataset.originalLevel ?? "",
        ]);
      const remember = () => {
        const entries = values();
        primitiveDrafts.set(type, { entries: JSON.stringify(entries) });
        // Compare row identity, since a level can move and be rewritten in
        // the same edit. Moving it back restores the original order.
        if (type === "score")
          scoreLevelsChanged = entries.some(
            ([, , original], i) => original !== String(i),
          );
        rows.querySelectorAll("fieldset").forEach((row, index) => {
          if (type === "score")
            row.querySelector("legend")!.textContent = `Level ${index}`;
          else
            row
              .querySelector(".danger")!
              .setAttribute("aria-label", `Remove option ${index + 1}`);
        });
      };
      entries.forEach(([label, description, original]) =>
        append(label, description, original),
      );
      remember();
      container.oninput = remember;
      container.querySelector<HTMLButtonElement>(".add-criterion")!.onclick =
        () => {
          append("", "");
          remember();
          rows.lastElementChild
            ?.querySelector<HTMLElement>("input,textarea")
            ?.focus();
        };
      structuredCriteria = () => {
        const entries = values();
        if (entries.length < 2)
          throw Error("Keep at least two options or levels.");
        if (
          type === "choice" &&
          (entries.some(([label]) => !label.trim()) ||
            new Set(entries.map(([label]) => label)).size !== entries.length)
        )
          throw Error("Option labels must be nonempty and distinct.");
        return type === "choice"
          ? Object.fromEntries(
              entries.map(([label, description]) => [label, description]),
            )
          : entries.map(([, description]) => description);
      };
    }
  };
  if (kind === "question") {
    if (existing && "instructions" in existing) {
      set("type", existing.type);
      set("instructions", existing.instructions);
      primitiveDrafts.set(
        existing.type,
        existing.type === "noul"
          ? {
              yes: existing.yes ?? "",
              no: existing.no ?? "",
              threshold: String(existing.threshold ?? 0.5),
            }
          : {
              criteria:
                existing.type === "score"
                  ? existing.criteria.join("\n")
                  : Object.entries(existing.criteria)
                      .map(
                        ([label, description]) => `${label} | ${description}`,
                      )
                      .join("\n"),
            },
      );
    }
    primitive();
    if (existing && "instructions" in existing) {
      const instructions = form.querySelector<HTMLTextAreaElement>(
        '[name="instructions"]',
      )!;
      const references = document.createElement("div");
      instructions.after(references);
      const update = () => {
        references.innerHTML = questionReferencesMarkup(
          instructions.value,
          existing,
          fields,
        );
      };
      instructions.addEventListener("input", update);
      update();
    }
    form
      .querySelector<HTMLSelectElement>('[name="type"]')!
      .addEventListener("change", primitive);
  }
  dialog
    .querySelector("#cancel-authoring")!
    .addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => dialog.remove(), { once: true });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    try {
      const get = (key: string, trim = false) =>
        read(form.elements.namedItem(key) as Control | null, trim);
      const id =
        existing?.id ??
        (kind === "question"
          ? `question_${crypto.randomUUID().replaceAll("-", "")}`
          : crypto.randomUUID());
      let value: Question | Case;
      if (kind === "question") {
        const base = {
          id,
          name: get("name", true),
          instructions: get("instructions", true),
        };
        const type = get("type");
        const lines = get("criteria")
          .split("\n")
          .map((l) => l.trim())
          .filter(Boolean);
        if (type === "choice") {
          const entries = lines.map((line) => {
            const split = line.indexOf("|");
            return [
              split < 0 ? line : line.slice(0, split).trim(),
              split < 0 ? "" : line.slice(split + 1).trim(),
            ];
          });
          if (
            !structuredCriteria &&
            (entries.length < 2 ||
              new Set(entries.map((e) => e[0])).size !== entries.length)
          )
            throw Error("Add at least two distinct option labels.");
          value = {
            ...base,
            type: "choice",
            criteria: structuredCriteria
              ? (structuredCriteria() as Record<string, string>)
              : Object.fromEntries(entries),
          };
        } else if (type === "score") {
          if (!structuredCriteria && lines.length < 2)
            throw Error("Add at least two ordered levels.");
          value = {
            ...base,
            type: "score",
            criteria: structuredCriteria
              ? (structuredCriteria() as string[])
              : lines,
          };
        } else
          value = {
            ...base,
            type: "noul",
            yes: get("yes"),
            no: get("no"),
            threshold: Number(get("threshold")),
          };
      } else {
        value = {
          id,
          name: get("name", true),
          state:
            state.kind === "fields"
              ? state.apply(fields.map((_, i) => get(`state_${i}`)))
              : state.apply(get("state")),
          expectations: {},
        };
        const c = value as Case;
        suite.questions.forEach((q, i) => {
          const expected = get(`expected_${i}`);
          if (expected !== "")
            c.expectations[q.id] = {
              value:
                q.type === "noul"
                  ? expected === "0"
                  : q.type === "choice"
                    ? Object.keys(q.criteria)[Number(expected)]
                    : Number(expected),
              rationale: get(`rationale_${i}`),
              ...(q.type === "score" && get(`tolerance_${i}`) !== ""
                ? { tolerance: Number(get(`tolerance_${i}`)) }
                : {}),
            };
        });
      }
      commit(
        value,
        "type" in value && value.type === "score" && scoreLevelsChanged,
      );
      dialog.close();
    } catch (error) {
      const message = dialog.querySelector<HTMLElement>("#authoring-error")!;
      message.textContent = (error as Error).message;
      message.focus();
    }
  });
  return dialog;
}
