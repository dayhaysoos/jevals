# Jeval evaluation

These terms clarify the editing and comparison workflows described in [the domain model](CONTEXT.md).

## Language

**Draft edit**

A proposed change to a Jeval's settings, State fields, Cases or Primitives. Applying it changes the current Draft, and canceling it leaves the Draft untouched.

**Draft conflict**

Competing edits that require the author to choose between the Draft and the Saved Jeval. When mixing versions could change the meaning of an expected answer, the author chooses the Primitives and Cases together.

**Draft review**

A comparison of a Draft with a newer Saved Jeval after a rejected Save. Applying a review updates the Draft and leaves the next Save or Run to the author.

**Saved Jeval**

The most recently saved definition, Cases and expected answers of a Jeval. Each Run preserves the saved version it uses.

**Run admission**

The point at which a Jeval is accepted for execution and its definition and Cases are fixed for that Run.

**Answer availability**

A Case is pending while its Run is active and its request has yet to return. Once it returns, each Primitive can have a usable answer or an answer failure independently. A Case with no result when the Run ends is unavailable.

**State field**

A named part of the shared Case state. Its key identifies a value in the Case, and its label describes the value to the reviewer. An absent optional field differs from a field containing empty text.

**Comparison baseline**

The nearest earlier Run with the same dataset as the selected Run. A partial or failed Run can serve as the baseline, but changes can only be judged where both Runs have comparable evidence.

**Comparable Cases**

For a given Primitive, the same Cases must contribute usable answers to both Runs for their average errors to be comparable. A partial Run can still provide evidence about individual Cases.

**Run number**

The chronological position of a Run within its Jeval, counting from one across all datasets. Positions are provisional while older Runs are still loading.

**Change in error**

The difference from the comparison baseline in Brier error for Noul and Choice or absolute error for Score. Error can decrease while the judgment stays correct.

**Request measurements**

Each Case shares one request across its Primitives. Cost and summed latency cover a whole Run only when every Case has a measurement for that resource. A failed request can still have measured latency.

**Token usage**

Input and output tokens belong to a Case’s request and are shared by its Primitives. A reported zero is a measurement. When a count is missing, the sum of reported counts is only a subtotal.

**Noul decision**

A Noul answer predicts Yes when its probability of Yes meets or exceeds the threshold saved with that Run. Rounding for display never changes the decision.

**Near threshold**

A correct Noul answer whose probability of Yes is within ten percentage points of that Run’s threshold, including exactly ten points. An incorrect judgment is a miss even when close to the threshold.
