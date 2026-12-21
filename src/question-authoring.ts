import type { Suite, Question } from "./types.js";
import { validateSuite } from "./questions.js";

/** Wording and threshold edits can coexist with independent Case edits.
 * Changes to the meaning of an expected answer need a joint review. */
export function sameAnswerStructure(left: Suite, right: Suite) {
  if (left.questions.length !== right.questions.length) return false;
  return left.questions.every((before) => {
    const after = right.questions.find((q) => q.id === before.id);
    if (!after || before.type !== after.type) return false;
    if (before.type === "choice" && after.type === "choice")
      return (
        JSON.stringify(Object.keys(before.criteria).sort()) ===
        JSON.stringify(Object.keys(after.criteria).sort())
      );
    if (before.type !== "score" || after.type !== "score") return true;
    if (scoreStructureChanged(before, after)) return false;
    if (JSON.stringify(before.criteria) === JSON.stringify(after.criteria))
      return true;
    // Saved rubrics have no row IDs. A rewrite can hide a move, so do not
    // transfer changed numeric labels between different rubric revisions.
    const labels = (suite: Suite) =>
      new Map(
        suite.cases.flatMap((item) => {
          const answer = item.expectations[before.id];
          return answer ? [[item.id, answer] as const] : [];
        }),
      );
    const a = labels(left),
      b = labels(right);
    return (
      a.size === b.size &&
      [...a].every(
        ([id, answer]) =>
          answer.value === b.get(id)?.value &&
          answer.tolerance === b.get(id)?.tolerance,
      )
    );
  });
}

function scoreStructureChanged(before: Question, after: Question) {
  return (
    before.type === "score" &&
    after.type === "score" &&
    (before.criteria.length !== after.criteria.length ||
      (JSON.stringify(before.criteria) !== JSON.stringify(after.criteria) &&
        JSON.stringify([...before.criteria].sort()) ===
          JSON.stringify([...after.criteria].sort())))
  );
}

/** Shared authoring transaction: either primitive edits and answer invalidation commit together,
 * or an invalid draft leaves the caller's suite untouched. Saved Run snapshots are never edited. */
export function replaceQuestions(
  suite: Suite,
  questions: Question[],
  structuralIds: string[] = [],
): void {
  const next = structuredClone({ ...suite, questions });
  for (const before of suite.questions) {
    const after = next.questions.find((q) => q.id === before.id);
    const clear =
      !after ||
      before.type !== after.type ||
      structuralIds.includes(before.id) ||
      scoreStructureChanged(before, after);
    for (const c of next.cases) {
      const expected = c.expectations[before.id];
      if (
        clear ||
        (after?.type === "choice" &&
          expected &&
          !Object.hasOwn(after.criteria, String(expected.value)))
      )
        delete c.expectations[before.id];
    }
  }
  // Primitive authoring must not reject unrelated, temporarily incomplete form fields.
  const valid = validateSuite({
    name: "Primitive authoring",
    model: "Primitive authoring",
    questions: next.questions,
    cases: next.cases.map((c) => ({
      id: c.id,
      name: "Case",
      state: "",
      expectations: c.expectations,
    })),
  });
  suite.questions = valid.questions;
  // Keep case objects mounted in the browser; commit only reviewed answer changes.
  for (let i = 0; i < suite.cases.length; i++)
    suite.cases[i].expectations = valid.cases[i].expectations;
}
export function upsertQuestion(
  suite: Suite,
  question: Question,
  structural = false,
): void {
  const index = suite.questions.findIndex((q) => q.id === question.id);
  const next = structuredClone(suite.questions);
  if (index < 0) next.push(question);
  else next[index] = question;
  replaceQuestions(suite, next, structural ? [question.id] : []);
}
export function removeQuestion(suite: Suite, id: string): void {
  if (!suite.questions.some((q) => q.id === id))
    throw Error("Primitive not found.");
  replaceQuestions(
    suite,
    suite.questions.filter((q) => q.id !== id),
  );
}
export function editQuestion(
  suite: Suite,
  id: string,
  edit: (q: Question) => void,
  structural = false,
): void {
  const next = structuredClone(suite.questions),
    q = next.find((q) => q.id === id);
  if (!q) throw Error("Primitive not found.");
  edit(q);
  replaceQuestions(suite, next, structural ? [id] : []);
}
