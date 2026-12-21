// Native WebMCP smoke test with an isolated database and simulated Jev provider.
import {
  checkWorkbenchRaces,
  checkRunProgress,
  checkPendingCreation,
} from "./workbench-races.mjs";
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { decodeAnswers } from "../src/questions.ts";
const dir = mkdtempSync(join(tmpdir(), "jevals-browser-"));
let responseGate = null;
let holdAfter = 0;
let responseMode = "complete";
const requests = [];
const provider = createServer((req, res) => {
  let body = "";
  req.on("data", (d) => (body += d));
  req.on("end", async () => {
    const input = JSON.parse(body);
    requests.push(input);
    if (responseGate && requests.length > holdAfter) await responseGate;
    res.setHeader("Content-Type", "application/json");
    if (responseMode === "failed") {
      res.writeHead(500);
      res.end(JSON.stringify({ message: "Simulated provider failure" }));
      return;
    }
    res.end(
      JSON.stringify({
        model: "jev-1.13.0",
        answers: Object.fromEntries(
          Object.keys(input.questions)
            .filter(
              (id) =>
                (responseMode !== "partial" || id !== "second") &&
                (responseMode !== "partial-choice" ||
                  input.questions[id].type !== "choice"),
            )
            .map((id) => [
              id,
              input.questions[id].type === "choice"
                ? {
                    type: "choice",
                    choice: "returns",
                    confidence: 0.7,
                    probabilities: Object.fromEntries(
                      Object.keys(input.questions[id].criteria).map((label) => [
                        label,
                        label === "returns"
                          ? 0.8
                          : 0.2 /
                            (Object.keys(input.questions[id].criteria).length -
                              1),
                      ]),
                    ),
                  }
                : input.questions[id].type === "score"
                  ? {
                      type: "score",
                      score: 1.3,
                      confidence: 0.54,
                      legend: Object.fromEntries(
                        input.questions[id].criteria.map((level, i) => [
                          String(i),
                          level,
                        ]),
                      ),
                      probabilities: { 0: 0, 1: 0.7, 2: 0.3 },
                    }
                  : {
                      type: "noul",
                      noul:
                        id === "urgency"
                          ? 0.1
                          : input.state.message?.includes("refund")
                            ? 0.9
                            : 0.1,
                    },
            ]),
        ),
        usage: { input_tokens: 100, output_tokens: 5 },
      }),
    );
  });
});
await new Promise((r) => provider.listen(0, "127.0.0.1", r));
const child = spawn(process.execPath, ["--import", "tsx", "src/dev.ts"], {
  env: {
    ...process.env,
    PORT: "4339",
    JEVALS_SERVE_BUILD: "1",
    JEVALS_DB: join(dir, "test.sqlite"),
    TYPESAFE_API_KEY: "simulated-key",
    TYPESAFE_BASE_URL: `http://127.0.0.1:${provider.address().port}`,
  },
  stdio: "pipe",
});
let browser;
try {
  const url = "http://127.0.0.1:4339";
  let ready = false;
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(url + "/api/evaluations")).ok) {
        ready = true;
        break;
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.ok(ready, "server starts");
  browser = await chromium.launch({
    channel: "chrome",
    args: ["--enable-blink-features=WebMCP"],
  });
  const p = await browser.newPage({ viewport: { width: 1440, height: 950 } });
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  await p.goto(url);
  await p.waitForFunction(() =>
    document.documentElement.dataset.webmcpStatus?.startsWith("WebMCP ready"),
  );
  const names = await p.evaluate(async () =>
    (await document.modelContext.getTools()).map((t) => t.name),
  );
  assert.equal(names.length, 20);
  const stringArgs = Number(browser.version().split(".")[0]) < 155;
  const call = (name, input = {}) =>
    p.evaluate(
      async ({ name, input, stringArgs }) => {
        const tool = (await document.modelContext.getTools()).find(
          (t) => t.name === name,
        );
        return JSON.parse(
          await document.modelContext.executeTool(
            tool,
            stringArgs ? JSON.stringify(input) : input,
          ),
        );
      },
      { name, input, stringArgs },
    );
  const editor = p.locator("#authoring-dialog");
  const openCase = (id) => p.locator(`#edit-case-${id}`).click();
  const openQuestion = (id) => p.locator(`#edit-question-${id}`).click();
  const caseMessage = editor.getByLabel(/Customer message/);
  const editorName = editor.locator('[name="name"]');
  const closeEditor = async (name) => {
    await editor.getByRole("button", { name, exact: true }).click();
    await editor.waitFor({ state: "detached" });
  };
  const applyEdit = () => closeEditor("Apply changes");
  const cancelEdit = () => closeEditor("Cancel");
  const expectStaleEdit = async () => {
    await editor.getByRole("button", { name: "Apply changes" }).click();
    assert.match(
      await editor.getByRole("alert").innerText(),
      /evaluation changed/i,
    );
    await cancelEdit();
  };
  const editMessage = async (id, value) => {
    await openCase(id);
    await caseMessage.fill(value);
    await applyEdit();
  };
  const renameQuestion = async (id, name) => {
    await openQuestion(id);
    await editorName.fill(name);
    await applyEdit();
  };
  const diagnostics = p.locator("#focused-result");
  const openDiagnostics = async () => {
    await p.locator("#all-results-run").waitFor();
    if (!(await diagnostics.evaluate((details) => details.open)))
      await diagnostics.locator(":scope > summary").click();
    await diagnostics.locator("#result-question").waitFor();
  };
  const selectResult = async (id) => {
    await openDiagnostics();
    await diagnostics.locator("#result-question").selectOption(id);
  };
  const initial = await call("list_evaluations");
  const originalId = initial.evaluations[0].id;
  const suite = {
    name: "Refund detection",
    instructions: "Does `message` request a refund?",
    yes: "The sender explicitly asks for money back.",
    no: "No request for money back.",
    model: "jev-1.13.0",
    threshold: 0.5,
    stateSchema: [
      {
        key: "message",
        label: "Customer message",
        type: "long-text",
        required: true,
        defaultValue: "",
      },
    ],
    cases: [],
  };
  const created = await call("create_evaluation", suite);
  assert.ok(created.id);
  assert.equal(created.revision, 1);
  const withCase = await call("upsert_evaluation_case", {
    evaluationId: created.id,
    revision: 1,
    case: {
      id: "refund-yes",
      name: "Explicit refund",
      state: { message: "Please refund my order." },
      expected: true,
      rationale: "The message explicitly requests a refund.",
    },
  });
  assert.equal(withCase.revision, 2);
  const stale = await call("update_evaluation_definition", {
    evaluationId: created.id,
    revision: 1,
    changes: { name: "Stale" },
  });
  assert.equal(stale.isError, true);
  assert.match(stale.error, /stale/);
  await call("open_evaluation", { evaluationId: created.id, tab: "cases" });
  await openCase("refund-yes");
  assert.equal(await caseMessage.inputValue(), "Please refund my order.");
  await caseMessage.fill("Unsaved human draft");
  await applyEdit();
  const editorUrl = p.url();
  await p.getByRole("button", { name: "Create jeval", exact: true }).click();
  assert.equal(p.url(), editorUrl);
  await p.keyboard.press("Escape");
  await p.waitForFunction(() => document.activeElement.id === "sidebar-create");
  await openCase("refund-yes");
  assert.equal(await caseMessage.inputValue(), "Unsaved human draft");
  await cancelEdit();
  assert.equal(await p.locator("#webmcp-status").count(), 0);
  const blocked = await call("upsert_evaluation_case", {
    evaluationId: created.id,
    revision: 2,
    case: {
      id: "another",
      name: "Agent case",
      state: { message: "Hello" },
      expected: false,
      rationale: "No refund request.",
    },
  });
  assert.equal(blocked.isError, true);
  assert.match(blocked.error, /unsaved/);
  assert.match(await p.locator("#save-state").innerText(), /Unsaved/);
  let signalStarted;
  const started = new Promise((r) => (signalStarted = r));
  let releaseRequest;
  const released = new Promise((r) => (releaseRequest = r));
  await p.route(
    (url) => url.pathname === `/api/evaluations/${originalId}`,
    async (route) => {
      signalStarted();
      await released;
      await route.continue();
    },
  );
  const destinationClick = p
    .locator(`[data-evaluation="${originalId}"]`)
    .first()
    .click();
  await started;
  await editMessage("refund-yes", "Draft edited during navigation");
  releaseRequest();
  await destinationClick;

  await p.waitForURL(`**/evaluations/${originalId}/results`);
  await p.locator(`[data-evaluation="${created.id}"]`).first().click();
  await p.waitForURL(`**/evaluations/${created.id}/results`);
  await p.getByRole("link", { name: "Cases", exact: true }).click();
  await p.waitForFunction(
    (page) => document.querySelector(".workspace")?.dataset.page === page,
    "cases",
  );
  await openCase("refund-yes");
  assert.equal(
    await caseMessage.inputValue(),
    "Draft edited during navigation",
  );
  await caseMessage.fill("Please refund my order.");
  await applyEdit();
  await p.getByRole("button", { name: "Save changes", exact: true }).click();
  await p.waitForFunction(
    () => document.querySelector("#notice").textContent === "Changes saved.",
  );
  assert.equal(await p.locator("#save-state").innerText(), "");
  const current = await call("get_evaluation", { evaluationId: created.id });
  assert.equal(current.revision, 3);
  const updated = await call("update_evaluation_definition", {
    evaluationId: created.id,
    revision: 3,
    changes: {
      name: "Refund requests",
      description:
        "Tests explicit refund requests.\nPolicy questions should be negative.",
    },
  });
  assert.equal(updated.revision, 4);
  const accepted = await call("run_evaluation", { evaluationId: created.id });
  assert.ok(accepted.id);
  let finished;
  for (let i = 0; i < 100; i++) {
    finished = await call("get_run", { runId: accepted.id });
    if (finished.run.status !== "running") break;
    await p.waitForTimeout(50);
  }
  assert.equal(finished.run.status, "complete");
  assert.equal(finished.metrics.accuracy, 1);
  assert.equal(
    finished.run.suite.description,
    "Tests explicit refund requests.\nPolicy questions should be negative.",
  );
  const original = await call("get_evaluation", { evaluationId: originalId });
  assert.equal(original.runs.length, 0);
  const exported = await call("export_run", { runId: accepted.id });
  assert.equal(exported.run.evaluationId, created.id);
  await call("open_evaluation", { evaluationId: created.id, tab: "runs" });
  await p.waitForURL(`**/evaluations/${created.id}/results`);
  assert.equal(
    await p.locator(".workspace").getAttribute("data-page"),
    "results",
    "legacy Runs navigation resolves to Results",
  );
  await p.goto(`${url}/evaluations/${created.id}/runs?run=${accepted.id}`);
  await p.waitForURL(`**/results?run=${accepted.id}`);
  await openDiagnostics();
  await diagnostics
    .getByRole("button", { name: "Explicit refund", exact: true })
    .click();
  await p.locator("#trace pre").waitFor();
  await p.screenshot({
    path: "/tmp/jevals-nav-results-desktop.png",
    fullPage: true,
  });
  await p.setViewportSize({ width: 390, height: 844 });
  await p.screenshot({
    path: "/tmp/jevals-nav-results-mobile.png",
    fullPage: true,
  });
  assert.equal(
    await p.evaluate(() => document.documentElement.scrollWidth > innerWidth),
    false,
  );
  await p.reload();
  await p.locator(".all-run-results").waitFor();
  assert.match(
    await p.locator(".all-run-results").innerText(),
    /Explicit refund/,
  );
  await p.locator("[data-home]").first().click();
  await p.waitForURL(url + "/");
  await p.locator("#search").fill("refund");
  assert.equal(await p.locator(".evaluation-table tbody tr").count(), 1);
  await p.locator("#search").fill("no such evaluation");
  assert.equal(await p.locator(".evaluation-table").count(), 0);
  // Filtering replaces the table. Its new links must still navigate in the
  // workbench, leaving the search and the prior history entry intact.
  await p.locator("#search").fill("refund");
  await p.locator(`#evaluation-list [data-evaluation="${created.id}"]`).click();
  await p.waitForURL(`${url}/evaluations/${created.id}/results`);
  await p.locator(".all-run-results").waitFor();
  await p.goBack();
  await p.waitForURL(url + "/");
  assert.equal(await p.locator("#search").inputValue(), "refund");
  assert.equal(await p.locator(".evaluation-table tbody tr").count(), 1);
  await p.locator("#search").fill("");
  await p.setViewportSize({ width: 1440, height: 950 });
  await p.screenshot({
    path: "/tmp/jevals-nav-home-desktop.png",
    fullPage: true,
  });
  await p.setViewportSize({ width: 390, height: 844 });
  await p.screenshot({
    path: "/tmp/jevals-nav-home-mobile.png",
    fullPage: true,
  });
  assert.equal(
    await p.evaluate(() => document.documentElement.scrollWidth > innerWidth),
    false,
  );
  // Glossary shares the same native dismissal and deferred-refresh lifecycle.
  await p.locator("#sidebar-glossary").click();
  assert.equal(await p.locator("#glossary-dialog").isVisible(), true);
  await p.locator("#close-glossary").focus();
  const glossaryEvaluation = await call("get_evaluation", {
    evaluationId: created.id,
  });
  await call("update_evaluation_definition", {
    evaluationId: created.id,
    revision: glossaryEvaluation.revision,
    changes: { name: glossaryEvaluation.suite.name },
  });
  assert.equal(await p.locator("#glossary-dialog").isVisible(), true);
  assert.equal(
    await p.evaluate(() => document.activeElement.id),
    "close-glossary",
  );
  await p.keyboard.press("Escape");
  await p.waitForFunction(
    () => document.activeElement.id === "sidebar-glossary",
  );
  await p.locator("#sidebar-glossary").click();
  await p.locator("#close-glossary").click();
  await p.waitForFunction(
    () => document.activeElement.id === "sidebar-glossary",
  );
  await call("open_evaluation_creation", {});
  assert.equal(
    await p
      .getByRole("dialog", { name: "New evaluation", exact: true })
      .isVisible(),
    true,
  );
  assert.equal(await p.getByRole("radio").count(), 0);
  await p.locator("#new-name").fill("Preserved during agent refresh");
  await p
    .getByRole("button", { name: "Create evaluation", exact: true })
    .focus();
  const modalEval = await call("get_evaluation", { evaluationId: created.id });
  await call("update_evaluation_definition", {
    evaluationId: created.id,
    revision: modalEval.revision,
    changes: { name: modalEval.suite.name },
  });
  assert.equal(
    await p.locator("#new-name").inputValue(),
    "Preserved during agent refresh",
  );
  assert.equal(await p.locator("#create-dialog").isVisible(), true);
  await p.locator("#new-name").focus();
  await p.keyboard.press("Shift+Tab");
  assert.equal(
    await p.evaluate(() =>
      document.querySelector("#create-dialog").contains(document.activeElement),
    ),
    true,
  );
  await p.keyboard.press("Escape");
  assert.equal(await p.locator("#create-dialog").isVisible(), false);
  await p.waitForFunction(() => document.activeElement.id === "new-evaluation");
  await call("open_evaluation_creation", {});
  await call("close_evaluation_creation", {});
  assert.equal(await p.locator("#create-dialog").isVisible(), false);
  await p.evaluate(() => {
    document.querySelector("#sidebar-create").click();
    document.querySelector("#create-dialog").close();
    document.querySelector("#sidebar-create").click();
  });
  await p.waitForTimeout(30);
  assert.equal(
    await p.locator("#create-dialog").isVisible(),
    true,
    "queued close does not dismiss a reopened dialog",
  );
  await p.keyboard.press("Escape");
  await p.waitForFunction(() => document.activeElement.id === "sidebar-create");
  await p.getByRole("button", { name: "New jeval", exact: true }).click();
  await p.locator("#new-name").fill("UI-created draft");
  assert.equal(
    await p.locator("#new-description").getAttribute("required"),
    null,
  );
  await p
    .locator("#new-description")
    .fill("Description provided during creation.");
  await checkPendingCreation(p, url);
  assert.equal(
    await p.locator('[data-suite="name"]').inputValue(),
    "UI-created draft",
  );
  assert.equal(
    await p.locator('[data-suite="description"]').inputValue(),
    "Description provided during creation.",
  );
  assert.equal(
    await p.locator("#jeval-description").textContent(),
    "Description provided during creation.",
  );
  assert.equal(await p.locator("#jeval-description").isVisible(), false);
  await p
    .getByRole("button", { name: "About this jeval", exact: true })
    .click();
  assert.equal(
    await p
      .getByRole("dialog", { name: "About this jeval", exact: true })
      .isVisible(),
    true,
  );
  assert.equal(
    await p.locator("#mobile-description").innerText(),
    "Description provided during creation.",
  );
  await p.keyboard.press("Escape");
  await p.waitForFunction(() => document.activeElement.id === "about-jeval");
  await p.setViewportSize({ width: 1440, height: 950 });
  await p
    .getByRole("button", { name: "About this jeval", exact: true })
    .click();
  assert.equal(
    await p
      .locator("#about-popover")
      .evaluate((el) => el.matches(":popover-open")),
    true,
  );
  await p.screenshot({ path: "/tmp/jevals-about-desktop.png", fullPage: true });
  await p.locator('[data-suite="description"]').click();
  await p.waitForFunction(
    () => !document.querySelector("#about-popover").matches(":popover-open"),
  );
  assert.equal(
    await p
      .locator('[data-suite="description"]')
      .evaluate((el) => document.activeElement === el),
    true,
  );
  await p
    .getByRole("button", { name: "About this jeval", exact: true })
    .click();
  await p.keyboard.press("Escape");
  await p.waitForFunction(() => document.activeElement.id === "about-jeval");
  await p.setViewportSize({ width: 390, height: 844 });
  await p
    .locator('[data-suite="description"]')
    .fill(
      "Checks the intended behavior.\nIncludes <literal text> and edge cases.",
    );
  assert.equal(
    await p.locator("#jeval-description").textContent(),
    "Checks the intended behavior.\nIncludes <literal text> and edge cases.",
  );
  await p.getByRole("button", { name: "Add primitive", exact: true }).click();
  assert.equal(
    await p.locator("#authoring-title").innerText(),
    "Add primitive",
  );
  assert.equal(
    await p.locator("#primitive-instructions-help").innerText(),
    "Ask a yes/no question or state something Jev should judge.",
  );
  assert.equal(
    await p.locator('#authoring-dialog [name="type"] option').count(),
    3,
  );
  await p.locator('#authoring-dialog [name="type"]').selectOption("choice");
  assert.equal(
    await p.locator("#primitive-instructions-help").innerText(),
    "Tell Jev what it should classify or choose.",
  );
  await p.locator('#authoring-dialog [name="type"]').selectOption("score");
  assert.equal(
    await p.locator("#primitive-instructions-help").innerText(),
    "Tell Jev what it should rate against the ordered levels.",
  );
  await p.locator('#authoring-dialog [name="type"]').selectOption("noul");
  await p.locator('#authoring-dialog [name="name"]').fill("Membership");
  await p
    .locator('#authoring-dialog [name="instructions"]')
    .fill("Does it qualify?");
  await p.locator('#authoring-dialog button[type="submit"]').click();
  assert.equal(
    await p
      .locator("#authoring-error")
      .textContent()
      .catch(() => ""),
    "",
  );
  await p.waitForSelector("#authoring-dialog", { state: "detached" });
  await p.getByRole("link", { name: "Cases", exact: true }).click();
  await p.waitForFunction(
    (page) => document.querySelector(".workspace")?.dataset.page === page,
    "cases",
  );
  await p.getByRole("button", { name: "Add case", exact: true }).click();
  await p.locator('#authoring-dialog [name="name"]').fill("Example case");
  await p.locator('#authoring-dialog [name="state"]').fill("An example");
  await p.locator('#authoring-dialog button[type="submit"]').click();
  await p.waitForSelector("#authoring-dialog", { state: "detached" });
  await p.getByRole("button", { name: "Save changes", exact: true }).click();
  await p.waitForFunction(
    () => document.querySelector("#notice").textContent === "Changes saved.",
  );
  await p.reload();
  await p.waitForSelector("#jeval-description", { state: "attached" });
  assert.equal(
    await p.locator("#jeval-description").textContent(),
    "Checks the intended behavior.\nIncludes <literal text> and edge cases.",
  );
  assert.equal(await p.locator("#notice").isVisible(), false);
  let collection = await call("get_evaluation", { evaluationId: created.id });
  collection = await call("upsert_evaluation_question", {
    evaluationId: created.id,
    revision: collection.revision,
    question: {
      id: "urgency",
      name: "Urgency",
      type: "noul",
      instructions: "Does this message require urgent attention?",
      yes: "An immediate deadline is stated.",
      no: "No immediate deadline is stated.",
      threshold: 0.5,
    },
  });
  assert.equal(collection.suite.questions.length, 2);
  const beforeRequests = requests.length;
  const incomplete = await call("run_evaluation", { evaluationId: created.id });
  assert.equal(incomplete.isError, true);
  assert.match(incomplete.error, /expected answer for every primitive/);
  assert.equal(requests.length, beforeRequests);
  const multiCase = collection.suite.cases[0];
  collection = await call("upsert_evaluation_case", {
    evaluationId: created.id,
    revision: collection.revision,
    case: {
      ...multiCase,
      expectations: {
        ...multiCase.expectations,
        urgency: {
          value: true,
          rationale:
            "Deliberately incorrect answer key for metric isolation test.",
        },
      },
    },
  });
  const multiAccepted = await call("run_evaluation", {
    evaluationId: created.id,
  });
  assert.ok(multiAccepted.id);
  let multiRun;
  for (let i = 0; i < 100; i++) {
    multiRun = await call("get_run", { runId: multiAccepted.id });
    if (multiRun.run.status !== "running") break;
    await p.waitForTimeout(50);
  }
  assert.equal(multiRun.run.status, "complete");
  assert.equal(
    requests.length - beforeRequests,
    1,
    "one batched request per shared case",
  );
  assert.deepEqual(Object.keys(requests.at(-1).questions), [
    "judgment",
    "urgency",
  ]);
  assert.equal(multiRun.questionMetrics.judgment.accuracy, 1);
  assert.equal(multiRun.questionMetrics.urgency.accuracy, 0);
  assert.equal(multiRun.questionMetrics.urgency.falseNegative, 1);
  assert.equal(
    multiRun.metrics.inputTokens,
    100,
    "request tokens counted once",
  );
  await call("open_evaluation", { evaluationId: created.id, tab: "results" });
  await selectResult("urgency");
  assert.match(await p.locator(".summary").innerText(), /0%/);
  await p.getByRole("link", { name: "Questions", exact: true }).click();
  await p.waitForFunction(
    (page) => document.querySelector(".workspace")?.dataset.page === page,
    "definition",
  );
  await p.setViewportSize({ width: 1440, height: 950 });
  await p.screenshot({
    path: "/tmp/jevals-questions-desktop.png",
    fullPage: true,
  });
  await p.setViewportSize({ width: 390, height: 844 });
  await p.screenshot({
    path: "/tmp/jevals-questions-mobile.png",
    fullPage: true,
  });
  assert.equal(
    await p.evaluate(() => document.documentElement.scrollWidth > innerWidth),
    false,
  );
  await p.getByRole("link", { name: "Cases", exact: true }).click();
  await p.waitForFunction(
    (page) => document.querySelector(".workspace")?.dataset.page === page,
    "cases",
  );
  await openCase("refund-yes");
  const urgency = editor.getByRole("group", { name: /Urgency/ });
  const urgencyAnswer = urgency.getByRole("combobox");
  const urgencyReason = urgency.getByLabel(/Why this answer/);
  assert.ok(await urgencyReason.inputValue());
  await urgencyAnswer.selectOption({ label: "Label later" });
  assert.equal(await urgencyReason.inputValue(), "");
  assert.equal(await urgencyReason.isDisabled(), true);
  await urgencyAnswer.selectOption({ label: "No" });
  assert.equal(await urgencyReason.inputValue(), "");
  await urgencyReason.fill("Reviewed: no immediate deadline.");
  await applyEdit();
  await p.getByRole("button", { name: "Save changes", exact: true }).click();
  await p.waitForFunction(
    () => document.querySelector("#notice").textContent === "Changes saved.",
  );
  await p.reload();
  await openCase("refund-yes");
  assert.equal(
    await urgencyReason.inputValue(),
    "Reviewed: no immediate deadline.",
  );
  assert.equal(await urgencyAnswer.locator("option:checked").innerText(), "No");
  await cancelEdit();
  collection = await call("get_evaluation", { evaluationId: created.id });
  collection = await call("remove_evaluation_question", {
    evaluationId: created.id,
    revision: collection.revision,
    questionId: "urgency",
  });
  assert.equal(collection.suite.questions.length, 1);
  const retained = await call("get_run", { runId: multiAccepted.id });
  assert.equal(
    retained.run.suite.questions.length,
    2,
    "saved run snapshots remain intact",
  );
  await call("open_evaluation", { evaluationId: created.id, tab: "cases" });
  let enteredArchive, releaseArchive;
  const archiveEntered = new Promise((resolve) => {
    enteredArchive = resolve;
  });
  const archiveGate = new Promise((resolve) => {
    releaseArchive = resolve;
  });
  const archiveUrl = `**/api/evaluations/${created.id}/archive`;
  await p.route(archiveUrl, async (route) => {
    enteredArchive();
    await archiveGate;
    await route.continue();
  });
  const pendingArchive = call("archive_evaluation", {
    evaluationId: created.id,
    revision: collection.revision,
  });
  await archiveEntered;
  await openCase("refund-yes");
  await editorName.fill("Edited while archive pending");
  await applyEdit();
  releaseArchive();
  const racedArchive = await pendingArchive;
  assert.ok(racedArchive.archivedAt);
  await p.unroute(archiveUrl);
  await p.getByRole("button", { name: "Save changes", exact: true }).click();
  await p.waitForFunction(
    () => document.querySelector("#notice").textContent === "Changes saved.",
  );
  collection = await call("get_evaluation", { evaluationId: created.id });
  assert.equal(collection.suite.cases[0].name, "Edited while archive pending");
  collection = await call("restore_evaluation", {
    evaluationId: created.id,
    revision: collection.revision,
  });
  const archiveStale = await call("archive_evaluation", {
    evaluationId: created.id,
    revision: 1,
  });
  assert.equal(archiveStale.isError, true);
  const archived = await call("archive_evaluation", {
    evaluationId: created.id,
    revision: collection.revision,
  });
  assert.ok(archived.archivedAt);
  assert.deepEqual(archived.suite, collection.suite);
  const archiveRun = await call("run_evaluation", { evaluationId: created.id });
  assert.equal(archiveRun.isError, true);
  assert.match(archiveRun.error, /Restore/);
  await p.locator("[data-home]").first().click();
  await p.waitForURL(url + "/");
  assert.equal(await p.locator(`[data-evaluation="${created.id}"]`).count(), 0);
  await p.locator("#archive-filter").selectOption("archived");
  assert.match(
    await p.locator(".evaluation-table").innerText(),
    /Refund requests/,
  );
  await p
    .getByRole("button", { name: "Restore Refund requests", exact: true })
    .click();
  await p.waitForFunction(
    () =>
      document.querySelector("#notice").textContent === "Evaluation restored.",
  );
  collection = await call("get_evaluation", { evaluationId: created.id });
  assert.equal(collection.archivedAt, null);
  assert.ok(collection.runs.some((run) => run.id === multiAccepted.id));
  await call("open_evaluation", {
    evaluationId: created.id,
    tab: "definition",
  });
  await p.locator('[data-suite="name"]').fill("Unsaved name");
  assert.equal(
    await p
      .getByRole("button", { name: "Archive evaluation", exact: true })
      .isDisabled(),
    true,
  );
  const archiveBlocked = await call("archive_evaluation", {
    evaluationId: created.id,
    revision: collection.revision,
  });
  assert.equal(archiveBlocked.isError, true);
  await p.getByRole("button", { name: "Save changes", exact: true }).click();
  await p.waitForFunction(
    () => document.querySelector("#notice").textContent === "Changes saved.",
  );
  await p
    .getByRole("button", { name: "Archive evaluation", exact: true })
    .click();
  await p.waitForURL(url + "/");
  collection = await call("get_evaluation", { evaluationId: created.id });
  assert.ok(collection.archivedAt);
  const restored = await call("restore_evaluation", {
    evaluationId: created.id,
    revision: collection.revision,
  });
  assert.equal(restored.archivedAt, null);
  await call("open_evaluation", { evaluationId: originalId, tab: "cases" });
  await p.setViewportSize({ width: 1440, height: 950 });
  const beforeSidebarRun = requests.length;
  const sidebarLink = p.locator(`.sidebar [data-evaluation="${created.id}"]`);
  await sidebarLink.click();
  await p.waitForURL(`**/evaluations/${created.id}/results`);
  assert.equal(
    requests.length,
    beforeSidebarRun,
    "clicking row link does not run",
  );
  const sidebarPlay = p.locator(`[data-sidebar-run="${created.id}"]`);
  await p.locator(`.sidebar [data-evaluation="${originalId}"]`).hover();
  assert.equal(
    await sidebarPlay.evaluate((el) => getComputedStyle(el).opacity),
    "0",
  );
  await p.locator(`.sidebar [data-evaluation="${created.id}"]`).focus();
  assert.equal(
    await sidebarPlay.evaluate((el) => getComputedStyle(el).opacity),
    "1",
    "keyboard focus reveals play",
  );
  await p.locator(`.sidebar [data-evaluation="${created.id}"]`).hover();
  await p.screenshot({ path: "/tmp/jevals-sidebar-play.png", fullPage: true });
  await sidebarPlay.click();
  await p.waitForURL(`**/results?run=*`);
  await openDiagnostics();
  await p.waitForSelector('.primary-results [data-run-outcome="complete"]');
  assert.equal(
    requests.length - beforeSidebarRun,
    1,
    "explicit play button runs exactly once",
  );
  await p.getByRole("link", { name: "Questions", exact: true }).click();
  await p.waitForFunction(
    (page) => document.querySelector(".workspace")?.dataset.page === page,
    "definition",
  );
  await renameQuestion("judgment", "Unsaved question name");
  assert.equal(
    await p.locator(`[data-sidebar-run="${created.id}"]`).isDisabled(),
    true,
  );
  const concurrentCases = [
    {
      id: "c",
      name: "Refund",
      state: { message: "Please refund this order." },
      expected: true,
      rationale: "Explicit request.",
    },
  ];
  const evalA = await call("create_evaluation", {
    ...suite,
    name: "Concurrent A",
    cases: concurrentCases,
  });
  const evalB = await call("create_evaluation", {
    ...suite,
    name: "Concurrent B",
    cases: concurrentCases,
  });
  let releaseResponses;
  responseGate = new Promise((resolve) => {
    releaseResponses = resolve;
  });
  const requestCount = requests.length;
  await call("open_evaluation", { evaluationId: evalA.id, tab: "results" });
  await p.getByRole("button", { name: "Run evaluation", exact: true }).click();
  await p.waitForFunction(
    (id) =>
      document
        .querySelector(`[data-sidebar-run="${id}"]`)
        ?.getAttribute("aria-busy") === "true",
    evalA.id,
  );
  assert.equal(
    await p.locator(`[data-sidebar-run="${originalId}"]`).isDisabled(),
    false,
  );
  await p.locator(`.sidebar [data-evaluation="${evalB.id}"]`).hover();
  await p.locator(`[data-sidebar-run="${evalB.id}"]`).click();
  await p.waitForFunction(
    (id) =>
      document
        .querySelector(`[data-sidebar-run="${id}"]`)
        ?.getAttribute("aria-busy") === "true",
    evalB.id,
  );
  for (let i = 0; i < 100 && requests.length < requestCount + 2; i++)
    await p.waitForTimeout(20);
  assert.equal(
    requests.length - requestCount,
    2,
    "different evaluations reach provider concurrently",
  );
  const runningA = await call("get_evaluation", { evaluationId: evalA.id });
  const runningB = await call("get_evaluation", { evaluationId: evalB.id });
  assert.equal(runningA.runs[0].status, "running");
  assert.equal(runningB.runs[0].status, "running");
  const duplicateA = await call("run_evaluation", { evaluationId: evalA.id });
  assert.equal(duplicateA.isError, true);
  assert.match(duplicateA.error, /already running/);
  await p.locator("[data-home]").first().hover();
  assert.equal(
    await p
      .locator(`[data-sidebar-run="${originalId}"]`)
      .evaluate((el) => getComputedStyle(el).opacity),
    "0",
  );
  assert.equal(await p.locator(`.sidebar .is-running .run-spinner`).count(), 2);
  releaseResponses();
  responseGate = null;
  for (const run of [runningA.runs[0], runningB.runs[0]]) {
    let completed;
    for (let i = 0; i < 100; i++) {
      completed = await call("get_run", { runId: run.id });
      if (completed.run.status !== "running") break;
      await p.waitForTimeout(20);
    }
    assert.equal(completed.run.status, "complete");
    assert.equal(completed.metrics.accuracy, 1);
  }
  // The same saved dataset succeeds, partially succeeds, then fails completely.
  // Exercise provider decoding, persisted outcomes, native WebMCP and visible status.
  const outcomeEval = await call("create_evaluation", {
    name: "Answer integrity",
    description: "Check that a missing sibling answer preserves valid results.",
    questions: ["judgment", "second"].map((id) => ({
      id,
      name: id === "judgment" ? "Refund" : "Second judgment",
      type: "noul",
      instructions: "Does the message request a refund?",
      yes: "Explicit refund request",
      no: "No refund request",
      threshold: 0.5,
    })),
    cases: [
      {
        id: "refund",
        name: "Refund request",
        state: { message: "Please refund my order" },
        expectations: {
          judgment: { value: true, rationale: "Explicit request" },
          second: { value: true, rationale: "Same reviewed request" },
        },
      },
    ],
  });
  const finishOutcomeRun = async () => {
    const accepted = await call("run_evaluation", {
      evaluationId: outcomeEval.id,
    });
    assert.ok(accepted.id, JSON.stringify(accepted));
    let report;
    for (let i = 0; i < 100; i++) {
      report = await call("get_run", { runId: accepted.id });
      if (report.run.status !== "running") return report;
      await p.waitForTimeout(20);
    }
    assert.fail("outcome run did not finish");
  };
  const successful = await finishOutcomeRun();
  assert.equal(successful.outcome, "complete");
  responseMode = "partial";
  const partial = await finishOutcomeRun();
  assert.equal(partial.outcome, "partial");
  assert.equal(
    partial.run.status,
    "failed",
    "stored status remains compatible",
  );
  assert.equal(partial.questionMetrics.judgment.accuracy, 1);
  assert.equal(partial.questionMetrics.second.accuracy, null);
  assert.equal(partial.metrics.inputTokens, 100, "request tokens counted once");
  assert.equal(
    (await call("export_run", { runId: partial.run.id })).outcome,
    "partial",
  );
  await p.goto(
    `${url}/evaluations/${outcomeEval.id}/results?run=${partial.run.id}`,
  );
  await openDiagnostics();
  await p.waitForSelector('.primary-results [data-run-outcome="partial"]');
  assert.equal(
    await p
      .locator('.primary-results [data-run-outcome="partial"] svg')
      .count(),
    1,
  );
  assert.match(
    await p.locator(".run-outcome-note").textContent(),
    /Valid answers/,
  );
  const partialHistory = p.locator(
    `.history-data [data-history-run="${partial.run.id}"]`,
  );
  const successfulHistory = p.locator(
    `.history-data [data-history-run="${successful.run.id}"]`,
  );
  assert.doesNotMatch(
    await partialHistory.evaluate(
      (element) => element.closest("tr").textContent,
    ),
    /Refund · Second judgment/,
  );
  assert.match(
    await successfulHistory.evaluate(
      (element) => element.closest("tr").textContent,
    ),
    /Refund · Second judgment/,
  );
  await selectResult("second");
  assert.match(await p.locator(".summary").textContent(), /Incomplete/);
  assert.match(
    await diagnostics.locator(".verdict").first().textContent(),
    /Error/,
  );
  await selectResult("judgment");
  assert.match(await p.locator(".summary").textContent(), /100%/);
  const visualDir = mkdtempSync(join(tmpdir(), "jevals-noul-foundation-"));
  await p.screenshot({
    path: join(visualDir, "partial-desktop.png"),
    fullPage: true,
  });
  await p.setViewportSize({ width: 390, height: 844 });
  await p.screenshot({
    path: join(visualDir, "partial-mobile.png"),
    fullPage: true,
  });
  assert.equal(
    await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    true,
  );
  await p.setViewportSize({ width: 1440, height: 950 });
  responseMode = "failed";
  const failed = await finishOutcomeRun();
  assert.equal(failed.outcome, "failed");
  assert.equal(failed.questionMetrics.judgment.accuracy, null);
  assert.equal(failed.metrics.cost, null);
  responseMode = "complete";
  await p.goto(
    `${url}/evaluations/${outcomeEval.id}/results?run=${failed.run.id}`,
  );
  await openDiagnostics();
  await p.waitForSelector('.primary-results [data-run-outcome="failed"]');
  assert.equal(
    await p.locator('.primary-results [data-run-outcome="failed"] svg').count(),
    1,
  );
  assert.match(
    await p.locator(".run-outcome-note").textContent(),
    /No valid answers/,
  );
  assert.doesNotMatch(
    await p
      .locator(`.history-data [data-history-run="${failed.run.id}"]`)
      .evaluate((element) => element.closest("tr").textContent),
    /Refund · Second judgment/,
  );
  await p.screenshot({
    path: join(visualDir, "failed-desktop.png"),
    fullPage: true,
  });
  await p.locator("[data-home]").first().click();
  const outcomeRow = p
    .locator(".evaluation-table tr")
    .filter({ hasText: "Answer integrity" });
  await outcomeRow.locator('[data-run-outcome="failed"]').waitFor();
  await p.locator("#status-filter").selectOption("failed");
  assert.equal(
    await outcomeRow.count(),
    1,
    "partial and failed outcomes retain failed status filter compatibility",
  );
  console.log(`Noul outcome visual evidence: ${visualDir}`);
  // Pending saves, navigation and agent-triggered refresh share the workspace policy.
  const draftEval = await call("create_evaluation", {
    ...suite,
    name: "Draft reconciliation",
    cases: [
      {
        id: "draft",
        name: "Draft case",
        state: { message: "Please refund my order." },
        expected: true,
        rationale: "Reviewed refund request",
      },
    ],
  });
  await call("open_evaluation", { evaluationId: draftEval.id, tab: "cases" });
  await editMessage("draft", "Snapshot sent to storage");
  let enteredSave, releaseSave;
  const saveEntered = new Promise((resolve) => {
    enteredSave = resolve;
  });
  const saveGate = new Promise((resolve) => {
    releaseSave = resolve;
  });
  const draftEndpoint = (url) =>
    url.pathname === `/api/evaluations/${draftEval.id}`;
  const saveRoute = async (route) => {
    if (route.request().method() === "PUT") {
      enteredSave();
      await saveGate;
    }
    await route.continue();
  };
  await p.route(draftEndpoint, saveRoute);
  await p.getByRole("button", { name: "Save changes", exact: true }).click();
  await saveEntered;
  assert.equal(await p.locator("#save").isDisabled(), true);
  await openCase("draft");
  assert.equal(
    await caseMessage.isEnabled(),
    true,
    "editing stays available during save",
  );
  await caseMessage.fill("Newer edit during pending save");
  await applyEdit();
  const refreshTrigger = await call("create_evaluation", {
    name: "Agent refresh during save",
  });
  assert.ok(refreshTrigger.id);
  await openCase("draft");
  assert.equal(
    await caseMessage.inputValue(),
    "Newer edit during pending save",
  );
  await cancelEdit();
  await call("open_evaluation", { evaluationId: originalId, tab: "results" });
  const blockedDuringSave = await call("update_evaluation_definition", {
    evaluationId: draftEval.id,
    revision: draftEval.revision,
    changes: { name: "Blocked agent overwrite" },
  });
  assert.equal(blockedDuringSave.isError, true);
  releaseSave();
  let savedDraft;
  for (let i = 0; i < 100; i++) {
    savedDraft = await call("get_evaluation", { evaluationId: draftEval.id });
    if (savedDraft.revision > draftEval.revision) break;
    await p.waitForTimeout(20);
  }
  assert.equal(
    JSON.parse(savedDraft.suite.cases[0].state).message,
    "Snapshot sent to storage",
  );
  await p.unroute(draftEndpoint, saveRoute);
  await call("open_evaluation", { evaluationId: draftEval.id, tab: "cases" });
  await openCase("draft");
  assert.equal(
    await caseMessage.inputValue(),
    "Newer edit during pending save",
  );
  await cancelEdit();
  assert.match(await p.locator("#save-state").textContent(), /Unsaved/);
  await p.getByRole("button", { name: "Save changes", exact: true }).click();
  await p.waitForFunction(
    () => document.querySelector("#notice").textContent === "Changes saved.",
  );
  const afterSecondSave = await call("get_evaluation", {
    evaluationId: draftEval.id,
  });
  assert.equal(afterSecondSave.revision, draftEval.revision + 2);
  assert.equal(
    JSON.parse(afterSecondSave.suite.cases[0].state).message,
    "Newer edit during pending save",
  );

  // An agent's initially clean read must not authorize a write after a human starts editing.
  let enteredAgentRead,
    releaseAgentRead,
    gateFirstRead = true,
    agentWrites = 0;
  const agentReadEntered = new Promise((resolve) => {
    enteredAgentRead = resolve;
  });
  const agentReadGate = new Promise((resolve) => {
    releaseAgentRead = resolve;
  });
  const agentReadRoute = async (route) => {
    if (route.request().method() === "GET" && gateFirstRead) {
      gateFirstRead = false;
      enteredAgentRead();
      await agentReadGate;
    }
    if (route.request().method() === "PUT") agentWrites++;
    await route.continue();
  };
  await p.route(draftEndpoint, agentReadRoute);
  const delayedAgent = call("update_evaluation_definition", {
    evaluationId: draftEval.id,
    revision: afterSecondSave.revision,
    changes: { name: "Agent replacement" },
  });
  await agentReadEntered;
  await editMessage("draft", "Human edit during agent read");
  releaseAgentRead();
  const agentRejected = await delayedAgent;
  assert.equal(agentRejected.isError, true);
  assert.match(agentRejected.error, /unsaved UI edits/);
  assert.equal(agentWrites, 0, "agent preflight is rechecked before a write");
  await p.unroute(draftEndpoint, agentReadRoute);
  await p.getByRole("button", { name: "Save changes", exact: true }).click();
  await p.waitForFunction(
    () => document.querySelector("#notice").textContent === "Changes saved.",
  );
  const savedAfterAgentRead = await call("get_evaluation", {
    evaluationId: draftEval.id,
  });
  assert.equal(
    JSON.parse(savedAfterAgentRead.suite.cases[0].state).message,
    "Human edit during agent read",
  );
  assert.equal(savedAfterAgentRead.suite.name, "Draft reconciliation");
  // Editing a question after a completed save still targets the current document.
  await p.getByRole("link", { name: "Questions", exact: true }).click();
  await p.waitForFunction(
    (page) => document.querySelector(".workspace")?.dataset.page === page,
    "definition",
  );
  await renameQuestion("judgment", "First saved name");
  await p.getByRole("button", { name: "Save changes", exact: true }).click();
  await p.waitForFunction(
    () => document.querySelector("#notice").textContent === "Changes saved.",
  );
  await renameQuestion("judgment", "Second saved name");
  await p.getByRole("button", { name: "Save changes", exact: true }).click();
  await p.waitForFunction(
    () => document.querySelector("#notice").textContent === "Changes saved.",
  );
  assert.equal(
    (await call("get_evaluation", { evaluationId: draftEval.id })).suite
      .questions[0].name,
    "Second saved name",
  );
  // Canonical Choice-first mixed Jeval: agent authoring, UI option edits, expectations, and typed traces.
  const capabilities = await call("get_eval_framework");
  assert.equal(
    capabilities.questionTypes.find((q) => q.type === "choice").enabled,
    true,
  );
  assert.equal(
    capabilities.questionTypes.find((q) => q.type === "score").enabled,
    true,
  );
  let mixed = await call("create_evaluation", {
    name: "Support triage — mixed primitives",
    description: "Route support tickets and check refund requests together.",
    stateSchema: [
      {
        key: "message",
        label: "Support message",
        type: "long-text",
        required: true,
        defaultValue: "",
      },
    ],
    questions: [
      {
        id: "department",
        name: "Support department",
        type: "choice",
        instructions: "Which team should handle this ticket?",
        criteria: {
          returns: "Exchanges and refunds",
          shipping: "Delivery status",
          billing: "Charges and invoices",
        },
      },
      {
        id: "refund",
        name: "Refund requested",
        type: "noul",
        instructions: "Does this message request a refund?",
        yes: "Explicit money-back request",
        no: "No money-back request",
        threshold: 0.5,
      },
    ],
    cases: [
      {
        id: "ticket",
        name: "Wrong-size refund",
        state: { message: "Please refund my shoes; they are the wrong size." },
        expectations: {
          department: { value: "returns", rationale: "Wrong size and refund" },
          refund: { value: true, rationale: "Explicit refund request" },
        },
      },
    ],
  });
  assert.ok(mixed.id);
  assert.equal("instructions" in mixed.suite, false);
  await call("open_evaluation", { evaluationId: mixed.id, tab: "definition" });
  await openQuestion("department");
  const questionInput = editor.locator('[name="instructions"]');
  const originalInstructions = await questionInput.inputValue();
  await questionInput.fill(
    "Route `message` to `returns`; ignore `missing_field`.",
  );
  assert.deepEqual(await p.locator("[data-reference-kind]").allTextContents(), [
    "messageSupport message",
    "returnsChoice option",
    "missing_fieldNot found in state or options",
  ]);
  await questionInput.fill(
    Array.from(
      { length: 10 },
      (_, index) => `Instruction line ${index + 1}`,
    ).join("\n"),
  );
  assert.equal(
    await questionInput.evaluate(
      (element) => element.scrollHeight <= element.clientHeight + 1,
    ),
    true,
    "Question input grows to show multiline instructions without scrolling",
  );
  await p.setViewportSize({ width: 390, height: 844 });
  await p.waitForFunction(
    () => {
      const element = document.querySelector(
        '#authoring-dialog [name="instructions"]',
      );
      return element.scrollHeight <= element.clientHeight + 1;
    },
    undefined,
    { timeout: 2_000 },
  );
  await p.setViewportSize({ width: 1440, height: 950 });
  await questionInput.fill(originalInstructions);
  const optionLabels = editor.getByLabel("Option label", { exact: true });
  const optionDescriptions = editor.locator("[data-option-description]");
  assert.equal(await optionLabels.first().inputValue(), "returns");
  await optionLabels.first().fill("returns_renamed");
  await applyEdit();
  await p.getByRole("link", { name: "Cases", exact: true }).click();
  await p.waitForFunction(
    (page) => document.querySelector(".workspace")?.dataset.page === page,
    "cases",
  );
  const ticketCount = p.locator("#edit-case-ticket small");
  const department = editor.getByRole("group", { name: /Support department/ });
  const departmentAnswer = department.getByRole("combobox");
  const departmentReason = department.getByLabel(/Why this answer/);
  assert.match(await ticketCount.innerText(), /^1 expected answer/);
  await openCase("ticket");
  assert.equal(await departmentAnswer.inputValue(), "");
  assert.equal(
    await editor
      .getByRole("group", { name: /Refund requested/ })
      .locator("option:checked")
      .innerText(),
    "Yes",
  );
  await departmentAnswer.selectOption({ label: "returns_renamed" });
  await applyEdit();
  assert.equal(await ticketCount.innerText(), "2 expected answers");
  await openCase("ticket");
  assert.equal(
    await departmentAnswer.locator("option:checked").innerText(),
    "returns_renamed",
  );
  await cancelEdit();
  await p.getByRole("link", { name: "Questions", exact: true }).click();
  await p.waitForFunction(
    (page) => document.querySelector(".workspace")?.dataset.page === page,
    "definition",
  );
  await openQuestion("department");
  assert.equal(await optionLabels.first().inputValue(), "returns_renamed");
  await optionLabels.first().fill("returns");
  const shipping = optionLabels.nth(1);
  assert.equal(await shipping.inputValue(), "shipping");
  for (const label of ["shipping_renamed", "shipping"]) {
    await shipping.fill(label);
    await p.keyboard.press("Tab");
    assert.equal(
      await optionDescriptions
        .nth(1)
        .evaluate((el) => document.activeElement === el),
      true,
      "Tab moves from the edited option label to its description",
    );
  }
  await editor.getByRole("button", { name: "Add option", exact: true }).click();
  assert.equal(await optionLabels.count(), 4);
  await editor
    .getByRole("button", { name: "Remove option 4", exact: true })
    .click();
  assert.equal(await optionLabels.count(), 3);
  await applyEdit();
  await p.getByRole("button", { name: "Add primitive", exact: true }).click();
  await p.locator('#authoring-dialog [name="type"]').selectOption("choice");
  await p.locator('#authoring-dialog [name="name"]').fill("Another choice");
  await p
    .locator('#authoring-dialog [name="instructions"]')
    .fill("Which option?");
  await p
    .locator('#authoring-dialog [name="criteria"]')
    .fill("first | First option\nsecond | Second option");
  await p.screenshot({
    path: "/tmp/jevals-authoring-desktop.png",
    fullPage: true,
  });
  await p.setViewportSize({ width: 390, height: 844 });
  await p.screenshot({
    path: "/tmp/jevals-authoring-mobile.png",
    fullPage: true,
  });
  assert.equal(
    await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    true,
  );
  await p.setViewportSize({ width: 1440, height: 950 });
  await p.locator('#authoring-dialog button[type="submit"]').click();
  await p.waitForSelector("#authoring-dialog", { state: "detached" });
  const addedChoice = p.getByRole("button", { name: /Another choice/ });
  await addedChoice.click();
  assert.equal(await optionLabels.count(), 2);
  await closeEditor("Remove question");
  assert.equal(await addedChoice.count(), 0);
  await p.getByRole("link", { name: "Cases", exact: true }).click();
  await p.waitForFunction(
    (page) => document.querySelector(".workspace")?.dataset.page === page,
    "cases",
  );
  await openCase("ticket");
  assert.equal(await departmentAnswer.inputValue(), "");
  await departmentAnswer.selectOption({ label: "returns" });
  await departmentReason.fill("Wrong-size refund goes to returns.");
  await departmentAnswer.selectOption({ label: "Label later" });
  assert.equal(await departmentReason.inputValue(), "");
  await applyEdit();
  assert.match(await ticketCount.innerText(), /^1 expected answer/);
  await openCase("ticket");
  assert.equal(await departmentAnswer.inputValue(), "");
  await departmentAnswer.selectOption({ label: "returns" });
  await departmentReason.fill("Wrong-size refund goes to returns.");
  await applyEdit();
  assert.equal(await ticketCount.innerText(), "2 expected answers");
  await p.getByRole("button", { name: "Save changes", exact: true }).click();
  await p.waitForFunction(
    () => document.querySelector("#notice").textContent === "Changes saved.",
  );
  mixed = await call("get_evaluation", { evaluationId: mixed.id });
  assert.equal(mixed.suite.cases[0].expectations.department.value, "returns");
  const choiceVisualDir = mkdtempSync(join(tmpdir(), "jevals-choice-"));
  await p.setViewportSize({ width: 1440, height: 950 });
  await p.getByRole("link", { name: "Questions", exact: true }).click();
  await p.waitForFunction(
    (page) => document.querySelector(".workspace")?.dataset.page === page,
    "definition",
  );
  await p.screenshot({
    path: join(choiceVisualDir, "definition-desktop.png"),
    fullPage: true,
  });
  const callsBeforeMixed = requests.length;
  responseMode = "complete";
  const mixedAccepted = await call("run_evaluation", {
    evaluationId: mixed.id,
  });
  let mixedRun;
  for (let i = 0; i < 100; i++) {
    mixedRun = await call("get_run", { runId: mixedAccepted.id });
    if (mixedRun.run.status !== "running") break;
    await p.waitForTimeout(50);
  }
  assert.equal(mixedRun.outcome, "complete");
  assert.equal(
    requests.length,
    callsBeforeMixed + 1,
    "mixed types share one request",
  );
  assert.equal(requests.at(-1).questions.department.type, "choice");
  assert.equal(requests.at(-1).questions.refund.type, "noul");
  assert.equal(mixedRun.questionMetrics.department.accuracy, 1);
  assert.equal(mixedRun.questionMetrics.refund.accuracy, 1);
  assert.equal(mixedRun.metrics.inputTokens, 100);
  await call("open_evaluation", { evaluationId: mixed.id, tab: "results" });
  await selectResult("department");
  assert.equal(await p.locator(".primitive-results-table").isVisible(), true);
  assert.equal(
    await p.locator(".run-quality-summary").getAttribute("open"),
    null,
  );
  await p.locator(".run-quality-summary > summary").click();
  assert.match(
    await p.locator(".primitive-summary").innerText(),
    /Multiclass Brier/,
  );
  await p.locator(".run-quality-summary > summary").click();
  assert.equal(
    await diagnostics
      .getByRole("columnheader", { name: "Jev returned", exact: true })
      .count(),
    1,
  );
  assert.equal(
    await p.getByRole("columnheader", { name: "P(yes)", exact: true }).count(),
    0,
  );
  assert.match(
    await p.locator(".probability-bars").innerText(),
    /Returns.*80%/s,
  );
  assert.match(
    await p
      .locator(".run-meta")
      .allTextContents()
      .then((a) => a.join(" ")),
    /100 input/,
  );
  await p.screenshot({
    path: join(choiceVisualDir, "results-desktop.png"),
    fullPage: true,
  });
  await p.setViewportSize({ width: 390, height: 844 });
  await p.screenshot({
    path: join(choiceVisualDir, "results-mobile.png"),
    fullPage: true,
  });
  assert.equal(
    await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    true,
  );
  await p.getByRole("link", { name: "Cases", exact: true }).click();
  await p.waitForFunction(
    (page) => document.querySelector(".workspace")?.dataset.page === page,
    "cases",
  );
  await openCase("ticket");
  assert.equal(
    await departmentAnswer.locator("option:checked").innerText(),
    "returns",
  );
  await p.screenshot({
    path: join(choiceVisualDir, "cases-mobile.png"),
    fullPage: true,
  });
  await cancelEdit();
  await p.setViewportSize({ width: 1440, height: 950 });
  responseMode = "partial-choice";
  const partialChoiceAccepted = await call("run_evaluation", {
    evaluationId: mixed.id,
  });
  let partialChoice;
  for (let i = 0; i < 100; i++) {
    partialChoice = await call("get_run", { runId: partialChoiceAccepted.id });
    if (partialChoice.run.status !== "running") break;
    await p.waitForTimeout(50);
  }
  assert.equal(partialChoice.outcome, "partial");
  assert.equal(partialChoice.questionMetrics.refund.accuracy, 1);
  assert.equal(partialChoice.questionMetrics.department.accuracy, null);
  await call("open_evaluation", { evaluationId: mixed.id, tab: "results" });
  await selectResult("refund");
  await p.locator("[data-trace]").click();
  assert.doesNotMatch(
    await p.locator("#trace .trace-meta").innerText(),
    /Explicit refund request/,
  );
  assert.match(
    await p.locator("#trace .trace-rationale").innerText(),
    /Why this is the expected answer[\s\S]*Explicit refund request/,
  );
  assert.match(
    await p.locator("#trace .trace-error").innerText(),
    /Request error:[\s\S]*invalid/,
  );
  const trace = await p.locator("#trace pre").innerText();
  const traceJson = JSON.parse(trace);
  assert.match(traceJson.error, /invalid/);
  assert.equal(
    traceJson.answer.error,
    null,
    "selected success retains aggregate request failure",
  );
  assert.equal(traceJson.questionId, "refund");
  assert.match(
    await p
      .locator(`.history-data [data-history-run="${mixedAccepted.id}"]`)
      .evaluate((element) => element.closest("tr").textContent),
    /Support department · Refund requested/,
    "fully successful comparable run remains best",
  );
  assert.doesNotMatch(
    await p
      .locator(`.history-data [data-history-run="${partialChoiceAccepted.id}"]`)
      .evaluate((element) => element.closest("tr").textContent),
    /Support department · Refund requested/,
  );
  await p.screenshot({
    path: join(choiceVisualDir, "partial-trace-desktop.png"),
    fullPage: true,
  });
  await p.setViewportSize({ width: 390, height: 844 });
  await p.screenshot({
    path: join(choiceVisualDir, "partial-trace-mobile.png"),
    fullPage: true,
  });
  assert.equal(
    await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    true,
  );
  await p.setViewportSize({ width: 1440, height: 950 });
  await selectResult("department");
  assert.match(
    await p.locator(".primitive-results-table tbody").innerText(),
    /Error/,
  );
  assert.equal(
    await p
      .locator(".primitive-results-table tbody tr")
      .first()
      .locator("td")
      .count(),
    4,
  );
  const mixedExport = await call("export_run", { runId: mixedAccepted.id });
  assert.equal(mixedExport.run.results[0].answers.department.choice, "returns");
  assert.equal(mixedExport.questionMetrics.department.accuracy, 1);
  const singleChoice = await call("create_evaluation", {
    name: "Choice only",
    questions: [mixed.suite.questions[0]],
    cases: [
      {
        ...mixed.suite.cases[0],
        expectations: {
          department: { value: "returns", rationale: "Reviewed" },
        },
      },
    ],
  });
  responseMode = "complete";
  const singleAccepted = await call("run_evaluation", {
    evaluationId: singleChoice.id,
  });
  for (let i = 0; i < 100; i++) {
    const value = await call("get_run", { runId: singleAccepted.id });
    if (value.run.status !== "running") {
      assert.equal(value.outcome, "complete");
      assert.equal(value.metrics.accuracy, 1);
      break;
    }
    await p.waitForTimeout(50);
  }
  const noulQuestion = mixed.suite.questions.find(
    (question) => question.type === "noul",
  );
  assert.ok(noulQuestion);
  const singleNoul = await call("create_evaluation", {
    name: "Noul only history",
    questions: [noulQuestion],
    cases: [
      {
        ...mixed.suite.cases[0],
        expectations: {
          [noulQuestion.id]: { value: true, rationale: "Reviewed" },
        },
      },
    ],
  });
  const singleNoulAccepted = await call("run_evaluation", {
    evaluationId: singleNoul.id,
  });
  for (let i = 0; i < 100; i++) {
    const value = await call("get_run", { runId: singleNoulAccepted.id });
    if (value.run.status !== "running") break;
    await p.waitForTimeout(50);
  }
  let releaseSingleNoulQuality;
  let markSingleNoulQualityStarted;
  const singleNoulQualityStarted = new Promise((resolve) => {
    markSingleNoulQualityStarted = resolve;
  });
  const singleNoulQualityGate = new Promise((resolve) => {
    releaseSingleNoulQuality = resolve;
  });
  let singleNoulQualityRequests = 0;
  const singleNoulQualityMatcher = (uri) =>
    uri.pathname === `/api/evaluations/${singleNoul.id}/noul-quality`;
  await p.route(singleNoulQualityMatcher, async (route) => {
    singleNoulQualityRequests++;
    if (singleNoulQualityRequests === 1) {
      markSingleNoulQualityStarted();
      await singleNoulQualityGate;
    }
    await route.continue();
  });
  await call("open_evaluation", {
    evaluationId: singleNoul.id,
    tab: "results",
  });
  await singleNoulQualityStarted;
  await call("open_evaluation", { evaluationId: mixed.id, tab: "results" });
  releaseSingleNoulQuality();
  await call("open_evaluation", {
    evaluationId: singleNoul.id,
    tab: "results",
  });
  await p.locator(".comparison-history > summary").click();
  await p.waitForSelector(".noul-quality-grid");
  assert.equal(
    singleNoulQualityRequests,
    2,
    "returning after a canceled Noul load starts a fresh request",
  );
  await p.unroute(singleNoulQualityMatcher);
  await p.locator("#question-overview-chart svg").waitFor();
  assert.equal(
    await p.locator("#question-overview-chart svg").count(),
    1,
    "a single Noul keeps its primary-metric trend available",
  );
  assert.equal(
    await p.evaluate(() => {
      const grid = document.querySelector(".noul-quality-grid");
      const overview = document.querySelector(".question-overview");
      return Boolean(
        grid &&
        overview &&
        grid.compareDocumentPosition(overview) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      );
    }),
    true,
    "Noul case quality precedes the supporting question trends",
  );
  assert.match(
    await p.locator(".history-legend").innerText(),
    /Partial run[\s\S]*Best observed[\s\S]*Case-set boundary/,
  );
  await call("open_evaluation", { evaluationId: mixed.id, tab: "results" });
  console.log("Choice visual evidence:", choiceVisualDir);

  // Large saved history: index pages and selected views stay trace-free; best spans all pages.
  const historyEval = await call("create_evaluation", {
    name: "History read verification",
    questions: mixed.suite.questions,
    cases: mixed.suite.cases,
  });
  const historyStore = new Store(join(dir, "test.sqlite"));
  const historyIds = [];
  let preservedBest;
  try {
    for (let i = 0; i < 35; i++) {
      const id = `history-${String(i).padStart(2, "0")}`;
      historyIds.push(id);
      const probability = i === 0 ? 0.99 : i === 1 ? 0.55 : i === 2 ? 0.2 : 0.8;
      const runSuite = structuredClone(historyEval.suite);
      if (i >= 25) runSuite.model = "jev-history-revision";
      if (i >= 30)
        runSuite.questions[0].instructions =
          "Decide whether the customer explicitly requests a refund.";
      const c = runSuite.cases[0];
      const raw = {
        refund: { type: "noul", noul: probability },
        department: {
          type: "choice",
          choice: "returns",
          confidence: 0.7,
          probabilities: {
            returns: probability,
            shipping: (1 - probability) / 2,
            billing: (1 - probability) / 2,
          },
        },
      };
      historyStore.saveRun({
        id,
        evaluationId: historyEval.id,
        createdAt: new Date(Date.UTC(2026, 8, 17, 12, 0, i)).toISOString(),
        suite: runSuite,
        datasetKey: i === 20 ? "alternate-history-fixture" : "history-fixture",
        status: "complete",
        results: [
          {
            case: c,
            answers: decodeAnswers(runSuite, c, raw),
            latencyMs: 20,
            inputTokens: 100,
            outputTokens: 5,
            cost: 0.0000042,
            error: null,
            request: { ...raw, marker: `lazy-request-${i}`.repeat(1000) },
            response: { ...raw, marker: `lazy-response-${i}`.repeat(1000) },
          },
        ],
      });
    }
    preservedBest = historyStore.snapshot(historyIds[0]);
  } finally {
    historyStore.db.close();
  }
  const historyMetadata = await call("get_evaluation", {
    evaluationId: historyEval.id,
  });
  assert.equal(historyMetadata.runs.length, 20);
  assert.ok(historyMetadata.runCursor);
  assert.equal(historyMetadata.selectedRun, null);
  assert.equal(JSON.stringify(historyMetadata).includes("lazy-request"), false);
  const firstHistory = await call("list_evaluation_runs", {
    evaluationId: historyEval.id,
  });
  const olderHistory = await call("list_evaluation_runs", {
    evaluationId: historyEval.id,
    before: firstHistory.nextCursor,
  });
  assert.equal(firstHistory.runs.length, 20);
  assert.equal(olderHistory.runs.length, 15);
  assert.equal(olderHistory.nextCursor, null);
  assert.equal(
    new Set([...firstHistory.runs, ...olderHistory.runs].map((r) => r.id)).size,
    35,
  );
  assert.equal(
    (
      await call("list_evaluation_runs", {
        evaluationId: historyEval.id,
        limit: 51,
      })
    ).isError,
    true,
  );
  const selectedPayload = await (
    await fetch(`${url}/api/evaluations/${historyEval.id}?includeRun=1`)
  ).json();
  assert.equal(selectedPayload.selectedRun.id, historyIds.at(-1));
  assert.equal("request" in selectedPayload.selectedRun.results[0], false);
  assert.equal("response" in selectedPayload.selectedRun.results[0], false);
  assert.equal(selectedPayload.bestRuns.department.id, historyIds[0]);
  assert.equal(JSON.stringify(selectedPayload).includes("lazy-request"), false);
  let traceFetches = 0;
  const traceCounter = (request) => {
    if (new URL(request.url()).pathname.includes("/traces/")) traceFetches++;
  };
  p.on("request", traceCounter);
  let historyPageAttempts = 0;
  const historyPageMatcher = (uri) =>
    uri.pathname === `/api/evaluations/${historyEval.id}/runs`;
  await p.route(historyPageMatcher, async (route) => {
    historyPageAttempts++;
    if (historyPageAttempts === 1) {
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ error: "Temporary history failure" }),
      });
      return;
    }
    await route.continue();
  });
  let noulQualityAttempts = 0;
  const noulQualityMatcher = (uri) =>
    uri.pathname === `/api/evaluations/${historyEval.id}/noul-quality`;
  await p.route(noulQualityMatcher, async (route) => {
    noulQualityAttempts++;
    if (noulQualityAttempts === 1) {
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ error: "Temporary Noul quality failure" }),
      });
      return;
    }
    await route.continue();
  });
  await call("open_evaluation", {
    evaluationId: historyEval.id,
    tab: "results",
  });
  assert.equal(
    await p.getByRole("link", { name: "Runs", exact: true }).count(),
    0,
    "run history is part of Results rather than a separate tab",
  );
  assert.equal(await p.locator(".run-history-surface").count(), 1);
  assert.equal(await p.locator(".results-panel").count(), 1);
  assert.equal(
    await p
      .getByRole("button", { name: "Run results", exact: true })
      .getAttribute("aria-pressed"),
    "true",
  );
  assert.equal(
    await p
      .locator(".all-run-results ~ #focused-result ~ .comparison-history")
      .count(),
    1,
    "all answers precede focused diagnostics and comparison history",
  );
  assert.equal(
    await p.locator(".comparison-history").getAttribute("open"),
    null,
  );
  await p.locator(".comparison-history > summary").click();
  await selectResult("department");
  assert.equal(traceFetches, 0);
  await p.waitForSelector("#retry-history");
  await p.waitForTimeout(100);
  assert.equal(
    historyPageAttempts,
    1,
    "history failures pause automatic loading instead of retrying in a loop",
  );
  assert.match(
    await p.locator("#history-load-status").innerText(),
    /Could not load complete history/,
  );
  assert.equal(
    await p
      .locator('#question-overview-chart title:text-matches("^Best observed")')
      .count(),
    0,
    "incomplete history never claims a best observed run",
  );
  assert.match(
    await p.locator("#run-inspector").innerText(),
    /Complete history is unavailable[\s\S]*Primitive metrics/,
    "history errors preserve selected-run native metrics",
  );
  await p.locator("#retry-history").click();
  await p.waitForFunction(
    () =>
      document.querySelectorAll(".history-data [data-history-run]").length ===
      35,
  );
  await p.unroute(historyPageMatcher);
  assert.equal(await p.locator("#question-overview-chart svg").count(), 1);
  assert.ok(
    await p
      .locator('#question-overview-chart title:text-matches("^Best observed")')
      .count(),
    "best observed markers appear after complete history loads",
  );
  assert.ok(
    (await p.locator("#question-overview-chart a[data-history-run]").count()) >
      0,
    "overview points use the same in-page run selection interaction",
  );
  const overviewText = await p
    .locator("#question-overview-chart")
    .textContent();
  assert.match(overviewText, /Support department · choice · accuracy/);
  assert.match(overviewText, /Refund requested · noul · accuracy/);
  assert.equal(
    await p.getByText(/overall score/i).count(),
    1,
    "the mixed overview explicitly refuses a combined score",
  );
  const keyboardPoints = p.locator(
    `#question-overview-chart a[data-history-run="${historyIds[33]}"]`,
  );
  assert.ok(
    (await keyboardPoints.count()) > 1,
    "mixed overview exposes a separate point for each question lane",
  );
  const keyboardPoint = keyboardPoints.nth(1);
  const keyboardPointLabel = await keyboardPoint.getAttribute("aria-label");
  await keyboardPoint.focus();
  await keyboardPoint.press("Enter");
  await p.waitForURL(`**/results?run=${historyIds[33]}`);
  assert.equal(
    await p.evaluate(() => document.activeElement?.getAttribute("aria-label")),
    keyboardPointLabel,
    "keyboard selection restores focus to the same chart point",
  );
  await p.locator("#history-run-picker").selectOption(historyIds.at(-1));
  await p.waitForURL(`**/results?run=${historyIds.at(-1)}`);
  assert.equal(
    await p.evaluate(() => document.activeElement?.id),
    "history-run-picker",
    "run-picker selection restores focus after rerender",
  );
  const selectedAcrossTabs = historyIds.at(-1);
  await p.getByRole("link", { name: "Cases", exact: true }).click();
  await p.waitForURL("**/cases");
  await p.getByRole("link", { name: "Results", exact: true }).click();
  await p.waitForURL(`**/results?run=${selectedAcrossTabs}`);
  assert.equal(
    await p.locator("#history-run-picker").inputValue(),
    selectedAcrossTabs,
    "tab round trips preserve the selected historical Run",
  );
  assert.equal(await p.locator("#quality-history-chart svg").count(), 1);
  assert.equal(await p.locator("#status-history-chart svg").count(), 1);
  assert.equal(await p.locator("#history-run-picker").count(), 1);
  assert.equal(await p.locator("#history-question").inputValue(), "department");
  assert.ok(
    (await p.locator("#quality-history-chart a").count()) > 0,
    "chart points are keyboard-selectable links",
  );
  assert.ok(
    (await p.locator("#status-history-chart a[data-history-run]").count()) > 0,
    "status points select their saved run",
  );
  assert.ok(
    (await p.locator("#resource-history-chart a[data-history-run]").count()) >
      0,
    "resource points select their saved run",
  );
  assert.match(
    await p
      .locator("#quality-history-chart a")
      .first()
      .getAttribute("aria-label"),
    /.+: .+ · run \d+ · .+ · (complete|partial|failed|running)/,
    "chart links name their run and question context",
  );
  const chartTitles = await p
    .locator("#status-history-chart title")
    .allTextContents();
  assert.ok(
    chartTitles.filter((text) => text.includes("Case set changed")).length >= 2,
    "dataset transitions render as boundaries",
  );
  assert.ok(chartTitles.some((text) => text.includes("Model changed")));
  assert.ok(chartTitles.some((text) => text.includes("instructions changed")));
  await p.locator("#history-question").selectOption("refund");
  await p.waitForSelector("#retry-noul-quality");
  await p.waitForTimeout(100);
  assert.equal(
    noulQualityAttempts,
    1,
    "Noul quality failures wait for an explicit retry",
  );
  // Reopening comparison history must not register another retry handler.
  await p.locator(".comparison-history > summary").click();
  await p.locator("#retry-noul-quality").waitFor({ state: "hidden" });
  await p.locator(".comparison-history > summary").click();
  await p.locator("#retry-noul-quality").click();
  await p.waitForSelector(".noul-quality-grid");
  assert.equal(noulQualityAttempts, 2);
  await p.unroute(noulQualityMatcher);
  assert.equal(
    await p.locator(".noul-quality-grid .quality-run").count(),
    34,
    "Noul grid includes only runs from the selected run's comparable case set",
  );
  assert.equal(await p.locator("#quality-history-chart").count(), 0);
  assert.equal(await p.locator(".noul-quality-grid tbody tr").count(), 1);
  assert.match(
    await p.locator(".noul-quality-grid tbody tr").first().innerText(),
    /80%/,
  );
  assert.match(
    await p.locator(".noul-quality-grid .quality-run").last().innerText(),
    /1\/1 correct[\s\S]*Mean Brier 0\.040/,
  );
  assert.match(
    await p
      .locator(".noul-quality-grid .quality-cell button")
      .last()
      .getAttribute("aria-label"),
    /80% probability on the expected yes answer · Brier error 0\.040 · Comfortable match/,
  );
  assert.ok(await p.locator(".noul-quality-grid .quality-cell.near").count());
  assert.ok(await p.locator(".noul-quality-grid .quality-cell.miss").count());
  assert.match(
    await p.locator("#case-diagnosis").innerText(),
    /Select a percentage in the grid/,
  );
  await p
    .locator(".noul-grid-scroll")
    .evaluate((element) => (element.scrollLeft = 120));
  const beforeDiagnosisScroll = await p
    .locator(".noul-grid-scroll")
    .evaluate((element) => element.scrollLeft);
  await p.evaluate(() => {
    Object.defineProperty(Element.prototype, "animate", {
      configurable: true,
      value: undefined,
    });
  });
  await p
    .locator(".noul-quality-grid .quality-cell.miss button")
    .first()
    .click();
  await p.waitForURL(`**/results?run=${historyIds[2]}&question=refund`);
  await p.waitForSelector("#case-diagnosis .diagnosis-state.miss");
  const diagnosisMotion = await p.evaluate(async () => {
    const diagnosis = document.querySelector("#case-diagnosis");
    const following = document.querySelector(".history-after-diagnosis");
    const sample = () => ({
      diagnosisOpacity: getComputedStyle(diagnosis).opacity,
      diagnosisTransform: getComputedStyle(diagnosis).transform,
      followingTransform: getComputedStyle(following).transform,
    });
    const first = sample();
    await new Promise((resolve) => setTimeout(resolve, 70));
    return { first, second: sample() };
  });
  assert.notEqual(
    diagnosisMotion.first.diagnosisOpacity,
    diagnosisMotion.second.diagnosisOpacity,
    "pointer selection visibly fades the diagnosis without native WAAPI",
  );
  assert.notEqual(
    diagnosisMotion.first.followingTransform,
    diagnosisMotion.second.followingTransform,
    "pointer selection visibly settles displaced content without native WAAPI",
  );
  assert.equal(
    await p
      .locator(".quality-cell.inspecting button")
      .getAttribute("aria-pressed"),
    "true",
  );
  assert.match(
    await p.locator("#case-diagnosis").innerText(),
    /Expected Yes[\s\S]*20% to Yes and 80% to No[\s\S]*produced No[\s\S]*0\.640/,
  );
  assert.equal(
    await p
      .locator(".diagnosis-measures > div")
      .nth(1)
      .locator("strong")
      .innerText(),
    "Yes 20%",
  );
  assert.equal(
    await p
      .locator(".diagnosis-measures > div")
      .nth(2)
      .locator("small")
      .innerText(),
    "0 means perfect · 1 means confidently wrong",
  );
  assert.deepEqual(await p.locator("#case-diagnosis h4").allTextContents(), [
    "Case input",
    "Evaluation setup",
  ]);
  assert.deepEqual(
    await p.locator(".diagnosis-context-facts dt").allTextContents(),
    ["Model", "Yes threshold"],
  );
  assert.deepEqual(
    await p.locator(".diagnosis-prompt-context dt").allTextContents(),
    ["Instructions", "Yes criteria", "No criteria"],
  );
  assert.equal(await p.locator(".diagnosis-context details").count(), 0);
  assert.ok(
    (await p
      .locator(".noul-grid-scroll")
      .evaluate((element) => element.scrollLeft)) >= beforeDiagnosisScroll,
    "selecting a case preserves the matrix scroll position",
  );
  assert.match(
    await p
      .locator('#case-diagnosis a:has-text("View request trace")')
      .getAttribute("href"),
    new RegExp(`results\\?run=${historyIds[2]}&trace=.*&question=refund`),
  );
  assert.equal(await p.locator("[data-quality-nav-run]").count(), 2);
  assert.deepEqual(
    await p.locator("[data-quality-nav-run]").allTextContents(),
    ["Previous flagged result", "Next flagged result"],
  );
  assert.equal(await p.locator("#status-history-chart svg").count(), 1);
  assert.equal(await p.locator("#resource-history-chart svg").count(), 1);
  assert.equal(traceFetches, 0, "Noul history stays trace-free");
  await p.locator("#resource-metric").selectOption("latencyMs");
  assert.match(
    await p.locator("#resource-history-chart").innerText(),
    /Summed request latency/,
  );
  const historyVisualDir = mkdtempSync(join(tmpdir(), "jevals-history-"));
  await p.screenshot({
    path: join(historyVisualDir, "history-desktop.png"),
    fullPage: true,
  });
  await p.setViewportSize({ width: 390, height: 844 });
  await p.locator("#history-run-picker").selectOption(historyIds[0]);
  await p.waitForURL(`**/results?run=${historyIds[0]}&question=refund`);
  assert.match(
    await p.locator("#run-inspector").innerText(),
    /First run on this exact case set[\s\S]*Primitive metrics[\s\S]*Accuracy[\s\S]*Brier error/,
    "a run without a baseline still exposes its native question metrics",
  );
  await p
    .locator('.quality-cell.strong [data-quality-run="history-00"]')
    .click();
  await p.waitForSelector("#case-diagnosis .diagnosis-state.strong");
  await p.screenshot({
    path: join(historyVisualDir, "history-mobile.png"),
    fullPage: true,
  });
  assert.equal(
    await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    true,
  );
  await p.setViewportSize({ width: 1440, height: 950 });
  await p.getByRole("link", { name: "View request trace" }).click();
  await p.waitForURL(new RegExp(`/results\\?run=${historyIds[0]}&trace=`));
  await p.waitForSelector("#trace pre");
  assert.match(await p.locator("#trace pre").innerText(), /lazy-request-0/);
  assert.equal(
    traceFetches,
    1,
    "the diagnosis trace action loads one raw trace",
  );
  await p.reload();
  await p.waitForSelector("#trace pre");
  await p.waitForFunction(
    () =>
      document.querySelectorAll(".history-data [data-history-run]").length ===
      35,
  );
  assert.match(
    await p.locator("#trace pre").innerText(),
    /lazy-request-0/,
    "a deep-linked trace remains open while complete history loads",
  );
  assert.equal(await p.locator("#result-question").inputValue(), "refund");
  assert.match(
    await p.locator("#trace pre").innerText(),
    /"questionId": "refund"/,
  );
  await selectResult("department");
  assert.equal(await p.locator(".probability-bars").count(), 1);
  assert.match(
    await p.locator(".primitive-results-table tbody").innerText(),
    /Returns/,
  );
  await p.waitForFunction(
    () =>
      document.querySelectorAll(".history-data [data-history-run]").length ===
      35,
  );
  assert.equal(await p.locator("#load-older-runs").count(), 0);
  assert.equal(
    traceFetches,
    2,
    "the page reload fetches the deep-linked trace once; history loading does not re-fetch it",
  );
  const historyExport = await call("export_run", { runId: historyIds[0] });
  assert.deepEqual(
    historyExport.run,
    preservedBest,
    "raw snapshot and export are preserved",
  );
  await p.getByRole("link", { name: "Results", exact: true }).click();
  await p.waitForFunction(
    () => document.querySelector(".workspace")?.dataset.page === "results",
  );
  let enteredTrace, releaseTrace;
  const traceEntered = new Promise((resolve) => (enteredTrace = resolve));
  const traceGate = new Promise((resolve) => (releaseTrace = resolve));
  const delayedTracePath = `/api/runs/${historyIds[0]}/traces/${encodeURIComponent(historyEval.suite.cases[0].id)}`;
  const traceMatcher = (uri) => uri.pathname === delayedTracePath;
  await p.route(traceMatcher, async (route) => {
    enteredTrace();
    await traceGate;
    await route.continue();
  });
  await p.locator("[data-trace]").click();
  await traceEntered;
  if (await p.locator(".comparison-history:not([open])").count())
    await p.locator(".comparison-history > summary").click();
  await p.locator(".history-data summary").click();
  await p
    .locator(`.history-data [data-history-run="${historyIds.at(-1)}"]`)
    .click();
  await p.waitForURL(`**/results?run=${historyIds.at(-1)}`);
  releaseTrace();
  await p.waitForTimeout(100);
  assert.equal(
    await p.locator("#trace pre").count(),
    0,
    "late traces cannot appear in another selected run",
  );
  await p.unroute(traceMatcher);
  p.off("request", traceCounter);
  await p.reload();
  await openDiagnostics();
  assert.ok(p.url().endsWith(`?run=${historyIds.at(-1)}`));
  const wrongRun = await fetch(
    `${url}/api/evaluations/${historyEval.id}?includeRun=1&run=${mixedAccepted.id}`,
  );
  assert.equal(
    wrongRun.status,
    404,
    "cross-Jeval references cannot select another history",
  );
  const runHistoryUrlBeforeRun = p.url();
  await p.getByRole("button", { name: "Run evaluation", exact: true }).click();
  await p.waitForFunction(
    (previousUrl) =>
      location.href !== previousUrl &&
      !document.querySelector("#run")?.disabled,
    runHistoryUrlBeforeRun,
  );
  assert.match(p.url(), new RegExp(`/results\\?run=[^&]+$`));
  assert.equal(
    await p.locator(".workspace").getAttribute("data-page"),
    "results",
    "running from Results keeps the user on Results and selects the new run",
  );
  console.log("Bounded history visual evidence:", historyVisualDir);
  const scored = await call("create_evaluation", {
    name: "Simulated all-primitives bug triage",
    model: "jev-1.13.0",
    questions: [
      {
        id: "refund",
        name: "Refund?",
        type: "noul",
        instructions: "Is a refund requested?",
        yes: "Requested",
        no: "Not requested",
        threshold: 0.5,
      },
      {
        id: "department",
        name: "Department",
        type: "choice",
        instructions: "Pick a team",
        criteria: { returns: "Returns", shipping: "Shipping" },
      },
      {
        id: "severity",
        name: "Severity",
        type: "score",
        instructions: "How severe is this bug?",
        criteria: [
          "Cosmetic, functionality unaffected",
          "Degraded, workaround exists",
          "Blocking, no workaround",
        ],
      },
    ],
    cases: [
      {
        id: "bug",
        name: "Bug",
        state: { message: "refund please, export fails but CSV works" },
        expectations: {
          refund: { value: true, rationale: "Refund requested" },
          department: { value: "returns", rationale: "Refund" },
          severity: {
            value: 1,
            tolerance: 0.4,
            rationale: "Workaround exists",
          },
        },
      },
    ],
  });
  await call("open_evaluation", { evaluationId: scored.id, tab: "definition" });
  await openQuestion("severity");
  assert.equal(await optionDescriptions.count(), 3);
  await optionDescriptions.nth(1).fill("Degraded with a workaround");
  await applyEdit();
  assert.match(
    await p.locator("#edit-case-bug small").textContent(),
    /3 expected answers/,
    "wording alone preserves the reviewed score",
  );
  await openQuestion("severity");
  await editor
    .getByRole("group", { name: "Level 2" })
    .getByRole("button", { name: "Move up" })
    .click();
  assert.equal(
    await optionDescriptions.nth(1).inputValue(),
    "Blocking, no workaround",
  );
  await optionDescriptions.nth(1).fill("Blocked without a workaround");
  await editor.locator('[name="type"]').selectOption("choice");
  await editor.locator('[name="type"]').selectOption("score");
  await applyEdit();
  await p.getByRole("button", { name: "Save changes", exact: true }).click();
  await p.waitForFunction(() =>
    document.querySelector("#notice")?.textContent.includes("Changes saved."),
  );
  const reordered = await call("get_evaluation", { evaluationId: scored.id });
  assert.equal(
    "severity" in reordered.suite.cases[0].expectations,
    false,
    "reordering clears numeric answer keys even with a rewrite and type switch",
  );
  assert.deepEqual(Object.keys(reordered.suite.cases[0].expectations).sort(), [
    "department",
    "refund",
  ]);
  await call("update_evaluation_definition", {
    evaluationId: scored.id,
    revision: reordered.revision,
    changes: { questions: scored.suite.questions },
  });
  const restoredScore = await call("get_evaluation", {
    evaluationId: scored.id,
  });
  await call("upsert_evaluation_case", {
    evaluationId: scored.id,
    revision: restoredScore.revision,
    case: scored.suite.cases[0],
  });
  const labeledScore = await call("get_evaluation", {
    evaluationId: scored.id,
  });
  const agentQuestion = structuredClone(
    labeledScore.suite.questions.find((q) => q.id === "severity"),
  );
  [agentQuestion.criteria[1], agentQuestion.criteria[2]] = [
    agentQuestion.criteria[2],
    agentQuestion.criteria[1],
  ];
  await call("upsert_evaluation_question", {
    evaluationId: scored.id,
    revision: labeledScore.revision,
    question: agentQuestion,
  });
  const agentReordered = await call("get_evaluation", {
    evaluationId: scored.id,
  });
  assert.equal(
    "severity" in agentReordered.suite.cases[0].expectations,
    false,
    "WebMCP reordering clears numeric keys like browser authoring",
  );
  await call("update_evaluation_definition", {
    evaluationId: scored.id,
    revision: agentReordered.revision,
    changes: { questions: scored.suite.questions },
  });
  const agentRestored = await call("get_evaluation", {
    evaluationId: scored.id,
  });
  await call("upsert_evaluation_case", {
    evaluationId: scored.id,
    revision: agentRestored.revision,
    case: scored.suite.cases[0],
  });
  const scoreAccepted = await call("run_evaluation", {
    evaluationId: scored.id,
  });
  let scoreReport;
  for (let attempt = 0; attempt < 40; attempt++) {
    scoreReport = await call("get_run", { runId: scoreAccepted.id });
    if (scoreReport.run.status !== "running") break;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.equal(scoreReport.outcome, "complete");
  assert.ok(
    Math.abs(scoreReport.questionMetrics.severity.meanAbsoluteError - 0.3) <
      1e-9,
  );
  assert.equal(scoreReport.questionMetrics.severity.accuracy, 1);
  assert.equal(Object.keys(requests.at(-1).questions).length, 3);
  await call("open_evaluation", { evaluationId: scored.id, tab: "results" });
  await selectResult("severity");
  assert.equal(await p.locator(".primitive-results-table").isVisible(), true);
  await p.locator(".run-quality-summary > summary").click();
  assert.match(
    await p.locator(".results-panel").innerText(),
    /Mean absolute error/,
  );
  assert.match(
    await p.locator(".results-panel").innerText(),
    /Within tolerance/,
  );
  await p.locator(".run-quality-summary > summary").click();
  assert.match(
    await p.locator(".primitive-inspector").innerText(),
    /Jev returned 1\.30[\s\S]*Level probabilities[\s\S]*Confidence 54%/,
  );
  assert.equal((await p.locator(".returned-marker").count()) > 0, true);
  const scoreVisualDir = mkdtempSync(join(tmpdir(), "jevals-score-"));
  await p.screenshot({
    path: join(scoreVisualDir, "score-desktop.png"),
    fullPage: true,
  });
  await p.setViewportSize({ width: 390, height: 844 });
  await p.screenshot({
    path: join(scoreVisualDir, "score-mobile.png"),
    fullPage: true,
  });
  assert.equal(
    await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    true,
  );
  console.log("Score visual evidence:", scoreVisualDir);
  // Review regressions: fractional expectations and focused controls surviving agent updates.
  await p.setViewportSize({ width: 1440, height: 950 });
  const reviewSchema = [
    {
      key: "food",
      label: "Food",
      type: "text",
      required: true,
      defaultValue: "",
    },
    {
      key: "definition",
      label: "Definition",
      type: "text",
      required: true,
      defaultValue: "",
    },
  ];
  const reviewEval = await call("create_evaluation", {
    name: "Review regression cases",
    model: "jev-1.13.0",
    stateSchema: reviewSchema,
    questions: [
      {
        id: "rating",
        name: "Rating",
        type: "score",
        instructions: "Rate it",
        criteria: ["Low", "Medium", "High"],
      },
    ],
    cases: [
      {
        id: "review-case",
        name: "Review case",
        state: { food: "hot dog", definition: "bread and filling" },
        expectations: { rating: { value: 1.5, rationale: "Between levels" } },
      },
    ],
  });
  await call("open_evaluation", { evaluationId: reviewEval.id, tab: "cases" });
  await openCase("review-case");
  const rating = editor.getByRole("spinbutton", { name: /Expected answer/ });
  assert.equal(await rating.inputValue(), "1.5");
  const tolerance = editor.getByRole("spinbutton", { name: /Tolerance/ });
  await tolerance.fill("0.2");
  await rating.fill("");
  assert.equal(await tolerance.isDisabled(), true);
  assert.equal(await tolerance.inputValue(), "");
  await rating.fill("1.25");
  assert.equal(await tolerance.isEnabled(), true);
  await editor.getByLabel(/Why this answer/).fill("Between levels");
  await applyEdit();
  await p.getByRole("button", { name: "Save changes", exact: true }).click();
  await p.waitForFunction(() =>
    document.querySelector("#notice")?.textContent.includes("Changes saved."),
  );
  let reviewCurrent = await call("get_evaluation", {
    evaluationId: reviewEval.id,
  });
  assert.equal(reviewCurrent.suite.cases[0].expectations.rating.value, 1.25);
  await openCase("review-case");
  const food = editor.getByLabel(/^Food/);
  await food.focus();
  await call("update_evaluation_definition", {
    evaluationId: reviewEval.id,
    revision: reviewCurrent.revision,
    changes: { stateSchema: [...reviewSchema].reverse() },
  });
  await editor.getByRole("button", { name: "Remove case" }).click();
  assert.match(
    await editor.getByRole("alert").innerText(),
    /evaluation changed/i,
  );
  await food.fill("Do not overwrite the reordered schema");
  await expectStaleEdit();
  await openCase("review-case");
  assert.equal(await food.inputValue(), "hot dog");
  await food.fill("bagel");
  await applyEdit();
  await p.getByRole("button", { name: "Save changes", exact: true }).click();
  await p.waitForFunction(() =>
    document.querySelector("#notice")?.textContent.includes("Changes saved."),
  );
  reviewCurrent = await call("get_evaluation", { evaluationId: reviewEval.id });
  assert.deepEqual(JSON.parse(reviewCurrent.suite.cases[0].state), {
    food: "bagel",
    definition: "bread and filling",
  });
  await call("open_evaluation", {
    evaluationId: reviewEval.id,
    tab: "definition",
  });
  await p.locator("#schema-editor summary").click();
  await p.locator('[data-schema-key="food"] [data-field="label"]').focus();
  await call("update_evaluation_definition", {
    evaluationId: reviewEval.id,
    revision: reviewCurrent.revision,
    changes: { stateSchema: reviewSchema },
  });
  await p.locator('[data-schema-key="food"] [data-field="label"]').fill("Meal");
  await p.getByRole("button", { name: "Save changes", exact: true }).click();
  await p.waitForFunction(() =>
    document.querySelector("#notice")?.textContent.includes("Changes saved."),
  );
  reviewCurrent = await call("get_evaluation", { evaluationId: reviewEval.id });
  assert.equal(
    reviewCurrent.suite.stateSchema.find((field) => field.key === "food").label,
    "Meal",
  );
  assert.equal(
    reviewCurrent.suite.stateSchema.find((field) => field.key === "definition")
      .label,
    "Definition",
  );
  let releaseReviewRun;
  responseGate = new Promise((resolve) => {
    releaseReviewRun = resolve;
  });
  const reviewRun = await call("run_evaluation", {
    evaluationId: reviewEval.id,
  });
  const runningReviewDocument = await (
    await fetch(
      `${url}/api/evaluations/${reviewEval.id}?includeRun=1&run=${reviewRun.id}`,
    )
  ).json();
  assert.equal(runningReviewDocument.selectedRun.status, "running");
  releaseReviewRun();
  responseGate = null;
  for (let i = 0; i < 40; i++) {
    const report = await call("get_run", { runId: reviewRun.id });
    if (report.run.status !== "running") break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  let reviewDetailReads = 0;
  const reviewDetailMatcher = (uri) =>
    uri.pathname === `/api/evaluations/${reviewEval.id}` &&
    uri.searchParams.get("includeRun") === "1";
  await p.route(reviewDetailMatcher, async (route) => {
    reviewDetailReads++;
    if (reviewDetailReads === 1)
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(runningReviewDocument),
      });
    else await route.continue();
  });
  let reviewRunViewReads = 0;
  const reviewRunViewMatcher = (uri) =>
    uri.pathname === `/api/runs/${reviewRun.id}/view`;
  await p.route(reviewRunViewMatcher, async (route) => {
    reviewRunViewReads++;
    await route.continue();
  });
  await call("open_evaluation", {
    evaluationId: reviewEval.id,
    tab: "results",
  });
  for (let i = 0; i < 50 && reviewRunViewReads < 1; i++)
    await new Promise((resolve) => setTimeout(resolve, 100));
  assert.ok(
    reviewRunViewReads >= 1,
    "running detail continues polling after global summary is complete",
  );
  await p.unroute(reviewDetailMatcher);
  await p.unroute(reviewRunViewMatcher);
  await call("open_evaluation", {
    evaluationId: reviewEval.id,
    tab: "definition",
  });
  await openQuestion("rating");
  await optionDescriptions.first().focus();
  const reversedReviewQuestion = {
    ...reviewCurrent.suite.questions[0],
    criteria: ["High", "Medium", "Low"],
  };
  await call("update_evaluation_definition", {
    evaluationId: reviewEval.id,
    revision: reviewCurrent.revision,
    changes: { questions: [reversedReviewQuestion] },
  });
  await optionDescriptions.first().fill("Do not overwrite High");
  await editor.getByRole("button", { name: "Remove question" }).click();
  assert.match(
    await editor.getByRole("alert").innerText(),
    /evaluation changed/i,
  );
  await expectStaleEdit();
  assert.equal(await p.locator("#edit-question-rating").count(), 1);
  assert.equal(await p.locator("#save-state").innerText(), "");
  reviewCurrent = await call("get_evaluation", { evaluationId: reviewEval.id });
  assert.deepEqual(reviewCurrent.suite.questions[0].criteria, [
    "High",
    "Medium",
    "Low",
  ]);
  await call("open_evaluation", {
    evaluationId: reviewEval.id,
    tab: "definition",
  });
  const choiceReview = {
    id: "rating",
    name: "Route",
    type: "choice",
    instructions: "Route it",
    criteria: { returns: "Returns", shipping: "Shipping", other: "Other" },
  };
  await call("update_evaluation_definition", {
    evaluationId: reviewEval.id,
    revision: reviewCurrent.revision,
    changes: { questions: [choiceReview] },
  });
  await call("open_evaluation", {
    evaluationId: reviewEval.id,
    tab: "definition",
  });
  await openQuestion("rating");
  const otherDescription = optionDescriptions.last();
  assert.equal(await otherDescription.inputValue(), "Other");
  await otherDescription.focus();
  reviewCurrent = await call("get_evaluation", { evaluationId: reviewEval.id });
  await call("update_evaluation_definition", {
    evaluationId: reviewEval.id,
    revision: reviewCurrent.revision,
    changes: {
      questions: [
        {
          ...choiceReview,
          criteria: { returns: "Returns", shipping: "Shipping" },
        },
      ],
    },
  });
  await otherDescription.fill("Do not recreate removed option");
  await expectStaleEdit();
  reviewCurrent = await call("get_evaluation", { evaluationId: reviewEval.id });
  assert.equal("other" in reviewCurrent.suite.questions[0].criteria, false);
  const noulReview = {
    id: "rating",
    name: "Membership",
    type: "noul",
    instructions: "Is it?",
    yes: "Yes",
    no: "No",
    threshold: 0.5,
  };
  await call("update_evaluation_definition", {
    evaluationId: reviewEval.id,
    revision: reviewCurrent.revision,
    changes: { questions: [noulReview] },
  });
  await call("open_evaluation", { evaluationId: reviewEval.id, tab: "cases" });
  await openCase("review-case");
  const membership = editor.getByRole("combobox");
  await membership.focus();
  reviewCurrent = await call("get_evaluation", { evaluationId: reviewEval.id });
  await call("update_evaluation_definition", {
    evaluationId: reviewEval.id,
    revision: reviewCurrent.revision,
    changes: { questions: [choiceReview] },
  });
  await membership.selectOption({ label: "Yes" });
  await expectStaleEdit();
  reviewCurrent = await call("get_evaluation", { evaluationId: reviewEval.id });
  assert.equal("rating" in reviewCurrent.suite.cases[0].expectations, false);
  console.log(
    "Review browser regressions passed: fractional expectations, stable schema keys and stale question guards.",
  );
  await call("open_authoring_dialog", { kind: "case" });
  await p.locator('#authoring-dialog [name="name"]').fill("Discard this draft");
  await p.keyboard.press("Escape");
  await p.waitForSelector("#authoring-dialog", { state: "detached" });
  assert.equal(
    await p.locator("#add").evaluate((el) => el === document.activeElement),
    true,
  );
  await call("open_authoring_dialog", { kind: "question" });
  await p.locator('#authoring-dialog [name="yes"]').fill("Keep this criterion");
  await p.locator('#authoring-dialog [name="type"]').selectOption("choice");
  await p.locator('#authoring-dialog [name="type"]').selectOption("noul");
  assert.equal(
    await p.locator('#authoring-dialog [name="yes"]').inputValue(),
    "Keep this criterion",
  );
  await p.locator('#authoring-dialog [name="name"]').fill("Stale draft");
  await p
    .locator('#authoring-dialog [name="instructions"]')
    .fill("Is this stale?");
  const beforeModalUpdate = await call("get_evaluation", {
    evaluationId: reviewEval.id,
  });
  const modalUpdate = await call("update_evaluation_definition", {
    evaluationId: reviewEval.id,
    revision: beforeModalUpdate.revision,
    changes: { description: "Updated while authoring" },
  });
  assert.equal(modalUpdate.isError, undefined);
  await p.locator('#authoring-dialog button[type="submit"]').click();
  assert.match(
    await p.locator("#authoring-error").innerText(),
    /evaluation changed/i,
  );
  await call("close_authoring_dialog", {});
  await p.waitForSelector("#authoring-dialog", { state: "detached" });
  const defaultsEval = await call("create_evaluation", {
    name: "Case defaults",
    model: "jev-latest",
    questions: [noulReview],
    cases: [],
    stateSchema: [
      {
        key: "definition",
        label: "Sandwich definition",
        type: "long-text",
        required: true,
        defaultValue: "Bread with filling",
      },
      {
        key: "food",
        label: "Food",
        type: "text",
        required: true,
        defaultValue: "",
      },
    ],
  });
  await call("open_evaluation", {
    evaluationId: defaultsEval.id,
    tab: "cases",
  });
  await call("open_authoring_dialog", { kind: "case" });
  assert.equal(
    await p.locator('.prefilled-state [name="state_0"]').inputValue(),
    "Bread with filling",
  );
  assert.equal(
    await p
      .locator('#authoring-dialog > form > label [name="state_1"]')
      .count(),
    1,
  );
  await p.locator('#authoring-dialog [name="name"]').fill("Hot dog");
  await p
    .locator('#authoring-dialog [name="state_1"]')
    .fill("Sausage in a roll");
  await p.locator('#authoring-dialog [name="expected_0"]').selectOption("0");
  await p.screenshot({
    path: "/tmp/jevals-case-defaults-desktop.png",
    fullPage: true,
  });
  await p.setViewportSize({ width: 390, height: 844 });
  await p.screenshot({
    path: "/tmp/jevals-case-defaults-mobile.png",
    fullPage: true,
  });
  assert.equal(
    await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    true,
  );
  await p.locator('#authoring-dialog button[type="submit"]').click();
  await p.waitForSelector("#authoring-dialog", { state: "detached" });
  const firstCase = p.locator('[data-index="0"]');
  await firstCase.click();
  assert.equal(
    await editor.getByLabel(/Sandwich definition/).inputValue(),
    "Bread with filling",
  );
  // An invalid modal edit stays isolated. Unrelated incomplete Jeval fields can remain in the Draft.
  await p.setViewportSize({ width: 1440, height: 950 });
  await editorName.fill("");
  await editor.getByRole("button", { name: "Apply changes" }).click();
  assert.equal(
    await editorName.evaluate((input) => input.validity.valueMissing),
    true,
  );
  await cancelEdit();
  await p.getByRole("link", { name: "Questions", exact: true }).click();
  await p.locator('[data-suite="name"]').fill("");
  await p.locator('[data-suite="model"]').fill("");
  await p.locator("#add-question").click();
  await p
    .locator('#authoring-dialog [name="name"]')
    .fill("Another valid question");
  await p
    .locator('#authoring-dialog [name="instructions"]')
    .fill("Does the message ask for a reply?");
  await p.locator('#authoring-dialog button[type="submit"]').click();
  await p.waitForSelector("#authoring-dialog", { state: "detached" });
  assert.equal(await p.locator('[data-suite="name"]').inputValue(), "");
  assert.equal(await p.locator('[data-suite="model"]').inputValue(), "");
  assert.equal(await firstCase.locator("span").textContent(), "Hot dog");
  assert.equal(await p.locator("[data-question-id]").count(), 2);
  await p.getByRole("link", { name: "Cases", exact: true }).click();
  await p.locator("#add").click();
  await p.locator('#authoring-dialog [name="name"]').fill("Another valid case");
  await p
    .locator('#authoring-dialog [name="state_1"]')
    .fill("Cheese between bread slices");
  await p.locator('#authoring-dialog button[type="submit"]').click();
  await p.waitForSelector("#authoring-dialog", { state: "detached" });
  assert.equal(await p.locator("[data-index]").count(), 2);
  assert.equal(await firstCase.locator("span").textContent(), "Hot dog");
  assert.equal(await p.locator('[data-suite="name"]').inputValue(), "");
  assert.equal(await p.locator('[data-suite="model"]').inputValue(), "");
  // Shared modal dismissal: trap focus, preserve inside gestures, restore the trigger.
  await p.setViewportSize({ width: 1440, height: 950 });
  for (const [trigger, dialogId] of [
    ["add", "authoring-dialog"],
    ["add-question", "authoring-dialog"],
    ["sidebar-glossary", "glossary-dialog"],
    ["sidebar-create", "create-dialog"],
  ]) {
    if (trigger === "add-question")
      await call("open_evaluation", {
        evaluationId: defaultsEval.id,
        tab: "definition",
      });
    await p.locator(`#${trigger}`).click();
    const surface = p.locator(`#${dialogId}`);
    assert.equal(
      (await surface.getAttribute("aria-labelledby")) !== null,
      true,
    );
    assert.equal(
      await surface.evaluate((el) => el.contains(document.activeElement)),
      true,
    );
    for (let i = 0; i < 16; i++) {
      await p.keyboard.press("Tab");
      assert.equal(
        await surface.evaluate((el) => el.contains(document.activeElement)),
        true,
      );
    }
    await p.keyboard.press("Shift+Tab");
    assert.equal(
      await surface.evaluate((el) => el.contains(document.activeElement)),
      true,
    );
    const bounds = await surface.boundingBox();
    await p.mouse.click(bounds.x + 8, bounds.y + 8);
    assert.equal(
      await surface.isVisible(),
      true,
      "dialog padding is not backdrop",
    );
    await p.mouse.move(bounds.x + 30, bounds.y + 30);
    await p.mouse.down();
    await p.mouse.move(2, 2);
    await p.mouse.up();
    assert.equal(
      await surface.isVisible(),
      true,
      "inside drag does not dismiss",
    );
    await p.mouse.click(2, 2);
    await p.waitForFunction(
      (id) => !document.getElementById(id)?.open,
      dialogId,
    );
    await p.waitForFunction((id) => document.activeElement.id === id, trigger);
  }
  await call("open_authoring_dialog", { kind: "case" });
  await p.setViewportSize({ width: 390, height: 844 });
  await p.mouse.click(2, 2);
  await p.waitForSelector("#authoring-dialog", { state: "detached" });
  assert.equal(
    await p.locator("#add").evaluate((el) => el === document.activeElement),
    true,
  );
  await checkRunProgress(p, call, () => {
    const gate = Promise.withResolvers();
    holdAfter = requests.length + 1;
    responseGate = gate.promise;
    return () => {
      gate.resolve();
      responseGate = null;
      holdAfter = 0;
    };
  });
  await checkWorkbenchRaces(p, call, url, originalId, requests);
  assert.deepEqual(errors, []);
  console.log(
    "Native WebMCP + browser checks passed: 20 registered tools, create/edit cases, revision conflicts, unsaved-draft protection/navigation, run/trace/export, history deep links/reload, home search, UI creation, delayed-save/agent-read reconciliation, draft saves, desktop/mobile overflow. Simulated provider, isolated DB.",
  );
} finally {
  await browser?.close();
  child.kill();
  await new Promise((r) => child.once("exit", r));
  provider.close();
  rmSync(dir, { recursive: true, force: true });
}
