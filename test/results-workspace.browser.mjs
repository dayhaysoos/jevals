// Isolated synthetic history; no provider calls or personal data.
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { holdResponse } from "./workbench-races.mjs";
import { failedAnswers } from "../src/questions.ts";
import { Store } from "../src/store.ts";

const dir = mkdtempSync(join(tmpdir(), "jevals-results-test-"));
const db = join(dir, "test.sqlite");
const store = new Store(db, { starter: false });
const suite = {
  name: "Mixed result workspace",
  model: "synthetic",
  stateSchema: [],
  questions: [
    {
      id: "score",
      name: "Evidence depth",
      type: "score",
      instructions: "Rate evidence",
      criteria: ["None\nNo evidence", "Partial", "Direct"],
    },
    {
      id: "yes",
      name: "Demonstrated?",
      type: "noul",
      instructions: "Is it shown?",
      yes: "Shown",
      no: "Not shown",
      threshold: 0.5,
    },
    {
      id: "kind",
      name: "Category",
      type: "choice",
      instructions: "Classify",
      criteria: { A: "Alpha\nIncludes details | preserved", B: "Beta" },
    },
  ],
  cases: ["a", "b"].map((id) => ({
    id,
    name: `Case ${id}`,
    state: `Synthetic input ${id}`,
    expectations: {
      score: { value: 0, tolerance: 0.5, rationale: "None" },
      yes: { value: false, rationale: "Absent" },
      kind: { value: "A", rationale: "Alpha" },
    },
  })),
};
const evaluation = store.create(suite);
for (let i = 1; i <= 12; i++)
  store.saveRun({
    id: `r${i}`,
    evaluationId: evaluation.id,
    suite,
    datasetKey: "same",
    status: "complete",
    createdAt: new Date(Date.UTC(2026, 8, i)).toISOString(),
    results: suite.cases.map((c) => ({
      case: c,
      answers: {
        score: {
          type: "score",
          score: 1 / i,
          probabilities: { 0: 1 - 1 / i, 1: 1 / i, 2: 0 },
          confidence: 0.9,
          correct: i >= 2,
          error: null,
        },
        yes: { type: "noul", probability: 0.1, correct: true, error: null },
        kind: {
          type: "choice",
          choice: "A",
          probabilities: { A: 0.9, B: 0.1 },
          confidence: 0.9,
          correct: true,
          error: null,
        },
      },
      request: { synthetic: true },
      response: { synthetic: true },
      error: null,
      inputTokens: 10,
      outputTokens: 5,
      latencyMs: 1,
      cost: 0,
    })),
  });
const schemaEvaluation = store.create({
  ...structuredClone(suite),
  name: "Schema editing fixture",
  stateSchema: [
    {
      key: "text",
      label: "Shared text",
      type: "long-text",
      required: true,
      defaultValue: "",
    },
  ],
  cases: [
    {
      ...structuredClone(suite.cases[0]),
      state: JSON.stringify({
        text: "Original\nMultiline text",
        extra: { untouched: true },
      }),
    },
  ],
});
// Preserve a Run before editing the Case and its schema in the browser.
const mixed = store.selectedRun("r12", evaluation.id).run;
store.saveRun({
  ...mixed,
  id: "saved-input",
  evaluationId: schemaEvaluation.id,
  datasetKey: "saved-input",
  suite: schemaEvaluation.suite,
  results: [
    {
      ...mixed.results[0],
      case: schemaEvaluation.suite.cases[0],
      request: { synthetic: true },
      response: { synthetic: true },
    },
  ],
});
// The database already contains another Jeval's Runs. This history spans
// two datasets, each wide enough to scroll independently.
const review = store.create({
  ...structuredClone(suite),
  name: "History review",
});
for (let i = 1; i <= 24; i++) {
  const run = store.selectedRun("r12", evaluation.id).run;
  const threshold = i === 11 ? 0.7 : 0.8;
  run.suite.questions[1].threshold = threshold;
  if (i > 12) {
    run.suite.cases[0].id = "c";
    run.suite.cases[0].name = "Case c";
  }
  store.saveRun({
    ...run,
    id: "n" + i,
    evaluationId: review.id,
    datasetKey: i > 12 ? "second" : "first",
    results: run.results.map((row, j) => ({
      ...row,
      case: run.suite.cases[j],
      request: { synthetic: true },
      response: { synthetic: true },
      answers: {
        ...row.answers,
        yes: { ...row.answers.yes, probability: i === 11 ? 0.6 : 0.7 },
      },
    })),
  });
}
const evidence = store.create({
  ...structuredClone(suite),
  name: "Reported usage",
});
for (const [id, probability, failedIndex] of [
  ["above", 0.501, null],
  ["below", 0.499, 1],
  ["opposite", 0.9, 0],
]) {
  const current = store.selectedRun("r12", evaluation.id).run;
  store.saveRun({
    ...current,
    id,
    evaluationId: evidence.id,
    suite: evidence.suite,
    status: failedIndex === null ? "complete" : "failed",
    results: current.results.map((row, i) => {
      const failed = i === failedIndex;
      return {
        ...row,
        request: { synthetic: true },
        response: failed ? null : { synthetic: true },
        answers: failed
          ? failedAnswers(suite, "Request failed")
          : {
              ...row.answers,
              yes: {
                ...row.answers.yes,
                probability,
                correct: probability < 0.5,
              },
            },
        ...(failed
          ? {
              inputTokens: null,
              outputTokens: null,
              cost: null,
              error: "Request failed",
            }
          : {}),
      };
    }),
  });
}
for (const [id, count] of [
  ["priced", 2],
  ["interrupted", 0],
  ["subtotal", 1],
]) {
  store.saveRun({
    ...mixed,
    id,
    evaluationId: evidence.id,
    suite: evidence.suite,
    status: count === 2 ? "complete" : "failed",
    results: mixed.results.slice(0, count).map((row) => ({
      ...row,
      request: { synthetic: true },
      response: { synthetic: true },
      cost: 0.01,
      latencyMs: 500,
    })),
  });
}
store.db.close();
const child = spawn(process.execPath, ["--import", "tsx", "src/dev.ts"], {
  env: {
    ...process.env,
    PORT: "4341",
    JEVALS_DB: db,
    JEVALS_SERVE_BUILD: "1",
    TYPESAFE_API_KEY: "",
    TYPESAFE_BASE_URL: "http://127.0.0.1:1",
  },
  stdio: "pipe",
});
async function holdRunSelection(page, runId) {
  const waiting = Promise.withResolvers();
  const release = Promise.withResolvers();
  const delivered = Promise.withResolvers();
  await page.route(
    `**/api/runs/${runId}/view`,
    async (route) => {
      const response = await route.fetch();
      waiting.resolve();
      await release.promise;
      await route.fulfill({ response });
      delivered.resolve();
    },
    { times: 1 },
  );
  await page.locator("#all-results-run").selectOption(runId);
  await waiting.promise;
  return async () => {
    release.resolve();
    await delivered.promise;
  };
}

async function checkDialogNavigation(page, origin) {
  const base = origin + "/evaluations/" + evaluation.id;
  const definition = base + "/definition";
  const results = base + "/results?run=r12";
  const openDialog = page.locator("#sidebar-create");
  const prompts = [];
  page.on("dialog", async (dialog) => {
    prompts.push(dialog.type());
    await dialog.accept();
  });
  await page.goto(results);
  await page.locator('[data-tab="cases"]').click();
  await page.waitForURL(base + "/cases");
  await page.locator('[data-tab="definition"]').click();
  await page.waitForURL(definition);
  await openDialog.click();
  const name = page.locator("#new-name");
  await name.fill("New work");
  const reads = [];
  const count = (request) => {
    if (request.url().includes("/api/evaluations/" + evaluation.id))
      reads.push(request.url());
  };
  page.on("request", count);
  await page.goBack();
  await page.goBack();
  await page.goForward();
  assert.equal(page.url(), base + "/cases");
  assert.equal(await name.inputValue(), "New work");
  assert.deepEqual(reads, []);
  await page.keyboard.press("Escape");
  await page.waitForSelector("#edit-case-a");
  page.off("request", count);
  assert.equal(reads.length, 1);
  assert.equal(await page.locator("#retry-location").count(), 0);

  // A read can also start before the dialog opens.
  const target = origin + "/api/evaluations/" + evaluation.id;
  const delayed = await holdResponse(page, target, "GET");
  const delivered = page.waitForResponse(target);
  try {
    await page.goForward();
    await delayed.entered;
    await page.locator("#sidebar-glossary").click();
  } finally {
    delayed.release();
  }
  await (await delivered).finished();
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
  await page.keyboard.press("Escape");
  await page.waitForSelector('[data-suite="name"]');
  assert.equal(page.url(), definition);
  assert.equal(await page.locator("#retry-location").count(), 0);
  for (const field of ["#new-name", "#new-description", null]) {
    await openDialog.click();
    if (field) await page.locator(field).fill("Unsaved input");
    await page.reload();
    await openDialog.waitFor();
    assert.deepEqual(prompts.splice(0), field ? ["beforeunload"] : []);
  }
  await openDialog.click();
  await name.fill("Discarded");
  await page.locator("#cancel-create").click();
  await page.reload();
  await openDialog.waitFor();
  assert.deepEqual(prompts, []);
  await page.locator('[data-tab="cases"]').click();
  await page.locator("#edit-case-a").click();
  await page.reload();
  await page.waitForSelector("#edit-case-a");
  assert.deepEqual(prompts, ["beforeunload"]);
  await page.close();
}

async function checkSaveFeedback(page, origin) {
  const list = origin + "/api/evaluations";
  const id = schemaEvaluation.id;
  await page.goto(origin + "/evaluations/" + id + "/definition");
  const name = page.locator('[data-suite="name"]');
  const notice = page.locator("#notice");
  for (const next of ["save", "run"]) {
    const confirmed = "Confirmed before " + next;
    await name.fill(confirmed);
    const held = await holdResponse(page, list, "GET");
    const first = page.waitForResponse(list);
    try {
      await page.locator("#save").click();
      await held.entered;
      await name.fill("");
      const rejected = page.waitForResponse(
        (r) => r.url() === list + "/" + id && r.request().method() === "PUT",
      );
      await page.locator("#" + next).click();
      assert.equal((await rejected).status(), 400);
      await notice.filter({ hasText: /Provide a name/ }).waitFor();
    } finally {
      held.release();
    }
    await (await first).finished();
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        ),
    );
    assert.match(await notice.innerText(), /Provide a name/);
    assert.equal(await name.inputValue(), "");
    assert.match(await page.locator("#save-state").innerText(), /Unsaved/);
    assert.equal(
      await page.locator(`.sidebar [data-evaluation="${id}"] span`).innerText(),
      confirmed,
    );
  }
  await page.close();
}

async function checkDraftReview(browser, origin) {
  const local = await browser.newPage();
  const remote = await browser.newPage();
  const url = origin + "/evaluations/" + evaluation.id + "/definition";
  const endpoint = origin + "/api/evaluations/" + evaluation.id;
  const writes = [];
  local.on("request", (request) => {
    if (request.method() === "PUT")
      writes.push(request.postDataJSON().revision);
    if (request.method() === "POST") writes.push(request.url());
  });
  const submit = async (page, expected, button = "#save") => {
    const response = page.waitForResponse(
      (r) => r.url() === endpoint && r.request().method() === "PUT",
    );
    await page.locator(button).click();
    const reply = await response;
    assert.equal(reply.status(), expected);
    await reply.finished();
    return reply;
  };
  try {
    await Promise.all([local.goto(url), remote.goto(url)]);
    const name = local.locator('[data-suite="name"]');
    const description = local.locator('[data-suite="description"]');
    const review = local.locator("#draft-conflicts");
    const preview = review.getByRole("button", {
      name: "Review latest changes",
    });
    const apply = review.getByRole("button", { name: "Apply review" });
    await name.fill("Local title");
    const original = await description.inputValue();
    await remote.locator('[data-suite="description"]').fill("From another tab");
    const saved = await submit(remote, 200);
    const revision = (await saved.json()).revision;
    await submit(local, 409);
    await preview.click();
    await apply.waitFor();
    assert.deepEqual(await review.locator("h3").allTextContents(), [
      "Name · Edited here",
      "Description · Changed elsewhere",
    ]);
    assert.match(await review.innerText(), /From another tab/);
    await review.getByRole("button", { name: "Cancel review" }).click();
    await preview.waitFor();
    assert.equal(await description.inputValue(), original);
    assert.equal(await name.inputValue(), "Local title");
    assert.deepEqual(writes, [revision - 1]);
    await local.locator('[data-tab="cases"]').click();
    await local.waitForURL("**/cases");
    await local.locator('[data-tab="definition"]').click();
    await local.waitForURL(url);
    await submit(local, 409, "#run");
    await preview.click();
    await apply.click();
    assert.equal(await description.inputValue(), "From another tab");
    assert.equal(await name.inputValue(), "Local title");
    assert.deepEqual(writes, [revision - 1, revision - 1]);

    // A third change after applying the review must still reject this Save.
    await remote.locator('[data-suite="name"]').fill("Remote title");
    await submit(remote, 200);
    await submit(local, 409);
    await preview.click();
    await apply.click();
    assert.deepEqual(await review.locator("pre").allTextContents(), [
      "Remote title",
      "Local title",
    ]);
    assert.ok(await local.locator("#save").isDisabled());
    assert.ok(await local.locator("#run").isDisabled());
    await review.getByRole("button", { name: "Keep my edit" }).click();
    assert.deepEqual(writes, [revision - 1, revision - 1, revision]);
    const confirmed = await (await submit(local, 200)).json();
    assert.equal(confirmed.suite.name, "Local title");
    assert.equal(confirmed.suite.description, "From another tab");
    assert.deepEqual(writes, [
      revision - 1,
      revision - 1,
      revision,
      revision + 1,
    ]);
  } finally {
    await local.close();
    await remote.close();
  }
}

async function checkUnrelatedPolling(page, origin) {
  await page.clock.install();
  const list = origin + "/api/evaluations";
  await page.route(list, async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    json.evaluations.find((item) => item.id === review.id).latestRun.status =
      "running";
    await route.fulfill({ response, json });
  });
  const quality = "**/noul-quality?*";
  let qualities = 0,
    selectedReads = 0;
  page.on("request", (request) => {
    if (request.url().includes("noul-quality")) qualities++;
    if (request.url().endsWith("/runs/r12/view")) selectedReads++;
  });
  const held = await holdResponse(page, quality, "GET");
  const tick = async () => {
    const poll = page.waitForResponse(list);
    await page.clock.runFor(1550);
    await (await poll).finished();
  };
  try {
    await page.goto(
      origin +
        "/evaluations/" +
        evaluation.id +
        "/results?run=r12&question=yes",
    );
    await held.entered;
    await page.locator(".comparison-history > summary").click();
    await tick();
    await tick();
  } finally {
    held.release();
  }
  await page.waitForSelector("[data-quality-run]");
  assert.deepEqual([qualities, selectedReads], [1, 0]);
  await page.route(
    "**/api/runs/r8/view",
    (route) => route.fulfill({ status: 503, json: { error: "Unavailable" } }),
    { times: 1 },
  );
  await page.locator("#all-results-run").selectOption("r8");
  await page.waitForSelector("#retry-run");
  await tick();
  await page.locator("#retry-run").click();
  await page.waitForURL("**/results?run=r8&question=yes");
  await page.close();
}

async function checkLocalLinks(page, origin) {
  const prompts = [];
  page.on("dialog", async (dialog) => {
    prompts.push(dialog.type());
    await dialog.dismiss();
  });
  await page.goto(
    origin + "/evaluations/" + evaluation.id + "/results?run=r12",
  );
  await page.locator('[data-tab="definition"]').click();
  const name = page.locator('[data-suite="name"]');
  await name.fill("Unsaved during diagnosis");
  await page.locator('[data-tab="results"]').click();
  await page
    .locator('[data-answer-question="yes"][data-answer-case="a"]')
    .click();
  await page.waitForSelector(".diagnosis-explanation");
  await page.waitForSelector("#run-inspector .comparison-baseline");
  const reads = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (request.isNavigationRequest() || path.startsWith("/api/"))
      reads.push(path);
  });
  const diagnosis = page.locator("#case-diagnosis");
  const before = page.url();
  await diagnosis.getByRole("link", { name: "View run details" }).click();
  await page.waitForURL(before + "#selected-run-results");
  await page.waitForSelector("#selected-run-results");
  await page.goBack();
  await page.waitForURL(before);
  assert.deepEqual(reads, []);
  const trace = diagnosis.getByRole("link", { name: "View request trace" });
  const destination = new URL(await trace.getAttribute("href"), origin);
  assert.equal(
    destination.search + destination.hash,
    "?run=r12&trace=a&question=yes#selected-run-results",
  );
  await trace.click();
  await page.waitForSelector("#trace pre");
  assert.equal(page.url(), destination.href);
  assert.deepEqual(prompts, []);
  assert.deepEqual(reads, ["/api/runs/r12/traces/a"]);
  await page.goBack();
  await page.waitForURL(before);
  await page.waitForSelector("#trace pre", { state: "detached" });
  await page.goForward();
  await page.waitForSelector("#trace pre");
  await page.locator('[data-tab="definition"]').click();
  assert.equal(await name.inputValue(), "Unsaved during diagnosis");
  await page.close();
}

async function checkPrimitiveRenames(page) {
  const origin = new URL(page.url()).origin;
  const original = structuredClone(suite);
  const [score, noul, choice] = original.questions;
  score.criteria[0] = "None\r\nNo evidence";
  noul.yes = "Shown\r\nin full";
  choice.instructions = "  Classify:\r\n what is important?\n";
  choice.criteria = { "very\nimportant": "two\r\nlines", B: "Other" };
  for (const item of original.cases)
    item.expectations.kind.value = "very\nimportant";
  const created = await page.request.post(origin + "/api/evaluations", {
    data: original,
  });
  assert.equal(created.status(), 201);
  const { id } = await created.json();
  await page.goto(origin + "/evaluations/" + id + "/definition");
  const dialog = page.locator("#authoring-dialog");
  for (const question of original.questions) {
    await page.locator("#edit-question-" + question.id).click();
    await dialog.locator('[name="name"]').fill("New " + question.name);
    if (question.type === "choice") {
      await dialog.locator('[name="type"]').selectOption("score");
      await dialog.locator('[name="type"]').selectOption("choice");
    }
    await dialog.getByRole("button", { name: "Apply changes" }).click();
    await dialog.waitFor({ state: "detached" });
  }
  const endpoint = origin + "/api/evaluations/" + id;
  const saved = page.waitForResponse(
    (r) => r.url() === endpoint && r.request().method() === "PUT",
  );
  await page.locator("#save").click();
  assert.equal((await saved).status(), 200);
  const { suite: edited } = await (await page.request.get(endpoint)).json();
  assert.deepEqual(edited.cases, original.cases);
  assert.deepEqual(
    edited.questions,
    original.questions.map((q) => ({
      ...q,
      name: "New " + q.name,
    })),
  );
}

async function checkCaseStateEdits(page) {
  const origin = new URL(page.url()).origin;
  const text = "First\r\nSecond";
  const fields = schemaEvaluation.suite.stateSchema;
  const optional = {
    ...fields[0],
    key: "notes",
    label: "Notes",
    required: false,
  };
  for (const stateSchema of [[], [...fields, optional]]) {
    const state = stateSchema.length
      ? JSON.stringify({ text, extra: 42 })
      : text;
    const created = await page.request.post(origin + "/api/evaluations", {
      data: { ...suite, stateSchema, cases: [{ ...suite.cases[0], state }] },
    });
    assert.equal(created.status(), 201);
    const { id } = await created.json();
    const endpoint = origin + "/api/evaluations/" + id;
    await page.goto(origin + "/evaluations/" + id + "/cases");
    const dialog = page.locator("#authoring-dialog");
    async function saveCase() {
      await dialog.getByRole("button", { name: "Apply changes" }).click();
      const saved = page.waitForResponse(
        (r) => r.url() === endpoint && r.request().method() === "PUT",
      );
      await page.locator("#save").click();
      assert.equal((await saved).status(), 200);
      await page.waitForFunction(
        () => !document.querySelector("#save-state").textContent.trim(),
      );
      return (await (await page.request.get(endpoint)).json()).suite.cases[0];
    }
    await page.locator("#edit-case-a").click();
    await dialog.locator('[name="name"]').fill("Renamed");
    const renamed = await saveCase();
    assert.equal(renamed.name, "Renamed");
    assert.equal(renamed.state, state);
    assert.deepEqual(renamed.expectations, suite.cases[0].expectations);
    if (stateSchema.length) {
      await page.locator("#edit-case-a").click();
      await dialog.locator('[name="state_0"]').fill("Changed");
      assert.deepEqual(JSON.parse((await saveCase()).state), {
        text: "Changed",
        extra: 42,
      });
    }
  }
}

async function checkRunEvidence(page) {
  const origin = new URL(page.url()).origin;
  await page.goto(
    origin + "/evaluations/" + evidence.id + "/results?run=interrupted",
  );
  await page.locator(".comparison-history > summary").click();
  await page.waitForSelector("#run-inspector .comparison-baseline");
  for (const [name, amount] of [
    ["Estimated cost", "$0.02000000"],
    ["Summed latency", "1.00s"],
  ]) {
    const row = page.locator("#run-inspector tr").filter({ hasText: name });
    assert.deepEqual(await row.locator("td").allTextContents(), [
      amount,
      "Unavailable",
      "—",
    ]);
  }
  assert.deepEqual(
    await page
      .locator(".run-facts dd")
      .allTextContents()
      .then((v) => v.slice(-2)),
    ["Unavailable", "Unavailable"],
  );
  assert.match(
    await page.locator(".run-technical-details").textContent(),
    /Unavailable summed request time · Unavailable estimated/,
  );
  await page.locator(".history-data > summary").click();
  const history = page.locator(".history-data tbody tr");
  const amounts = async (id) =>
    (
      await history
        .filter({ has: page.locator(`[data-history-run="${id}"]`) })
        .locator("td")
        .allTextContents()
    ).slice(-3);
  assert.deepEqual(await amounts("interrupted"), [
    "Unavailable",
    "Unavailable",
    "Unavailable",
  ]);
  assert.deepEqual(
    await amounts("subtotal"),
    ["$0.01000000", "15", "0.50s"].map(
      (amount) => amount + " reported (1 of 2 cases measured)",
    ),
  );
  for (const key of ["cost", "latencyMs"]) {
    await page.locator("#resource-metric").selectOption(key);
    const chart = page.locator("#resource-history-chart");
    await chart.locator('[data-history-run="priced"]').first().waitFor();
    assert.equal(
      await chart
        .locator(
          '[data-history-run="interrupted"], [data-history-run="subtotal"]',
        )
        .count(),
      0,
    );
    assert.ok(await chart.locator('[data-history-run="above"]').count());
    assert.equal(
      !!(await chart.locator('[data-history-run="below"]').count()),
      key === "latencyMs",
    );
  }

  await page.goto(
    origin + "/evaluations/" + evidence.id + "/results?run=opposite",
  );
  await page.locator(".comparison-history > summary").click();
  await page.waitForSelector("#run-inspector .comparison-baseline");
  const metrics = page.locator("#run-inspector .metric-change-table tbody tr");
  assert.deepEqual(await metrics.locator("td:last-child").allTextContents(), [
    "—",
    "—",
    "—",
  ]);
  assert.equal(await metrics.locator(".good, .bad").count(), 0);
  assert.match(
    await metrics.filter({ hasText: "Demonstrated?" }).innerText(),
    /0\.249 → 0\.810/,
  );
  await page.goto(
    origin + "/evaluations/" + evidence.id + "/results?run=below",
  );
  await page.locator(".comparison-history > summary").click();
  await page.waitForSelector("#run-inspector .comparison-baseline");
  const total = page
    .locator("#run-inspector tr")
    .filter({ hasText: "Total tokens" });
  assert.deepEqual(await total.locator("td").allTextContents(), [
    "30",
    "15 reported (1 of 2 cases measured)",
    "—",
  ]);
  assert.match(await page.locator(".run-facts").innerText(), /10 reported/);
  assert.match(
    await page.locator(".run-technical-details").textContent(),
    /5 reported/,
  );
  await page.locator("#resource-metric").selectOption("totalTokens");
  await page.waitForSelector(
    '#resource-history-chart [data-history-run="above"]',
  );
  assert.equal(
    await page
      .locator('#resource-history-chart [data-history-run="below"]')
      .count(),
    0,
  );
  await page.locator(".history-data > summary").click();
  assert.match(
    await page.locator(".history-data .selected-run-row").innerText(),
    /15 reported/,
  );
  const answer = page.locator(
    '[data-answer-question="yes"][data-answer-case="a"]',
  );
  await answer.click();
  const explanation = page.locator(".diagnosis-explanation");
  await explanation
    .filter({ hasText: /49.9% to Yes.*50% Yes threshold.*produced No/ })
    .waitFor();
  assert.match(await page.locator("#run-inspector").textContent(), /50.1% yes/);
  await page
    .locator('[data-quality-run="above"][data-quality-case="a"]')
    .click();
  await explanation
    .filter({ hasText: /50.1% to Yes.*50% Yes threshold.*produced Yes/ })
    .waitFor();
  assert.match(
    await page.locator(".all-answer-table tbody tr").nth(1).innerText(),
    /Yes · 50.1% yes/,
  );
}

async function checkResultsRedraws(page) {
  const origin = new URL(page.url()).origin;
  const url = origin + "/evaluations/" + evaluation.id + "/results?run=r12";
  await page.goto(url);
  const release = Promise.withResolvers();
  await page.route(
    "**/noul-quality**",
    async (route) => {
      await release.promise;
      await route.fulfill({
        status: 503,
        json: { error: "History unavailable once" },
      });
    },
    { times: 1 },
  );
  const diagnosis = page.locator("#case-diagnosis");
  try {
    await page
      .locator('[data-answer-question="yes"][data-answer-case="a"]')
      .click();
    await diagnosis.filter({ hasText: /Case result saved. Loading/ }).waitFor();
    assert.match(await page.locator(".quality-loading").innerText(), /Loading/);
  } finally {
    release.resolve();
  }
  await page.locator("#retry-noul-quality").waitFor();
  assert.match(await diagnosis.innerText(), /Case result saved. Retry/);
  await page.locator("#retry-noul-quality").click();
  await diagnosis.locator(".diagnosis-explanation").waitFor();
  assert.equal(await diagnosis.locator("h3").innerText(), "Case a");

  await page.goto(url);
  const picker = page.locator("#all-results-run");
  await picker.focus();
  await picker.selectOption("r10");
  await page.waitForURL("**/results?run=r10");
  // Resolve focus in the same DOM snapshot as the assertion. The baseline
  // may redraw the picker between resolving a locator and reading it.
  const focused = (selector) =>
    page.evaluate((s) => document.activeElement.matches(s), selector);
  assert.ok(await focused("#all-results-run"));
  await page.locator(".comparison-history > summary").click();
  const baseline = page.locator("#run-inspector .comparison-baseline");
  await baseline.waitFor();
  await page.locator(".history-data > summary").click();
  const runButton = '.history-data [data-history-run="r8"]';
  const run8 = page.locator(runButton);
  const pending = await holdResponse(page, "**/api/runs/r7/view", "GET");
  try {
    await run8.press("Enter");
    await pending.entered;
    await page.waitForURL("**/results?run=r8");
    assert.ok(await run8.isVisible());
    assert.ok(await focused(runButton));
    await page.locator(".history-data > summary").click();
    await page.locator("#resource-metric").focus();
  } finally {
    pending.release();
  }
  await baseline.waitFor();
  assert.ok(await focused("#resource-metric"));
  assert.equal(await run8.isVisible(), false);
}

async function checkGridNavigation(page, origin) {
  await page.goto(
    origin +
      "/evaluations/" +
      evaluation.id +
      "/results?run=r12&trace=a&question=score",
  );
  await page.waitForSelector("#trace pre");
  const original = page.url();
  const showGrid = page.locator('[data-results-view="history"]');
  await showGrid.click();
  await page.waitForFunction(
    () => document.querySelectorAll(".history-answer").length === 60,
  );
  const pending = await holdResponse(page, origin + "/api/runs/r8/view", "GET");
  try {
    await page
      .locator('.answer-history-table thead [data-answer-run="r8"]')
      .click();
    await pending.entered;
    await page.locator("#history-older").click();
    await page.waitForFunction(
      () => document.querySelectorAll(".history-answer").length === 12,
    );
    assert.equal(
      await page.evaluate(() => document.activeElement.id),
      "history-newer",
    );
  } finally {
    pending.release();
  }
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
  assert.equal(await showGrid.getAttribute("aria-pressed"), "true");
  assert.match(
    await page.locator(".history-pagination span").innerText(),
    /Page 2 of 2/,
  );
  assert.equal(await page.locator("#all-results-run").inputValue(), "r12");
  assert.equal(await page.locator("#trace pre").isVisible(), true);
  assert.equal(page.url(), original);
  await page.close();
}

async function checkNavigation(page) {
  const origin = new URL(page.url()).origin;
  const url = origin + "/evaluations/" + evaluation.id + "/results?run=r12";
  await page.goto(url);
  const destination =
    origin + "/api/evaluations/" + review.id + "?includeRun=1";
  const sidebar = page.locator(`.sidebar [data-evaluation="${review.id}"]`);
  const pending = await holdResponse(page, destination, "GET");
  await sidebar.click();
  await pending.entered;
  const delivered = page.waitForResponse(destination);
  try {
    await page.locator("#all-results-run").selectOption("r8");
    await page.waitForURL("**/results?run=r8");
  } finally {
    pending.release();
  }
  await (await delivered).finished();
  await page.evaluate(() => new Promise(requestAnimationFrame));
  const run8 = url.replace("r12", "r8");
  assert.equal(page.url(), run8);
  const download = page.locator("#selected-run-results a[download]");
  assert.equal(await download.getAttribute("href"), "/api/runs/r8/export");

  await sidebar.click();
  await page.waitForURL("**/evaluations/" + review.id + "/results");
  const entries = await page.evaluate(() => history.length);
  await page.route(
    "**/api/evaluations/" + evaluation.id + "?includeRun=1&run=r8",
    (route) =>
      route.fulfill({ status: 503, json: { error: "Unavailable once" } }),
    { times: 1 },
  );
  await page.goBack();
  await page.waitForSelector("#retry-location");
  assert.equal(page.url(), run8);
  assert.equal(await download.count(), 0);
  await page.locator("#retry-location").click();
  await page.waitForSelector(
    '#selected-run-results a[href="/api/runs/r8/export"]',
    { state: "attached" },
  );
  assert.equal(page.url(), run8);
  assert.equal(await page.evaluate(() => history.length), entries);
  await page.goForward();
  await page.waitForSelector(
    '#selected-run-results a[href="/api/runs/n24/export"]',
    { state: "attached" },
  );
}

async function checkSavedInputsAndBaseline(page) {
  const origin = new URL(page.url()).origin;
  await page.setViewportSize({ width: 1440, height: 950 });
  await page.goto(origin + "/evaluations/" + schemaEvaluation.id + "/results");
  for (const question of ["score", "kind", "yes"]) {
    await page
      .locator(`[data-answer-question="${question}"][data-answer-case="a"]`)
      .click();
    await page.waitForFunction(
      (id) => document.querySelector("#result-question")?.value === id,
      question,
    );
    const state = page.locator(
      question === "yes" ? ".case-diagnosis-state" : ".primitive-case-state",
    );
    await state.waitFor({ state: "visible" });
    assert.equal(
      await state.locator("dt").first().textContent(),
      "Shared text",
    );
    assert.deepEqual(await state.locator("dd").allTextContents(), [
      "Original\nMultiline text",
      '{"untouched":true}',
    ]);
  }
  // Editing a non-first Primitive in one Jeval cannot select it in another.
  await page.locator('[data-tab="definition"]').click();
  await page.locator("#edit-question-kind").click();
  await page
    .locator("#authoring-dialog")
    .getByRole("button", { name: "Cancel", exact: true })
    .click();
  const link = page.locator(`.sidebar [data-evaluation="${evaluation.id}"]`);
  const href = await link.getAttribute("href");
  let baselineReads = 0;
  await page.route("**/api/runs/r11/view", (route) =>
    ++baselineReads === 1
      ? route.fulfill({ status: 503, json: { error: "Baseline offline" } })
      : route.continue(),
  );
  await link.click();
  await page.locator("#retry-baseline").waitFor({ state: "attached" });
  assert.equal(page.url(), origin + href);
  assert.equal(await page.locator("#result-question").inputValue(), "score");
  await page.locator(".comparison-history > summary").click();
  await page.locator('[data-results-view="history"]').click();
  const retry = page.locator('[data-history-retry="r11"]');
  await retry.waitFor();
  await page.waitForFunction(
    () => document.querySelectorAll(".history-answer").length === 54,
  );
  assert.equal(baselineReads, 1);
  assert.doesNotMatch(
    await page.locator(".answer-history-table").innerText(),
    /Improved|Regressed/,
  );
  assert.equal(await page.locator("#retry-baseline").isVisible(), true);
  await retry.click();
  await page.locator("#run-inspector .comparison-baseline").waitFor();
  await page
    .locator(
      '.history-answer[data-answer-case="a"][data-answer-question="score"][data-answer-run="r12"]',
    )
    .filter({ hasText: /Improved/ })
    .waitFor();
  assert.equal(await page.locator("#retry-baseline").count(), 0);
  assert.equal(baselineReads, 2);
}

let browser;
try {
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch("http://127.0.0.1:4341/api/evaluations")).ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  browser = await chromium.launch({ channel: "chrome" });
  const page = await browser.newPage({
    viewport: { width: 1440, height: 950 },
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(
    `http://127.0.0.1:4341/evaluations/${evaluation.id}/results?run=r12`,
  );
  await page.waitForSelector(".all-answer-table");
  assert.equal(await page.locator(".all-answer-table tbody tr").count(), 6);
  assert.equal(await page.locator(".shared-case-input").count(), 2);
  // A running snapshot can have B in its Case set before B's answer arrives.
  const beforeInspect = await page.evaluate(() => history.length);
  await page.route(
    "**/api/runs/r12/view",
    async (route) => {
      const response = await route.fetch();
      const json = await response.json();
      json.run.status = "running";
      json.run.results = json.run.results.slice(0, 1);
      await route.fulfill({ response, json });
    },
    { times: 1 },
  );
  await page
    .locator('[data-answer-question="kind"][data-answer-case="b"]')
    .click();
  await page
    .locator(".primitive-inspector")
    .filter({ hasText: /Waiting for this case/ })
    .waitFor();
  assert.equal(
    await page.locator("#primitive-inspector-title").textContent(),
    "Case b",
  );
  assert.equal(
    await page.locator(".primitive-inspector [data-trace]").count(),
    0,
  );
  await page.locator(".primitive-inspector [data-trace]").waitFor();
  assert.equal(
    await page.locator("#primitive-inspector-title").textContent(),
    "Case b",
  );
  assert.equal(await page.evaluate(() => history.length), beforeInspect);
  // Opening the displayed answer's trace takes precedence over a slower Run switch.
  {
    const deliverEarlierSelection = await holdRunSelection(page, "r8");
    await page.locator(".primitive-inspector [data-trace]").click();
    await page.waitForSelector("#trace pre");
    await deliverEarlierSelection();
    assert.equal(await page.locator("#all-results-run").inputValue(), "r12");
    assert.equal(new URL(page.url()).search, "?run=r12&trace=b&question=kind");
    assert.equal(
      await page
        .locator("#selected-run-results a[download]")
        .getAttribute("href"),
      "/api/runs/r12/export",
    );
  }
  await page.locator("#result-question").selectOption("score");
  await page.locator("#focused-result > summary").click();
  const failNextView = (id) =>
    page.route(
      `**/api/runs/${id}/view`,
      (route) =>
        route.fulfill({ status: 503, json: { error: "Temporary failure" } }),
      { times: 1 },
    );
  await page.locator(".comparison-history > summary").click();
  await failNextView("r7");
  await page.locator("#all-results-run").selectOption("r7");
  await page.locator("#retry-run").click();
  await page.waitForSelector(
    '#selected-run-results a[href="/api/runs/r7/export"]',
    { state: "attached" },
  );
  assert.equal(new URL(page.url()).searchParams.get("run"), "r7");
  await page.reload();
  assert.equal(await page.locator("#all-results-run").inputValue(), "r7");
  await page.goBack();
  await page.waitForFunction(
    () => document.querySelector("#all-results-run")?.value === "r12",
  );
  await page.locator(".comparison-history > summary").click();
  await failNextView("r12");
  await page
    .locator('[data-answer-question="score"][data-answer-case="b"]')
    .click();
  await page.locator("#retry-run").waitFor();
  assert.equal(
    await page.locator("#focused-result").evaluate((el) => el.open),
    false,
  );
  await page.locator("#retry-run").click();
  await page.waitForFunction(
    () =>
      document.querySelector("#primitive-inspector-title")?.textContent ===
        "Case b" && document.querySelector("#focused-result")?.open,
  );
  await page.reload();
  await page
    .locator('[data-answer-question="score"][data-answer-case="b"]')
    .click();
  await page.waitForFunction(
    () =>
      document.querySelector("#primitive-inspector-title")?.textContent ===
        "Case b" && document.querySelector("#focused-result")?.open,
  );
  let gridAttempts = 0;
  await page.route("**/api/runs/r9/view", async (route) => {
    if (++gridAttempts === 1)
      await route.fulfill({
        status: 503,
        json: { error: "Temporary failure" },
      });
    else await route.continue();
  });
  await page.locator('[data-results-view="history"]').click();
  await page.locator('[data-history-retry="r9"]').waitFor();
  await page.waitForFunction(
    () => document.querySelectorAll(".history-answer").length === 54,
  );
  assert.equal(gridAttempts, 1);
  await page.getByRole("button", { name: "Retry loading" }).click();
  await page.waitForFunction(
    () => document.querySelectorAll(".history-answer").length === 60,
  );
  assert.equal(gridAttempts, 2);
  assert.match(
    await page.locator(".answer-history-table").innerText(),
    /Improved/,
  );
  await page.locator("#history-older").click();
  await page.waitForFunction(
    () => document.querySelectorAll(".history-answer").length === 12,
  );
  const beforeGridSelection = page.url();
  await failNextView("r1");
  await page
    .locator('.answer-history-table thead [data-answer-run="r1"]')
    .click();
  await page.locator("#retry-run").waitFor({ state: "attached" });
  assert.equal(page.url(), beforeGridSelection);
  assert.equal(
    await page
      .locator('[data-results-view="history"]')
      .getAttribute("aria-pressed"),
    "true",
  );
  assert.equal(
    await page
      .locator('.answer-history-table thead [data-answer-run="r1"]')
      .count(),
    1,
  );
  assert.equal(
    await page
      .locator("#selected-run-results a[download]")
      .getAttribute("href"),
    "/api/runs/r12/export",
  );
  const collapsed = page.locator(".comparison-history:not([open]) > summary");
  if (await collapsed.count()) await collapsed.click();
  await page.locator("#retry-run").click();
  await page.waitForFunction(
    () => document.querySelector("#all-results-run")?.value === "r1",
  );
  assert.equal(
    await page
      .locator('[data-results-view="run"]')
      .getAttribute("aria-pressed"),
    "true",
  );
  assert.equal(new URL(page.url()).searchParams.get("run"), "r1");
  await page
    .locator('[data-answer-question="yes"][data-answer-case="b"]')
    .click();
  await page.waitForFunction(
    () =>
      document.querySelector("#case-diagnosis-title")?.textContent === "Case b",
  );
  await page.getByRole("link", { name: "Cases", exact: true }).click();
  assert.equal(await page.locator(".case-editor").count(), 0);
  await page.locator("#edit-case-a").click();
  const dialog = page.locator("#authoring-dialog");
  assert.equal(await dialog.locator("fieldset").count(), 3);
  const originalName = await dialog.locator('[name="name"]').inputValue();
  await dialog.locator('[name="name"]').fill("Discard this");
  await page.keyboard.press("Escape");
  await page.waitForSelector("#authoring-dialog", { state: "detached" });
  assert.equal(
    await page.evaluate(() => document.activeElement.id),
    "edit-case-a",
  );
  await page.locator("#edit-case-a").click();
  assert.equal(
    await dialog.locator('[name="name"]').inputValue(),
    originalName,
  );
  const state = await dialog.locator('[name="state"]').inputValue();
  await dialog.locator('[name="expected_0"]').fill("1");
  await dialog.getByRole("button", { name: "Apply changes" }).click();
  await page.waitForSelector("#authoring-dialog", { state: "detached" });
  await page.locator("#edit-case-a").click();
  assert.equal(await dialog.locator('[name="expected_0"]').inputValue(), "1");
  assert.equal(await dialog.locator('[name="state"]').inputValue(), state);
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.waitForSelector("#authoring-dialog", { state: "detached" });
  await page.getByRole("link", { name: "Questions", exact: true }).click();
  assert.equal(
    await page.locator(".definition-panel [data-question-id]").count(),
    3,
  );
  await page.locator("#edit-question-score").click();
  assert.equal(
    await dialog.locator("[data-option-description]").first().inputValue(),
    suite.questions[0].criteria[0],
  );
  await dialog.locator('[name="name"]').fill("Updated score");
  await dialog.getByRole("button", { name: "Apply changes" }).click();
  await page.waitForSelector("#authoring-dialog", { state: "detached" });
  assert.match(
    await page.locator("#edit-question-score").innerText(),
    /Updated score/,
  );
  assert.equal(
    await page.evaluate(() => document.activeElement.id),
    "edit-question-score",
  );
  await page.locator("#edit-question-kind").click();
  assert.equal(
    await dialog.locator("[data-option-description]").first().inputValue(),
    suite.questions[2].criteria.A,
  );
  await dialog.locator('[name="type"]').selectOption("score");
  await dialog.locator('[name="type"]').selectOption("choice");
  assert.equal(
    await dialog.locator("[data-option-description]").first().inputValue(),
    suite.questions[2].criteria.A,
  );
  await dialog.getByRole("button", { name: "Apply changes" }).click();
  await page.waitForSelector("#authoring-dialog", { state: "detached" });
  await page.locator("#save").click();
  await page.waitForFunction(
    () =>
      !document.querySelector("#save-state").textContent.includes("Unsaved"),
  );
  await page.getByRole("link", { name: "Results", exact: true }).click();
  await page.screenshot({ path: join(dir, "desktop.png"), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth > innerWidth,
    ),
    false,
  );
  await page.screenshot({ path: join(dir, "mobile.png"), fullPage: true });
  await page.goto(
    `http://127.0.0.1:4341/evaluations/${schemaEvaluation.id}/cases`,
  );
  await page.locator("#edit-case-a").click();
  await dialog.locator('[name="state_0"]').fill("Updated\nMultiline text");
  assert.equal(
    await dialog.evaluate((el) => el.scrollWidth > el.clientWidth),
    false,
  );
  await dialog.getByRole("button", { name: "Apply changes" }).click();
  await page.waitForSelector("#authoring-dialog", { state: "detached" });
  await page.locator("#save").click();
  await page.waitForFunction(
    () =>
      !document.querySelector("#save-state").textContent.includes("Unsaved"),
  );
  await page.reload();
  await page.locator("#edit-case-a").click();
  assert.equal(
    await dialog.locator('[name="state_0"]').inputValue(),
    "Updated\nMultiline text",
  );
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.waitForSelector("#authoring-dialog", { state: "detached" });
  const saved = await (
    await fetch(`http://127.0.0.1:4341/api/evaluations/${schemaEvaluation.id}`)
  ).json();
  assert.deepEqual(JSON.parse(saved.suite.cases[0].state).extra, {
    untouched: true,
  });
  await page.getByRole("link", { name: "Questions", exact: true }).click();
  await page.locator("#schema-editor > summary").click();
  await page.locator("#add-field").click();
  await page.locator("#add-field").click();
  const keys = page.locator('[data-field="key"]');
  const labels = page.locator('[data-field="label"]');
  await labels.nth(1).fill("Notes");
  await labels.nth(2).fill("Source");
  await keys.nth(2).fill("field");
  await keys.nth(2).fill("source");
  await page.locator("#save").click();
  await page.waitForFunction(
    () =>
      !document.querySelector("#save-state").textContent.includes("Unsaved"),
  );
  await page.reload();
  await page.locator("#schema-editor > summary").click();
  assert.equal(await keys.nth(1).inputValue(), "field");
  assert.equal(await labels.nth(1).inputValue(), "Notes");
  assert.equal(await keys.nth(2).inputValue(), "source");
  assert.equal(await labels.nth(2).inputValue(), "Source");
  const reviewUrl = `http://127.0.0.1:4341/evaluations/${review.id}/results`;
  const traces = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path.includes("/traces/")) traces.push(path);
  });
  await page.goto(reviewUrl + "?run=n12&question=score&trace=c");
  await page.locator("#all-results-run").selectOption("n24");
  await page.waitForSelector(
    '#selected-run-results a[href="/api/runs/n24/export"]',
    { state: "attached" },
  );
  assert.deepEqual(traces, []);
  await page.goto(reviewUrl + "?run=n24&question=score&trace=b");
  await page.waitForSelector("#trace pre");
  assert.equal(
    await page.locator("#primitive-inspector-title").textContent(),
    "Case b",
  );
  assert.deepEqual(traces, ["/api/runs/n24/traces/b"]);
  await page.locator("#result-question").selectOption("kind");
  await page.waitForURL(reviewUrl + "?run=n24&question=kind");
  await page.reload();
  assert.equal(await page.locator("#result-question").inputValue(), "kind");
  await page.locator("#all-results-run").selectOption("n20");
  await page.waitForURL(reviewUrl + "?run=n20&question=kind");
  await page.goBack();
  await page.waitForFunction(
    () => document.querySelector("#all-results-run")?.value === "n24",
  );
  await page.goForward();
  await page.waitForFunction(
    () => document.querySelector("#all-results-run")?.value === "n20",
  );
  assert.equal(await page.locator("#result-question").inputValue(), "kind");
  assert.deepEqual(traces, ["/api/runs/n24/traces/b"]);
  await page.goto(reviewUrl + "?run=n24");
  await page.locator("#focused-result > summary").click();
  await page
    .locator('.shared-case-input[data-shared-case="b"] > summary')
    .click();
  await page.locator(".run-technical-details > summary").click();
  await page.locator(".comparison-history > summary").click();
  await page.locator("#resource-metric").selectOption("latencyMs");
  assert.equal(
    await page
      .locator('.shared-case-input[open][data-shared-case="b"]')
      .count(),
    1,
  );
  assert.equal(await page.locator(".run-technical-details[open]").count(), 1);
  await page.waitForFunction(
    () => document.querySelectorAll("#all-results-run option").length === 24,
  );
  for (const picker of ["#all-results-run", "#history-run-picker"]) {
    assert.match(
      await page.locator(picker + " option:checked").textContent(),
      /^Run #24 ·/,
    );
  }
  await page.locator("#focused-result > summary").click();
  await page.locator('[data-results-view="history"]').click();
  assert.equal(
    await page.locator("#focused-result").evaluate((el) => el.open),
    false,
  );
  assert.equal(
    await page
      .locator('.answer-history-table thead [data-answer-run="n24"]')
      .textContent(),
    "Run #24",
  );
  assert.match(
    await page.locator(".answer-history-table caption").textContent(),
    /relative to Run #23/,
  );
  await page.locator('[data-results-view="run"]').click();
  assert.equal(await page.locator(".shared-case-input[open]").count(), 1);
  await page.locator("#all-results-run").selectOption("n23");
  await page.waitForURL(reviewUrl + "?run=n23");
  assert.equal(
    await page
      .locator(".shared-case-input[open],.run-technical-details[open]")
      .count(),
    0,
  );

  const olderHistory = (url) =>
    url.pathname === "/api/evaluations/" + review.id + "/runs" &&
    url.searchParams.has("before");
  await page.route(
    olderHistory,
    (route) =>
      route.fulfill({
        status: 503,
        json: { error: "History page unavailable" },
      }),
    { times: 1 },
  );
  await page.goto(reviewUrl + "?run=n1&question=yes");
  await page.locator(".comparison-history > summary").click();
  await page.waitForSelector("#retry-history");
  for (const picker of ["#all-results-run", "#history-run-picker"]) {
    assert.equal(await page.locator(picker).inputValue(), "n1");
    assert.match(
      await page.locator(picker + " option:checked").textContent(),
      /position unavailable/,
    );
  }
  assert.equal(
    await page
      .locator("#selected-run-results a[download]")
      .getAttribute("href"),
    "/api/runs/n1/export",
  );
  await page.locator("#retry-history").click();
  await page.waitForFunction(
    () => document.querySelectorAll("#all-results-run option").length === 24,
  );
  for (const picker of ["#all-results-run", "#history-run-picker"]) {
    assert.equal(await page.locator(picker + ' option[value="n1"]').count(), 1);
    assert.match(
      await page.locator(picker + " option:checked").textContent(),
      /^Run #1 ·/,
    );
  }
  await page.setViewportSize({ width: 760, height: 780 });
  await page.goto(reviewUrl + "?run=n12&question=yes");
  await page.locator(".comparison-history > summary").click();
  await page.waitForSelector(".noul-quality-grid");
  for (const id of ["n11", "n12"]) {
    const link = page.locator(
      `[data-quality-run="${id}"][data-quality-case="a"]`,
    );
    assert.match(await link.getAttribute("aria-label"), /Near threshold/);
  }
  assert.match(
    await page
      .locator('.noul-quality-grid [data-history-run="n12"]')
      .getAttribute("aria-label"),
    /Run #12 /,
  );
  const deliverOlderRun = await holdRunSelection(page, "n10");
  await page
    .locator('[data-quality-run="n12"][data-quality-case="a"]')
    .press("Enter");
  await page.waitForSelector("#case-diagnosis .diagnosis-state.near");
  await deliverOlderRun();
  assert.equal(await page.locator("#all-results-run").inputValue(), "n12");
  assert.equal(page.url(), reviewUrl + "?run=n12&question=yes");
  assert.equal(
    await page
      .locator("#selected-run-results a[download]")
      .getAttribute("href"),
    "/api/runs/n12/export",
  );
  assert.match(
    await page.locator(".case-diagnosis-previous").innerText(),
    /Previous comparable run #11.*near threshold/,
  );
  const qualityScroll = page.locator(".noul-grid-scroll");
  await qualityScroll.evaluate((el) => (el.scrollLeft = 120));
  await page.locator("#all-results-run").selectOption("n11");
  await page.waitForURL("**/results?run=n11&question=yes");
  // The baseline can trigger another render. Read the mounted grid in one
  // browser task so a detached element cannot report a spurious zero.
  const gridLeft = () =>
    page.evaluate(
      () => document.querySelector(".noul-grid-scroll")?.scrollLeft,
    );
  assert.equal(await gridLeft(), 120);
  await page.locator("#all-results-run").selectOption("n24");
  await page.waitForURL("**/results?run=n24&question=yes");
  await page.waitForSelector('[data-quality-run="n24"][data-quality-case="c"]');
  assert.equal(await gridLeft(), 0);
  await page.locator("#focused-result > summary").click();
  await page.locator('[data-tab="definition"]').click();
  await page.waitForURL("**/definition");
  assert.equal(await page.locator(".results").count(), 0);
  await page.locator("#schema-editor > summary").click();
  await page.locator("#add-field").click();
  assert.equal(await page.locator(".results").count(), 0);
  await page.locator('[data-tab="cases"]').click();
  await page.waitForURL("**/cases");
  assert.equal(await page.locator(".results").count(), 0);
  await page.locator('[data-tab="results"]').click();
  await page.waitForURL("**/results?run=n24&question=yes");
  assert.equal(
    await page.locator("#focused-result").evaluate((el) => el.open),
    true,
  );
  assert.equal(
    await page.locator(".comparison-history").evaluate((el) => el.open),
    true,
  );
  assert.equal(await page.locator("#history-question").inputValue(), "yes");
  // Today's definition can shrink while the latest Run stays mixed.
  const latest = await (
    await fetch(`http://127.0.0.1:4341/api/evaluations/${review.id}`)
  ).json();
  const updated = await fetch(
    `http://127.0.0.1:4341/api/evaluations/${review.id}`,
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        revision: latest.revision,
        suite: {
          ...latest.suite,
          questions: [suite.questions[1]],
          cases: suite.cases.map((c) => ({
            ...c,
            expectations: { yes: c.expectations.yes },
          })),
        },
      }),
    },
  );
  assert.ok(updated.ok);
  await page.locator("[data-home]").first().click();
  await page.locator("#question-type-filter").selectOption("noul");
  const homeRow = page
    .locator(".evaluation-table tr")
    .filter({ hasText: "History review" });
  assert.match(await homeRow.innerText(), /1 · noul/);
  assert.match(await homeRow.innerText(), /Complete · View primitives/);
  assert.doesNotMatch(await homeRow.innerText(), /pass rate/);
  await checkGridNavigation(
    await browser.newPage(),
    new URL(page.url()).origin,
  );
  await checkNavigation(page);
  await checkDialogNavigation(
    await browser.newPage(),
    new URL(page.url()).origin,
  );
  await checkResultsRedraws(page);
  await checkRunEvidence(page);
  await checkUnrelatedPolling(
    await browser.newPage(),
    new URL(page.url()).origin,
  );
  await checkLocalLinks(await browser.newPage(), new URL(page.url()).origin);
  await checkSavedInputsAndBaseline(page);
  await checkSaveFeedback(await browser.newPage(), new URL(page.url()).origin);
  await checkDraftReview(browser, new URL(page.url()).origin);
  await checkCaseStateEdits(page);
  await checkPrimitiveRenames(page);
  assert.deepEqual(errors, []);
  console.log(
    "Results workspace browser acceptance passed: mixed answers, multi-case inspection, 12-run pagination, history selection, Noul diagnosis, expectations, Questions navigation, mobile overflow.",
  );
} finally {
  await browser?.close();
  child.kill();
  await new Promise((r) => child.once("exit", r));
  rmSync(dir, { recursive: true, force: true });
}
