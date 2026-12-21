import assert from "node:assert/strict";

// Hold a real response after the server has handled the request. The browser
// can keep editing, navigating or reopening dialogs while the reply waits.
export async function holdResponse(page, url, method) {
  const entered = Promise.withResolvers();
  const released = Promise.withResolvers();
  const handler = async (route) => {
    if (route.request().method() !== method) return route.continue();
    const response = await route.fetch();
    entered.resolve(response);
    await released.promise;
    await route.fulfill({ response });
    await page.unroute(url, handler);
  };
  await page.route(url, handler);
  return { entered: entered.promise, release: released.resolve };
}

export async function checkPendingCreation(page, url) {
  const endpoint = url + "/api/evaluations";
  const name = page.locator("#new-name");
  const description = page.locator("#new-description");
  const submit = page.getByRole("button", {
    name: "Create evaluation",
    exact: true,
  });
  const title = await name.inputValue();
  const details = await description.inputValue();
  let submits = 0;
  const count = (request) => {
    if (request.url() === endpoint && request.method() === "POST") submits++;
  };
  page.on("request", count);
  for (const value of ["  ", title]) {
    const pending = await holdResponse(page, endpoint, "POST");
    await name.fill(value);
    await submit.click();
    const response = await pending.entered;
    try {
      assert.equal(response.ok(), value === title);
      assert.equal(await submit.isDisabled(), true);
      assert.equal(await page.locator("#cancel-create").isEnabled(), true);
      for (const field of [name, description]) {
        assert.equal(await field.isEditable(), false);
        await field.focus();
        await page.keyboard.type("late");
      }
      assert.equal(await name.inputValue(), value);
      assert.equal(await description.inputValue(), details);
    } finally {
      pending.release();
    }
    if (!response.ok()) {
      await page.locator("#create-error").filter({ hasText: /\S/ }).waitFor();
      assert.equal(await name.isEditable(), true);
      assert.equal(await description.isEditable(), true);
      assert.equal(await description.inputValue(), details);
    }
  }
  await page.waitForURL("**/definition");
  page.off("request", count);
  assert.equal(submits, 2);
}

async function failNextList(page, url) {
  const handler = async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    await route.fulfill({ status: 503, json: { error: "List unavailable" } });
    await page.unroute(url, handler);
  };
  await page.route(url, handler);
}

export async function checkRunProgress(page, call, pauseSecondCase) {
  const { id: evaluationId } = await call("create_evaluation", {
    name: "Availability",
    questions: [
      {
        id: "yes",
        type: "noul",
        name: "Present?",
        yes: "Present",
        no: "Absent",
        threshold: 0.5,
        instructions: "Is it present?",
      },
      {
        id: "impact",
        type: "score",
        name: "Impact",
        criteria: ["Low", "Medium", "High"],
        instructions: "Rate the impact.",
      },
    ],
    cases: ["a", "b"].map((id) => ({
      id,
      name: "Case " + id,
      state: "Input " + id,
      expectations: {
        yes: { value: false, rationale: "Absent" },
        impact: { value: 1, rationale: "Medium" },
      },
    })),
  });
  const start = async () => (await call("run_evaluation", { evaluationId })).id;
  const baseline = await start();
  await call("open_evaluation", { evaluationId, tab: "results" });
  await page.locator('#run[aria-busy="false"]').waitFor();
  assert.equal(
    (await call("get_run", { runId: baseline })).run.status,
    "complete",
  );
  const release = pauseSecondCase();
  try {
    const live = await start();
    await call("open_evaluation", { evaluationId, tab: "results" });
    await page.locator(".comparison-history > summary").click();
    await page.waitForFunction(
      () =>
        document.querySelectorAll(".all-answer-table .verdict.good").length ===
          2 &&
        document.querySelectorAll(".noul-quality-grid tbody tr").length === 2 &&
        document.querySelector("#run-inspector .comparison-baseline"),
    );
    assert.equal(
      (await call("get_run", { runId: live })).run.results.length,
      1,
    );
    assert.equal(await page.locator(".quality-cell.pending").count(), 1);
    assert.equal(
      await page
        .locator(".all-answer-table .verdict")
        .filter({ hasText: /Waiting/ })
        .count(),
      2,
    );
    assert.match(
      await page.locator("#run-inspector").innerText(),
      /Pending\s+2/,
    );
    assert.doesNotMatch(
      await page.locator("#run-inspector").innerText(),
      /New error/,
    );
    await page
      .locator('[data-answer-question="yes"][data-answer-case="b"]')
      .click();
    await page
      .locator("#case-diagnosis")
      .filter({ hasText: /Waiting for this case/ })
      .waitFor();
    await page.locator('[data-tab="cases"]').click();
    await page.waitForURL("**/cases");
    assert.ok(await page.locator("#run").isDisabled());
    release();
    await page.locator('#run[aria-busy="false"]').waitFor();
    assert.ok(await page.locator("#run").isEnabled());
    assert.equal(
      await page
        .locator(`[data-sidebar-run="${evaluationId}"]`)
        .getAttribute("aria-busy"),
      "false",
    );
    await page.locator('[data-tab="results"]').click();
    await page
      .locator("#run-inspector")
      .filter({ hasText: /Unchanged\s*4/ })
      .waitFor({ state: "attached" });
    assert.equal(await page.locator(".quality-cell.pending").count(), 0);
    const picker = page.locator("#resource-metric");
    if (!(await picker.isVisible()))
      await page.locator(".comparison-history > summary").click();
    await picker.focus();
    const other = await call("create_evaluation", {
      name: "Unrelated background change",
    });
    assert.ok(other.id);
    await page.locator("#run-inspector .comparison-baseline").waitFor();
    await page
      .locator('[data-quality-case="b"][aria-pressed="true"]')
      .waitFor();
    assert.equal(
      await page.evaluate(() => document.activeElement.id),
      "resource-metric",
    );

    // A tool must not switch the workspace behind a form opened during its read.
    await page.locator('[data-tab="cases"]').click();
    await page.waitForURL("**/cases");
    const casesUrl = page.url();
    const pending = await holdResponse(
      page,
      `**/api/evaluations/${other.id}?includeRun=1`,
      "GET",
    );
    const opening = call("open_evaluation", {
      evaluationId: other.id,
      tab: "results",
    });
    await pending.entered;
    try {
      await page.locator("#edit-case-a").click();
      await page
        .locator('#authoring-dialog [name="name"]')
        .fill("Still editable");
    } finally {
      pending.release();
    }
    const blocked = await opening;
    assert.equal(blocked.isError, true);
    assert.match(blocked.error, /dialog/i);
    assert.equal(page.url(), casesUrl);
    await page.getByRole("button", { name: "Apply changes" }).click();
    await page
      .locator("#edit-case-a")
      .filter({ hasText: "Still editable" })
      .waitFor();
  } finally {
    release();
  }
}

async function checkSavedRevision(page, call, url) {
  const { id: evaluationId, revision } = await call("create_evaluation", {
    name: "Alpha without Cases",
  });
  await call("open_evaluation", { evaluationId, tab: "definition" });
  await page.locator('[data-suite="name"]').fill("Bravo without Cases");
  const sidebar = page.locator(`.sidebar [data-evaluation="${evaluationId}"]`);
  const button = page.locator(`[data-sidebar-run="${evaluationId}"]`);
  for (const start of [page.locator("#run"), button]) {
    if (start === button) await sidebar.hover();
    const reply = page.waitForResponse(url + "/api/runs");
    await start.click();
    const response = await reply;
    assert.equal(response.status(), 400);
    assert.equal(response.request().postDataJSON().revision, revision + 1);
    await page
      .locator("#notice")
      .filter({ hasText: /cases before running/i })
      .waitFor();
    assert.equal(
      await sidebar.locator("span").textContent(),
      "Bravo without Cases",
    );
    assert.equal(
      await button.getAttribute("aria-label"),
      "Run saved Bravo without Cases",
    );
  }
}

async function checkRunNavigation(page, call, url, otherId, requests) {
  const created = await call("create_evaluation", {
    name: "Run admission",
    instructions: "Does the sender ask for a refund?",
    yes: "Refund requested",
    no: "No refund requested",
    cases: ["a", "b"].map((id) => ({
      id,
      name: "Case " + id,
      state: "Please refund my order.",
      expected: true,
      rationale: "Explicit refund request",
    })),
  });
  const evaluationId = created.id;
  assert.ok(evaluationId);
  await call("open_evaluation", { evaluationId, tab: "cases" });
  const staleList = await holdResponse(page, url + "/api/evaluations", "GET");
  const remove = call("remove_evaluation_case", {
    evaluationId,
    revision: created.revision,
    caseId: "a",
  });
  await staleList.entered;
  await page.locator("#edit-case-a").click();
  assert.equal(await page.locator("#authoring-dialog[open]").count(), 0);
  assert.match(
    await page.locator("#notice").innerText(),
    /no longer available/,
  );
  staleList.release();
  assert.equal((await remove).revision, created.revision + 1);
  await page.locator("#edit-case-b").waitFor();

  // Pause before admission. An agent changes the saved revision after Save.
  const endpoint = url + "/api/runs";
  const release = Promise.withResolvers();
  await page.route(
    endpoint,
    async (route) => {
      await release.promise;
      await route.continue();
    },
    { times: 1 },
  );
  const submitted = page.waitForRequest(endpoint);
  const before = requests.length;
  await page.locator("#run").click();
  const payload = (await submitted).postDataJSON();
  const saved = await call("get_evaluation", { evaluationId });
  assert.deepEqual(payload, { evaluationId, revision: saved.revision });
  const updated = await call("update_evaluation_definition", {
    evaluationId,
    revision: saved.revision,
    changes: { name: "Newer revision" },
  });
  assert.equal(updated.revision, saved.revision + 1);
  const reply = page.waitForResponse(endpoint);
  release.resolve();
  assert.equal((await reply).status(), 409);
  await page
    .locator("#notice")
    .filter({ hasText: /changed before the Run/ })
    .waitFor();
  assert.equal(await page.locator("#draft-conflicts").innerText(), "");
  assert.equal(
    (await call("list_evaluation_runs", { evaluationId })).runs.length,
    0,
  );
  assert.equal(requests.length, before);

  // A successful Run still belongs to its Jeval when the author goes elsewhere.
  const delayed = await holdResponse(page, endpoint, "POST");
  const button = page.locator(`[data-sidebar-run="${evaluationId}"]`);
  await page.locator(`.sidebar [data-evaluation="${evaluationId}"]`).hover();
  await button.click();
  const accepted = await delayed.entered;
  assert.equal(accepted.status(), 202);
  await page.locator(`.sidebar [data-evaluation="${otherId}"]`).click();
  await page.waitForURL("**/evaluations/" + otherId + "/results");
  await page.locator('[data-tab="cases"]').click();
  const destination = url + "/evaluations/" + otherId + "/cases";
  await page.waitForURL(destination);
  delayed.release();
  await page
    .locator(`[data-sidebar-run="${evaluationId}"][aria-busy="false"]`)
    .waitFor({ state: "attached" });
  assert.equal(page.url(), destination);
  assert.equal(
    (await call("list_evaluation_runs", { evaluationId })).runs[0].id,
    (await accepted.json()).id,
  );

  const extra = await call("upsert_evaluation_question", {
    evaluationId,
    revision: updated.revision,
    question: {
      id: "extra",
      name: "Urgent",
      type: "noul",
      instructions: "Is this urgent?",
      yes: "Time-sensitive",
      no: "No deadline",
      threshold: 0.5,
    },
  });
  assert.equal(extra.revision, updated.revision + 1);
  await call("open_evaluation", { evaluationId, tab: "definition" });
  const oldQuestions = await holdResponse(
    page,
    url + "/api/evaluations",
    "GET",
  );
  const removing = call("remove_evaluation_question", {
    evaluationId,
    revision: extra.revision,
    questionId: "extra",
  });
  await oldQuestions.entered;
  await page.locator("#edit-question-extra").click();
  assert.equal(await page.locator("#authoring-dialog[open]").count(), 0);
  assert.match(
    await page.locator("#notice").innerText(),
    /no longer available/,
  );
  oldQuestions.release();
  assert.equal((await removing).revision, extra.revision + 1);
}

async function checkRubricConflict(page, call, url) {
  const score = {
    id: "strength",
    name: "Strength",
    type: "score",
    instructions: "Rate the evidence.",
    criteria: ["None", "Partial", "Direct"],
  };
  const { id, revision } = await call("create_evaluation", {
    name: "Concurrent rubric changes",
    questions: [score],
    cases: ["a", "b"].map((id) => ({
      id,
      name: "Case " + id,
      state: "No evidence",
      expectations: {
        strength: { value: 0, tolerance: 0.5, rationale: "None" },
      },
    })),
  });
  assert.ok(id);
  await call("open_evaluation", { evaluationId: id, tab: "cases" });
  const endpoint = url + "/api/evaluations/" + id;
  const held = await holdResponse(page, endpoint, "PUT");
  const update = call("upsert_evaluation_question", {
    evaluationId: id,
    revision,
    question: { ...score, criteria: [...score.criteria].reverse() },
  });
  try {
    const reply = await Promise.race([held.entered, update]);
    assert.ok(reply.ok());
    for (const c of (await reply.json()).suite.cases)
      assert.equal(c.expectations.strength, undefined);
    await page.locator("#edit-case-a").click();
    const dialog = page.locator("#authoring-dialog");
    await dialog.locator('[name="name"]').fill("Renamed");
    await dialog.getByRole("button", { name: "Apply changes" }).click();
    await dialog.waitFor({ state: "detached" });
  } finally {
    held.release();
  }
  await update;
  const panel = page.locator("#draft-conflicts");
  await panel.getByText("Review changes to Primitives and Cases").waitFor();
  assert.ok(await page.locator("#save").isDisabled());
  assert.ok(await page.locator("#run").isDisabled());
  await panel.getByText("Keep my edit").click();
  const written = page.waitForResponse(
    (r) => r.url() === endpoint && r.request().method() === "PUT",
  );
  await page.locator("#save").click();
  const saved = await (await written).json();
  assert.deepEqual(saved.suite.questions[0].criteria, score.criteria);
  assert.equal(saved.suite.cases[0].name, "Renamed");
  for (const c of saved.suite.cases)
    assert.deepEqual(c.expectations.strength, {
      value: 0,
      tolerance: 0.5,
      rationale: "None",
    });
}

async function checkArchiveIntent(page, call, url) {
  const { id } = await call("create_evaluation", {
    name: "Reviewed archive action",
  });
  const writes = [];
  const count = (request) => {
    if (
      request.method() === "POST" &&
      request.url().startsWith(url + "/api/evaluations/" + id + "/")
    )
      writes.push(request.url().split("/").at(-1));
  };
  page.on("request", count);
  try {
    await call("open_evaluation", { evaluationId: id, tab: "definition" });
    const input = page.locator('[data-suite="name"]');
    const button = page.locator("#archive-evaluation");
    for (const [action, revision] of [
      ["archive", 1],
      ["restore", 2],
    ]) {
      await input.focus();
      const old = await button.elementHandle();
      const label = await button.innerText();
      if (action === "restore")
        await failNextList(page, url + "/api/evaluations");
      const saved = await call(action + "_evaluation", {
        evaluationId: id,
        revision,
      });
      assert.equal(saved.revision, revision + 1);
      assert.equal(await old.innerText(), label);
      assert.ok(
        await old.isDisabled(),
        "the displayed action is stale while redraw is deferred",
      );
      await old.evaluate((el) => el.click());
      await input.blur();
      await page.waitForFunction((oldLabel) => {
        const button = document.getElementById("archive-evaluation");
        return button && !button.disabled && button.innerText !== oldLabel;
      }, label);
      assert.equal(
        (await call("get_evaluation", { evaluationId: id })).revision,
        revision + 1,
      );
    }
    assert.deepEqual(writes, ["archive", "restore"]);
    await input.focus();
    const old = await button.elementHandle();
    const renamed = await call("update_evaluation_definition", {
      evaluationId: id,
      revision: 3,
      changes: { name: "Agent rename" },
    });
    assert.equal(renamed.revision, 4);
    assert.ok(
      await old.isDisabled(),
      "the same verb still needs its reviewed revision",
    );
    await input.blur();
    await page.waitForFunction(
      () =>
        document.querySelector('[data-suite="name"]')?.value === "Agent rename",
    );
    await input.fill("Author rename");
    await page.locator("#save").click();
    await page
      .locator("#notice")
      .filter({ hasText: "Changes saved." })
      .waitFor();
    await button.click();
    await page.waitForSelector("#search");
    const current = await call("get_evaluation", { evaluationId: id });
    assert.equal(current.revision, 6);
    assert.ok(current.archivedAt);
    assert.deepEqual(writes, ["archive", "restore", "archive"]);
  } finally {
    page.off("request", count);
  }
}

async function checkArchiveDestination(page, call, url, destination) {
  const list = url + "/api/evaluations";
  for (const archiveFirst of [true, false]) {
    const { id } = await call("create_evaluation", {
      name: "Leaving during Archive " + archiveFirst,
    });
    await call("open_evaluation", { evaluationId: id, tab: "definition" });
    const archive = await holdResponse(
      page,
      list + "/" + id + "/archive",
      "POST",
    );
    const opening = await holdResponse(
      page,
      list + "/" + destination + "?includeRun=1",
      "GET",
    );
    const expected = url + "/evaluations/" + destination + "/results";
    try {
      await page.locator("#archive-evaluation").click();
      assert.ok((await archive.entered).ok());
      await page.locator(`.sidebar [data-evaluation="${destination}"]`).click();
      assert.ok((await opening.entered).ok());
      if (!archiveFirst) {
        opening.release();
        await page.waitForURL(expected);
      }
      const refresh = page.waitForResponse(
        (r) => r.url() === list && r.request().method() === "GET",
      );
      archive.release();
      await (await refresh).finished();
      await page
        .locator(`.sidebar [data-evaluation="${id}"]`)
        .waitFor({ state: "detached" });
      if (archiveFirst) opening.release();
      await page.waitForURL(expected);
      assert.ok(
        (await call("get_evaluation", { evaluationId: id })).archivedAt,
      );
      assert.equal(page.url(), expected);
    } finally {
      opening.release();
      archive.release();
    }
  }
}

async function checkSaveOnHome(page, call, url) {
  const list = url + "/api/evaluations";
  for (const focused of [false, true]) {
    const original = "Delayed rename " + focused;
    const renamed = "New title " + focused;
    const { id } = await call("create_evaluation", { name: original });
    await call("open_evaluation", { evaluationId: id, tab: "definition" });
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    // Home must load the old revision before the server sees this Save.
    await page.route(
      list + "/" + id,
      async (route) => {
        assert.equal(route.request().method(), "PUT");
        entered.resolve();
        await release.promise;
        await route.continue();
      },
      { times: 1 },
    );
    await page.locator('[data-suite="name"]').fill(renamed);
    await page.locator("#save").click();
    await entered.promise;
    await page.locator(".brand").click();
    const search = page.locator("#search");
    await search.waitFor();
    if (focused) await search.fill(original);
    const rows = page.locator("#evaluation-list");
    const oldRow = rows.getByText(original, { exact: true });
    await oldRow.waitFor();
    if (!focused) await failNextList(page, list);
    const response = page.waitForResponse(list);
    release.resolve();
    await (await response).finished();
    await page
      .locator(".sidebar")
      .getByText(renamed, { exact: true })
      .waitFor();
    if (focused) {
      assert.ok(await search.evaluate((el) => el === document.activeElement));
      await search.blur();
      await oldRow.waitFor({ state: "detached" });
      assert.equal(await search.inputValue(), original);
      assert.equal(await rows.getByText(renamed, { exact: true }).count(), 0);
      await search.fill("");
    }
    await rows.getByText(renamed, { exact: true }).waitFor();
    assert.equal(await oldRow.count(), 0);
  }
}

async function checkDeferredSearch(page, call, url) {
  // Install before loading Home so the application's real poll timer can
  // be advanced deterministically without waiting several seconds.
  await page.clock.install();
  await page.goto(url);
  await page.waitForFunction(() =>
    document.documentElement.dataset.webmcpStatus?.startsWith("WebMCP ready"),
  );
  const search = page.locator("#search");
  const name = "Waiting for blur";
  await search.fill(name);
  let reads = 0;
  const count = (request) => {
    if (
      request.method() === "GET" &&
      request.url() === url + "/api/evaluations"
    )
      reads++;
  };
  page.on("request", count);
  assert.ok((await call("create_evaluation", { name })).id);
  await page.clock.runFor(4600);
  assert.equal(
    await search.evaluate((el) => document.activeElement === el),
    true,
  );
  const row = page.locator("#evaluation-list").getByText(name, { exact: true });
  assert.equal(await row.count(), 0);
  await search.blur();
  await row.waitFor();
  assert.equal(reads, 1);
  page.off("request", count);
}

export async function checkWorkbenchRaces(page, call, url, otherId, requests) {
  await page.setViewportSize({ width: 1440, height: 950 });
  await checkSavedRevision(page, call, url);
  await checkRunNavigation(page, call, url, otherId, requests);
  const list = url + "/api/evaluations";
  const first = await call("create_evaluation", { name: "Alpha" });
  const evaluationId = first.id;
  await call("open_evaluation", { evaluationId, tab: "definition" });
  const input = page.locator('[data-suite="name"]');
  await input.focus();
  await call("update_evaluation_definition", {
    evaluationId,
    revision: first.revision,
    changes: { name: "Bravo" },
  });
  await input.evaluate((el) =>
    el.setSelectionRange(el.value.length, el.value.length),
  );
  await input.press("!");
  const review = page.locator("#draft-conflicts");
  assert.deepEqual(await review.locator("pre").allTextContents(), [
    "Bravo",
    "Alpha!",
  ]);
  assert.equal(await page.locator("#save").isDisabled(), true);
  assert.equal(await page.locator("#run").isDisabled(), true);
  assert.equal((await call("run_evaluation", { evaluationId })).isError, true);
  await review.getByText("Use saved value").click();
  assert.equal(await input.inputValue(), "Bravo");
  assert.equal(await page.locator("#save-state").innerText(), "");
  await input.focus();
  await call("update_evaluation_definition", {
    evaluationId,
    revision: first.revision + 1,
    changes: { name: "Charlie" },
  });
  await input.fill("My edit");
  await review.getByText("Keep my edit").click();
  assert.equal(await input.inputValue(), "My edit");
  assert.equal(await page.locator("#save").isEnabled(), true);

  await failNextList(page, list);
  await page.locator("#save").click();
  await page
    .locator("#notice")
    .filter({ hasText: /Changes saved.*List unavailable/ })
    .waitFor();
  const saved = await call("get_evaluation", { evaluationId });
  assert.equal(saved.suite.name, "My edit");
  assert.equal(saved.revision, first.revision + 3);
  assert.equal(await page.locator(".jeval-title h1").textContent(), "My edit");
  assert.equal(
    await page
      .locator(`.sidebar [data-evaluation="${evaluationId}"] span`)
      .textContent(),
    "My edit",
  );

  const pendingSave = await holdResponse(
    page,
    list + "/" + evaluationId,
    "PUT",
  );
  await input.fill("Saved name");
  await page.locator("#save").click();
  await pendingSave.entered;
  await input.fill("Newer draft");
  pendingSave.release();
  await page
    .locator("#notice")
    .filter({ hasText: /New edits remain unsaved/ })
    .waitFor();
  assert.equal(await input.inputValue(), "Newer draft");
  assert.ok(await input.evaluate((el) => el === document.activeElement));
  const savedLabel = page.locator(
    `.sidebar [data-evaluation="${evaluationId}"] span`,
  );
  assert.equal(await savedLabel.textContent(), "Saved name");
  await page.locator("#save").click();
  await page
    .locator("#notice")
    .filter({ hasText: /Changes saved/ })
    .waitFor();
  assert.equal(await savedLabel.textContent(), "Newer draft");
  assert.equal(
    await page.locator(".jeval-title h1").textContent(),
    "Newer draft",
  );
  assert.equal(
    await page
      .locator(`[data-sidebar-run="${evaluationId}"]`)
      .getAttribute("aria-label"),
    "Run saved Newer draft",
  );

  const failed = await call("open_evaluation", { evaluationId: "missing" });
  assert.equal(failed.isError, true);
  assert.match(failed.error, /not found/i);
  assert.equal(
    page.url(),
    url + "/evaluations/" + evaluationId + "/definition",
  );

  const hold = await holdResponse(page, list + "/" + evaluationId, "GET");
  const opening = call("open_authoring_dialog", { kind: "case" });
  await hold.entered;
  await page.locator(`.sidebar [data-evaluation="${otherId}"]`).click();
  await page.waitForURL("**/evaluations/" + otherId + "/results");
  hold.release();
  assert.equal((await opening).isError, true);
  assert.equal(await page.locator("#authoring-dialog[open]").count(), 0);

  await failNextList(page, list);
  const created = await call("create_evaluation", {
    name: "Confirmed exactly once",
  });
  assert.ok(created.id);
  assert.equal(created.revision, 1);
  await page.locator(`.sidebar [data-evaluation="${created.id}"]`).waitFor();
  const matching = (await call("list_evaluations")).evaluations.filter(
    (e) => e.name === "Confirmed exactly once",
  );
  assert.equal(matching.length, 1);

  await failNextList(page, list);
  const archived = await call("archive_evaluation", {
    evaluationId: created.id,
    revision: created.revision,
  });
  assert.ok(archived.archivedAt);
  await failNextList(page, list);
  const restored = await call("restore_evaluation", {
    evaluationId: created.id,
    revision: archived.revision,
  });
  assert.equal(restored.archivedAt, null);
  assert.equal(restored.revision, created.revision + 2);

  const originalUrl = page.url();
  for (const valid of [true, false]) {
    const delayed = await holdResponse(page, list, "POST");
    await page.locator("#sidebar-create").click();
    await page.locator("#new-name").fill(valid ? "First draft" : "  ");
    const submit = page.locator("#create-dialog [type=submit]");
    await submit.click();
    const response = await delayed.entered;
    assert.equal(response.ok(), valid);
    await page.locator("#cancel-create").click();
    await call("open_evaluation_creation");
    await page.locator("#new-name").fill("Second draft");
    assert.equal(await submit.isEnabled(), true);
    const delivered = page.waitForResponse(
      (r) => r.url() === list && r.request().method() === "POST",
    );
    delayed.release();
    await (await delivered).finished();
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        ),
    );
    assert.equal(await page.locator("#create-dialog").isVisible(), true);
    assert.equal(await page.locator("#new-name").inputValue(), "Second draft");
    assert.equal(await page.locator("#create-error").textContent(), "");
    assert.equal(await submit.isEnabled(), true);
    await page.keyboard.press("Escape");
    if (valid) {
      const { id } = await response.json();
      await page.locator(`.sidebar [data-evaluation="${id}"]`).waitFor();
    }
    assert.equal(page.url(), originalUrl);
  }
  await failNextList(page, list);
  const run = await call("run_evaluation", { evaluationId: otherId });
  assert.ok(run.id);
  const history = await call("list_evaluation_runs", { evaluationId: otherId });
  assert.equal(history.runs[0].id, run.id);
  await checkRubricConflict(page, call, url);
  await checkArchiveIntent(page, call, url);
  await checkArchiveDestination(page, call, url, evaluationId);
  await checkSaveOnHome(page, call, url);
  await checkDeferredSearch(page, call, url);
  console.log(
    "Focused edits, delayed navigation, confirmed writes, deferred search and independent creation dialogs passed.",
  );
}
