import { createHash } from "node:crypto";
import type { Question, RunDefinitionFingerprint, Suite } from "./types.js";

function digest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function criteria(question: Question) {
  if (question.type === "choice")
    return Object.entries(question.criteria).sort(([a], [b]) =>
      a.localeCompare(b),
    );
  if (question.type === "score") return question.criteria;
  return { yes: question.yes, no: question.no };
}

/** Compact comparison metadata; saved run definitions remain the source of truth. */
export function definitionFingerprint(suite: Suite): RunDefinitionFingerprint {
  const ordered = [...suite.questions].sort((a, b) => a.id.localeCompare(b.id));
  return {
    membership: digest(ordered.map(({ id }) => id)),
    questions: Object.fromEntries(
      ordered.map((question) => [
        question.id,
        {
          type: question.type,
          name: digest(question.name),
          instructions: digest(question.instructions),
          criteria: digest(criteria(question)),
            options:
              question.type === "choice"
                ? Object.fromEntries(
                    Object.entries(question.criteria)
                      .sort(([a], [b]) => a.localeCompare(b))
                    .map(([label, description]) => [
                      label,
                      digest(description),
                    ]),
                )
              : null,
          rubric: question.type === "score" ? digest(question.criteria) : null,
          threshold:
            question.type === "noul" ? digest(question.threshold) : null,
        },
      ]),
    ),
  };
}
