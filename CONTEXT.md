# Jeval evaluation

A Jeval is a named experiment for testing typed judgments against independently reviewed examples.

## Language

**Jeval**:
A collection of typed primitives sharing case state, expected answers, and run history.
_Avoid_: primitive category (for the whole collection)

**Primitive**:
One Noul, Choice, or Score judgment within a Jeval, identified independently of its position in the collection. TypeSafe serializes primitives under its `questions` field.

**Case**:
An example containing shared state and expected answers for the primitives being tested.

**Expected answer**:
An independently reviewed label or numeric score and rationale used to assess a judgment's correctness. Score answers may include a tolerance defining an acceptable distance from the expected score.
_Avoid_: model prediction

**Noul**:
A probability of yes from zero to one; the primitive's threshold converts that probability into a yes/no judgment.
_Avoid_: confidence score

**Choice**:
A judgment selecting one option from a named set, accompanied by a probability distribution across the options and a confidence value.
_Avoid_: yes/no probability

**Score**:
A numeric judgment on an ordered rubric whose levels run from zero upward, accompanied by a probability distribution across those levels.

**Request trace**:
The preserved input, response, resources, and failure information for one judgment request, which can contain answers to several primitives.

**Answer failure**:
A missing or unusable answer to one primitive; other answers from the same request may remain usable.

**Run**:
An execution of a saved Jeval with a preserved definition and case snapshot.

**Primitive definition**:
The saved type, name, instructions, criteria, and primitive-specific settings that determine how a primitive is judged.

**Run history**:
The chronological collection of saved Runs for one Jeval, used to inspect trends, compare comparable Runs, and diagnose Case-level changes.

**Partial success**:
A finished run containing usable answers and one or more execution or answer failures; an incorrect judgment is still a usable answer.

**Full failure**:
A finished run with no usable answers.

**Best run**:
A fully successful run ranked by accuracy, then lower Brier error, among runs with the same primitive IDs, types, option labels or ordered rubric levels, case states, and expected answers including tolerances. Equal metrics favor the newest run, then its stable identifier.

**Draft**:
An unsaved Jeval definition that remains available while moving between Jevals; runs use saved definitions.
