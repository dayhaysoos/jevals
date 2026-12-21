# Jev / Jevals experiment plan

Status: planning only. Test area 6 is added; no new Jeval or paid run has been created by this update. The previous résumé app experiment remains parked. This plan does not authorize rewriting either that app or Sift.

## Test areas

Keep the original five areas and their numbering. Area 6 is the sixth addition, but finding relevant text logically precedes classifying selected text in the eventual workflow.

| Area | Judgment to test independently | Input | Proposed primitive |
| --- | --- | --- | --- |
| 1. Classify job text | Required qualification, preference, responsibility, other content, or mixed/unclear? | Full job description and one identified passage | Choice |
| 2. Assess one requirement | Fully supported, partially supported, not documented, or unclear? | Full résumé, full job description, and one independently reviewed requirement | Choice |
| 3. Identify supporting evidence | Does this résumé passage support any part of the requirement? | Requirement, job/résumé context, and one identified résumé passage | Noul |
| 4. Identify central requirements | Does this requirement define a central function of the role? | Job description and one requirement | Noul |
| 5. Assess transferable evidence | Transferable capability, merely adjacent experience, or no relevant connection? | One unmet requirement and documented candidate experience | Choice |
| 6. Extract relevant job-description information | Did we find all relevant source passages without irrelevant inclusions or lost meaning? | One complete job description; candidates generated from the whole source in code | Batched passage Choices, source selection in code, and an independent document-level review |

Logical workflow: area 6 supplies source-backed passages to area 1 and later requirement/evidence tests. Area 6 may reuse area 1's classifier, but its success criterion is extraction coverage, not classification accuracy on selected inputs. Areas 2–5 continue to use reviewed inputs when tested independently, so upstream errors do not obscure their results. This diagram of dependencies does not require a separate API call for every area.

## Evidence established so far

The user reports that the passage-classification experiment matched all nine authored expected answers. This included a passage from a non-engineering Staff Assistant posting without a helpful qualifications heading. Each input contained the full job description plus a manually selected passage. No résumé information was involved.

This establishes agreement on those nine authored classification cases. It does not establish automatic discovery of every relevant statement, extraction coverage, or general reliability. This plan update did not rerun or independently inspect that experiment's saved results.

## Area 6: full-document passage extraction

### Scope and output

Use one complete job description. Return original source passages containing candidate qualifications, preferences, and work responsibilities, with enough attached source context to interpret them. Exclude company background, compensation, and benefits from target content. Do not compare a résumé, assess candidate fit, or generate rewritten requirements.

Each returned item should retain:

- Stable passage ID and original source character range(s).
- Exact original passage text, including punctuation and qualifiers.
- Source-backed context references, such as an enclosing heading or a lead-in sentence; context is separate from the target passage.
- Selected classification plus the raw probabilities and confidence for inspection.

Preserve required versus preferred language, alternatives, durations, exceptions, and the distinction between examples and mandatory lists. For example, a list introduced by “such as” must keep that lead-in. Do not split “degree or equivalent experience” into two mandatory requirements. A mixed required/preferred passage may remain mixed; do not force the entire passage into a single obligation.

### Establish the answer key before any Jev run

1. Select and freeze the complete source document. Record its source/version and hash. No specific document is selected by this plan update.
2. Read the whole document independently of Jev's output and author the expected relevant passages as source ranges and exact quotes. Include the context each needs, its expected category or mixed status, and a short rationale. Do not derive this list from the segmenter's candidate list either: that would hide segmentation omissions.
3. Review that list before running. Record the reviewer and review status. An agent-authored proposal is not automatically human-reviewed ground truth. Resolve genuine ambiguity explicitly rather than forcing a convenient label.
4. Record excluded background/compensation/benefit spans and any legitimate repeated statements. Preserve this baseline after seeing predictions; corrections require a documented source-based reason and a new version.
5. Map the expected ranges onto the automatically produced candidates. Record any expectation no candidate can preserve completely. This is a segmentation finding, not something to repair silently with a hand-selected passage.

### Initial implementation to test

1. **Segment the entire source in code.** Use paragraph and explicit bullet boundaries; retain wrapped continuation lines within the same block. Keep offset mappings and all nonblank text represented, including irrelevant content. Do not prefilter by keywords or helpful headings, and do not split on commas, “and,” or “or.” Keep unstructured paragraphs intact for this first variant. These are proposed rules to test, not an assumption that all job descriptions follow them.
2. **Make candidates addressable.** Build state containing `jobDescription` and `passages`, with each passage's ID, original text, and offsets. Never include the expected answers or their rationales in model state.
3. **Ask one Choice per candidate, in the same request.** Each instruction explicitly references its passage path; a question ID alone does not tell Jev what to evaluate. Use the existing passage-classification definition unchanged where possible, record its exact version, and supply the full document as context. Changing that definition is a separately identified variant.
4. **Select original text in code.** Return source slices classified as required qualification, preference, or responsibility. Preserve original order. Keep mixed/unclear results visible in a separate review set rather than silently discarding them or calling them successful extractions. Retain raw outputs before any filtering. Do not silently remove repeated source statements or clip irrelevant clauses from mixed blocks.
5. **Reconcile the assembled output with the independent expected list.** Count misses caused by segmentation separately from misses caused by Jev or selection code. Correct per-candidate labels alone are insufficient.

Initial target: one request for all candidate classifications if the document/question payload fits the provider limits. Measure actual requests, latency, tokens, and estimated cost; do not promise constant cost or silently truncate candidates.

If hard wrapping or ambiguous boundaries break complete requirements, record that failure first. A later controlled variant can use the documented structure-recovery pattern: Noul judgments on adjacent line continuations, code assembles blocks, then a second request classifies those blocks. The second request is necessary because its blocks depend on the first answers. That extra stage is not part of the initial baseline.

### Separate Jevals experiment

Planned name: **Job description extraction — document 01**. Keep it separate from the nine-case passage-classification Jeval.

Use one case for the complete document and a fixed set of Choice questions, one per automatically generated passage. Jevals already sends all questions for a case in one provider request. Derive the per-question expected labels from the independently reviewed source answer key, including irrelevant candidates, and keep rationales outside model state. The source segments are intermediate data produced by code, not manually chosen inputs.

Save the document, segmentation version, frozen question definition, answer-key review status, and exact run identity with the experiment artifacts. Different segmentation variants need separately identified definitions; do not call runs directly comparable merely because both achieved high classification accuracy.

Jevals' current primitive metrics do not automatically measure document-level extraction coverage. Initially use its saved/exported answers plus a small source-selection/reconciliation artifact and a manual review table. Do not extend the workbench or existing app just to add these metrics. This is a planned procedure, not an implemented extractor or completed Jeval.

### Evaluate the assembled passages

| Check | What to record |
| --- | --- |
| Missing passages | Every expected source item absent or incomplete; report complete expected items recovered / total expected items. A fragment missing its qualifier is not complete recovery. |
| Irrelevant inclusions | Returned company background, compensation, benefits, or other out-of-scope text. Audit irrelevant clauses inside a broadly relevant paragraph as well as wholly irrelevant blocks. |
| Duplicates | Repeated output of the same source range, overlapping fragments, and repeated equivalent statements; distinguish extractor-created duplication from repetition already in the source. |
| Lost context | Detached headings/lead-ins, missing qualifiers, severed alternatives, examples treated as mandatory items, and required/preferred meaning lost through boundaries or attached context. |
| Source fidelity | Returned text must match its source ranges exactly. Any generated or rewritten wording fails this check. |
| Classification and uncertainty | Label agreement is diagnostic only; report mixed/unclear items and abstentions separately. They must not disappear from coverage accounting. |

Allow one returned block to cover multiple expected passages, or several blocks with explicit retained context to cover one expected passage, but verify complete meaning and do not double-count coverage. Returning the entire job description is not success: irrelevant inclusions and unusable boundaries still count against it.

For this first document, a clean initial result means all reviewed target items recovered completely, no unexplained irrelevant inclusions or output-created duplicates, exact source text, and preserved context. Otherwise report specific failures rather than a single reassuring accuracy number. Success on one document is an initial result only; it does not demonstrate extraction reliability across companies, roles, or document formats.

## Documented basis

- [TypeSafe primitives](https://docs.typesafe.ai/primitives): Choice selects supplied options; Noul and Score return typed judgments. These are not arbitrary-text generators. Independent questions can share a request and full state.
- [Structure recovery](https://docs.typesafe.ai/cookbooks/autoformat): Jev judges line continuation and block type; code reconstructs source-backed output. When reconstructed blocks depend on prior judgments, classification follows in a second request.
- Local [`RunExecutor`](../src/run-executor.ts): the current Jevals executor sends the case state and its defined questions together, preserving request/response traces.

The implementation above is an adaptation to test on job descriptions, not a claim that the cookbook has already validated job-description extraction.
