import type { Case, StateField, Suite } from "./types.js";
import { validateSuite } from "./questions.js";
import { stateErrors, stateObject } from "./state-schema.js";

// Textareas expose LF even when the saved provider input contains CR or CRLF.
function editableText(value: string) {
  return value.replace(/\r\n?/g, "\n");
}

/** Keep the exact saved state for a rename or an undone edit. Only new
 * Cases inherit defaults. Existing Cases may omit optional State fields. */
export function caseStateEdit(fields: StateField[], saved?: string) {
  const original = saved === undefined ? {} : stateObject(saved);
  if (
    !fields.length ||
    !original ||
    fields.some(
      ({ key }) =>
        Object.hasOwn(original, key) && typeof original[key] !== "string",
    )
  ) {
    const text = editableText(saved ?? "");
    return {
      kind: "text" as const,
      text,
      apply: (value: string) => (value === text ? (saved ?? "") : value),
    };
  }
  const values = fields.map(({ key, defaultValue }) =>
    editableText(
      saved === undefined
        ? defaultValue
        : Object.hasOwn(original, key)
          ? String(original[key])
          : "",
    ),
  );
  return {
    kind: "fields" as const,
    values,
    apply(edited: string[]) {
      const changes = fields.flatMap(({ key }, i) =>
        saved !== undefined && edited[i] === values[i]
          ? []
          : [[key, edited[i]]],
      );
      if (saved !== undefined && !changes.length) return saved;
      return JSON.stringify(
        { ...original, ...Object.fromEntries(changes) },
        null,
        2,
      );
    },
  };
}

/** A form validates just this Case, even when unrelated fields are incomplete. */
export function validateDraftCase(suite: Suite, value: Case) {
  if (suite.cases.length >= 100 && !suite.cases.some((c) => c.id === value.id))
    throw Error("A Jeval can have at most 100 cases.");
  const draft = {
    name: "Case authoring",
    model: "Case authoring",
    questions: suite.questions.map((q) => ({ ...q, name: "Primitive" })),
    stateSchema: suite.stateSchema ?? [],
    cases: [value],
  };
  validateSuite(draft);
  const errors = stateErrors(draft);
  if (errors.length) throw Error(errors.join(" "));
}

export function upsertCase(suite: Suite, value: Case) {
  const index = suite.cases.findIndex((item) => item.id === value.id);
  if (index < 0) return suite.cases.push(value) - 1;
  suite.cases[index] = value;
  return index;
}

export function removeCase(suite: Suite, id: string) {
  const index = suite.cases.findIndex((item) => item.id === id);
  if (index < 0) throw Error("Case not found.");
  suite.cases.splice(index, 1);
}
