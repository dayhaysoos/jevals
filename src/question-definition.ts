import type { Question, RunDefinitionFingerprint, Suite } from "./types.js";

export type DefinitionChangeKind =
  | "membership"
  | "name"
  | "type"
  | "instructions"
  | "criteria"
  | "options"
  | "rubric"
  | "threshold";

export interface QuestionDefinitionChange {
  kind: DefinitionChangeKind;
  label: string;
  questionId?: string;
  before?: string;
  after?: string;
}

interface DefinitionValue {
  token: string;
  display?: string;
}

interface NormalizedQuestionDefinition {
  displayName: string;
  type: Question["type"];
  name: DefinitionValue;
  instructions: DefinitionValue;
  criteria: DefinitionValue | null;
  options: Record<string, DefinitionValue> | null;
  rubric: DefinitionValue | null;
  threshold: DefinitionValue | null;
}

interface NormalizedDefinition {
  membership: string;
  questions: Map<string, NormalizedQuestionDefinition>;
}

function stringify(value: unknown) {
  if (Array.isArray(value)) return value.join(" · ");
  if (value && typeof value === "object")
    return Object.entries(value)
      .map(([key, item]) => `${key}: ${item}`)
      .join(" · ");
  return String(value);
}

function value(token: string, display?: string): DefinitionValue {
  return { token, display };
}

function normalizeSuite(suite: Suite): NormalizedDefinition {
  const ordered = [...suite.questions].sort((a, b) => a.id.localeCompare(b.id));
  return {
    membership: JSON.stringify(ordered.map((question) => question.id)),
    questions: new Map(
      ordered.map((question) => [
        question.id,
        {
          displayName: question.name,
          type: question.type,
          name: value(question.name, question.name),
          instructions: value(question.instructions, question.instructions),
          criteria:
            question.type === "noul"
              ? value(
                  JSON.stringify({ yes: question.yes, no: question.no }),
                  stringify({ yes: question.yes, no: question.no }),
                )
              : null,
          options:
            question.type === "choice"
              ? Object.fromEntries(
                  Object.entries(question.criteria)
                    .sort(([a], [b]) => a.localeCompare(b))
                    .map(([label, description]) => [
                      label,
                      value(description, description),
                    ]),
                )
              : null,
          rubric:
            question.type === "score"
              ? value(
                  JSON.stringify(question.criteria),
                  stringify(question.criteria),
                )
              : null,
          threshold:
            question.type === "noul"
              ? value(String(question.threshold), String(question.threshold))
              : null,
        },
      ]),
    ),
  };
}

function normalizeFingerprint(
  fingerprint: RunDefinitionFingerprint,
  questions: Pick<Question, "id" | "name">[],
): NormalizedDefinition {
  const names = new Map(
    questions.map((question) => [question.id, question.name]),
  );
  return {
    membership: fingerprint.membership,
    questions: new Map(
      Object.entries(fingerprint.questions).map(([id, question]) => [
        id,
        {
          displayName: names.get(id) ?? id,
          type: question.type,
          name: value(question.name),
          instructions: value(question.instructions),
          criteria: value(question.criteria),
          options: question.options
            ? Object.fromEntries(
                Object.entries(question.options).map(([label, token]) => [
                  label,
                  value(token),
                ]),
              )
            : null,
          rubric: question.rubric ? value(question.rubric) : null,
          threshold: question.threshold ? value(question.threshold) : null,
        },
      ]),
    ),
  };
}

function same(before: DefinitionValue | null, after: DefinitionValue | null) {
  return before?.token === after?.token;
}

function descriptions(
  options: Record<string, DefinitionValue>,
  labels: string[],
  labelsChanged: boolean,
) {
  return labelsChanged
    ? Object.values(options).sort((a, b) => a.token.localeCompare(b.token))
    : labels.map((label) => options[label]);
}

function describe(values: DefinitionValue[]) {
  return values.every((item) => item.display === undefined)
    ? undefined
    : values.map((item) => item.display).join(" · ");
}

function compareDefinitions(
  before: NormalizedDefinition,
  after: NormalizedDefinition,
  membership?: { before?: string; after?: string },
): QuestionDefinitionChange[] {
  const changes: QuestionDefinitionChange[] = [];
  if (before.membership !== after.membership)
    changes.push({
      kind: "membership",
      label: "Primitive set changed",
      ...membership,
    });
  const ids = new Set([...before.questions.keys(), ...after.questions.keys()]);
  for (const id of ids) {
    const old = before.questions.get(id);
    const question = after.questions.get(id);
    if (!old || !question) continue;
    const add = (
      kind: DefinitionChangeKind,
      label: string,
      oldValue?: DefinitionValue | string,
      newValue?: DefinitionValue | string,
    ) => {
      const oldDisplay =
        typeof oldValue === "string" ? oldValue : oldValue?.display;
      const newDisplay =
        typeof newValue === "string" ? newValue : newValue?.display;
      changes.push({
        kind,
        label: `${question.displayName}: ${label}`,
        questionId: id,
        ...(oldDisplay === undefined ? {} : { before: oldDisplay }),
        ...(newDisplay === undefined ? {} : { after: newDisplay }),
      });
    };
    if (!same(old.name, question.name))
      add("name", "name changed", old.name, question.name);
    if (old.type !== question.type) {
      add("type", "primitive changed", old.type, question.type);
      continue;
    }
    if (!same(old.instructions, question.instructions))
      add(
        "instructions",
        "instructions changed",
        old.instructions,
        question.instructions,
      );
    if (question.type === "choice") {
      const oldOptions = old.options ?? {};
      const newOptions = question.options ?? {};
      const oldLabels = Object.keys(oldOptions).sort();
      const newLabels = Object.keys(newOptions).sort();
      const labelsChanged =
        JSON.stringify(oldLabels) !== JSON.stringify(newLabels);
      if (labelsChanged)
        add(
          "options",
          "option labels changed",
          oldLabels.join(" · "),
          newLabels.join(" · "),
        );
      const oldDescriptions = descriptions(
        oldOptions,
        oldLabels,
        labelsChanged,
      );
      const newDescriptions = descriptions(
        newOptions,
        newLabels,
        labelsChanged,
      );
      if (
        JSON.stringify(oldDescriptions.map((item) => item.token)) !==
        JSON.stringify(newDescriptions.map((item) => item.token))
      )
        add(
          "criteria",
          "option descriptions changed",
          describe(oldDescriptions),
          describe(newDescriptions),
        );
    } else if (question.type === "score") {
      if (!same(old.rubric, question.rubric))
        add("rubric", "rubric changed", old.rubric!, question.rubric!);
    } else {
      if (!same(old.criteria, question.criteria))
        add("criteria", "criteria changed", old.criteria!, question.criteria!);
      if (!same(old.threshold, question.threshold))
        add(
          "threshold",
          "threshold changed",
          old.threshold!,
          question.threshold!,
        );
    }
  }
  return changes;
}

/** Primitive-aware Question-definition changes for the detailed Run inspector. */
export function questionDefinitionChanges(
  before: Suite,
  after: Suite,
): QuestionDefinitionChange[] {
  const previous = new Map(
    before.questions.map((question) => [question.id, question]),
  );
  const current = new Map(
    after.questions.map((question) => [question.id, question]),
  );
  const removed = before.questions.filter(
    (question) => !current.has(question.id),
  );
  const added = after.questions.filter(
    (question) => !previous.has(question.id),
  );
  return compareDefinitions(normalizeSuite(before), normalizeSuite(after), {
    before: removed.length
      ? `Removed ${removed.map((question) => question.name).join(", ")}`
      : undefined,
    after: added.length
      ? `Added ${added.map((question) => question.name).join(", ")}`
      : undefined,
  });
}

/** Compact adapter over saved fingerprints; labels match detailed semantics. */
export function fingerprintDefinitionChanges(
  before: RunDefinitionFingerprint,
  after: RunDefinitionFingerprint,
  questions: Pick<Question, "id" | "name">[],
): QuestionDefinitionChange[] {
  return compareDefinitions(
    normalizeFingerprint(before, questions),
    normalizeFingerprint(after, questions),
  );
}
