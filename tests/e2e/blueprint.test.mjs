// Browser journeys for the tools that turn a plan into a blueprint: where each
// idea went (readme §6), alternatives weighed with their trade-offs,
// consistency checks between decisions that depend on each other, one question
// at a time, and the master blueprint in fourteen parts (readme §7). They run
// against the static build, as on GitHub Pages and in the Android app.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { ROOT, addIdea, download, launchBrowser, newPage, startStaticServer, toastText, waitForSaved } from "./harness.mjs";

const QUESTIONS = JSON.parse(readFileSync(path.join(ROOT, "web/questions.json"), "utf8"));
const ESSENTIAL = QUESTIONS.filter((question) => question.planning_level === "essential").map((question) => question.question_id);

let server;
let browser;

before(async () => {
  server = await startStaticServer();
  browser = await launchBrowser();
});

after(async () => {
  await browser?.close();
  await server?.stop();
});

async function open() {
  const { context, page } = await newPage(browser);
  await page.goto(server.app);
  await waitForSaved(page);
  return { context, page };
}

/* Store a project as this browser's saved work, then load it. */
async function seedProject(page, project) {
  const data = {
    title: "Seeded Novel", answers: {}, question_states: {}, ideas: [], materials: [], comparisons: {}, consistency: {}, theme: "dark", ...project,
  };
  await page.evaluate((record) => new Promise((resolve, reject) => {
    const request = indexedDB.open("novel-architect-auth", 1);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const database = request.result;
      const transaction = database.transaction("projects", "readwrite");
      transaction.objectStore("projects").put({ ownerId: "guest", email: null, data: record, revision: 1, updatedAt: new Date().toISOString() });
      transaction.oncomplete = () => {
        database.close();
        resolve();
      };
      transaction.onerror = () => reject(transaction.error);
    };
  }), data);
  await page.reload();
  await waitForSaved(page);
}

/* Every essential decision answered and settled, except those listed. */
function settledProject(except = []) {
  const answers = {};
  const states = {};
  ESSENTIAL.filter((id) => !except.includes(id)).forEach((id) => {
    answers[id] = `Decided: ${id}`;
    states[id] = { planning_level: "essential", certainty: "settled" };
  });
  return { answers, question_states: states };
}

const card = (page, questionId) => page.locator(`#question-list .question-card[data-question-id="${questionId}"]`);
const answerField = (page, questionId) => card(page, questionId).locator(".answer-text");
const breadcrumb = (page) => page.textContent("#current-breadcrumb");

async function exportMarkdown(page) {
  return (await download(page, "#export-markdown")).toString("utf8");
}

test("every idea gets a fate: added to an answer, kept as a subplot, or set aside", async () => {
  const { context, page } = await open();
  await addIdea(page, "A storm keeps the ferry away for a week", "Story");
  await addIdea(page, "A cousin who left for the city", "Character");
  await addIdea(page, "The lighthouse logbook is written in two hands", "Plot");
  assert.match(await page.textContent("#idea-fate-summary"), /^3 ideas not placed yet/);
  assert.equal(await page.locator(".idea-fate-select").first().inputValue(), "open");

  // From a stage's notes, an idea joins the end of an answer and is marked as used there.
  await page.click("#stage-nav .nav-item >> nth=1");
  await answerField(page, "story_identity").fill("A keeper hears drowned ships.");
  await page.click("#stage-notes summary");
  await page.locator("#stage-notes li", { hasText: "A storm keeps the ferry away" }).locator(".note-use").selectOption("story_identity");
  assert.match(await toastText(page), /Added to “Story statement”\. The idea is marked as used in the plan\./);
  assert.equal(await answerField(page, "story_identity").inputValue(), "A keeper hears drowned ships.\n\nA storm keeps the ferry away for a week");
  assert.match(await page.textContent("#stage-notes"), /Idea · Used in the plan → Story statement/);

  await page.click("#stage-nav .nav-item >> nth=0");
  const storm = page.locator(".idea-card", { hasText: "A storm keeps the ferry away" });
  assert.equal(await storm.locator(".idea-fate-select").inputValue(), "used");
  assert.match(await storm.locator(".idea-placement").textContent(), /In Story statement/);
  await page.locator(".idea-card", { hasText: "A cousin who left" }).locator(".idea-fate-select").selectOption("another_work");
  await page.locator(".idea-card", { hasText: "two hands" }).locator(".idea-fate-select").selectOption("subplot");
  assert.equal(await page.locator(".idea-card.set-aside").count(), 1, "a set-aside idea is shown dimmed");
  assert.match(await page.textContent("#idea-fate-summary"), /Nothing needs to be polished yet/);

  for (const [filter, count] of [["aside", 1], ["placed", 2], ["open", 0], ["all", 3]]) {
    await page.selectOption("#idea-filter", filter);
    assert.equal(await page.locator(".idea-card").count(), count, `${filter} shows ${count}`);
  }
  await page.selectOption("#idea-filter", "open");
  assert.equal(await page.isVisible("#no-matching-ideas"), true);
  assert.match(await page.locator('#idea-filter option[value="placed"]').textContent(), /Placed in the plan \(2\)/);
  await page.selectOption("#idea-filter", "all");

  await waitForSaved(page);
  await page.reload();
  await waitForSaved(page);
  assert.deepEqual(
    await page.locator(".idea-fate-select").evaluateAll((selects) => selects.map((select) => select.value)),
    ["subplot", "another_work", "used"],
    "fates are saved (newest idea first)",
  );
  const markdown = await exportMarkdown(page);
  assert.ok(markdown.includes("### Story — Used in the plan\n\nPlaced in: Story statement\n\nA storm keeps the ferry away for a week\n"));
  assert.ok(markdown.includes("### Character — Saved for another work\n"));
  assert.ok(markdown.includes("### Ideas developed into subplots\n\n- The lighthouse logbook is written in two hands\n"), "subplot ideas appear in section 8");
  assert.deepEqual(page.errors, []);
  await context.close();
});

test("a decision keeps alternatives with their trade-offs, and choosing one keeps the old answer", async () => {
  const { context, page } = await open();
  await page.click("#stage-nav .nav-item >> nth=1");
  await answerField(page, "story_identity").fill("A keeper hears drowned ships.");
  const panel = () => card(page, "story_identity").locator("details.alternatives");
  assert.equal(await panel().locator("textarea").count(), 0, "a closed panel holds no fields");
  await panel().locator("summary").click();
  await panel().locator(".current-choice .tradeoff textarea").first().fill("An eerie hook from the first page");
  await panel().locator(".add-alternative").click();
  const alternative = () => panel().locator(".alternative:not(.current-choice)");
  assert.equal(await page.evaluate(() => document.activeElement.classList.contains("alternative-text")), true, "the new alternative is ready to type in");
  await alternative().locator(".alternative-text").fill("A keeper hears ships that have not sunk yet.");
  await alternative().locator(".tradeoff textarea").first().fill("Turns the haunting into a prophecy");
  await alternative().locator(".tradeoff textarea").nth(1).fill("Loses the grief at the heart of it");
  assert.equal((await panel().locator("summary").textContent()).trim(), "⇄ Alternatives (1)");

  await alternative().getByRole("button", { name: "Use this instead" }).click();
  assert.equal(await toastText(page), "Swapped. Your previous answer is kept as an alternative.");
  assert.equal(await answerField(page, "story_identity").inputValue(), "A keeper hears ships that have not sunk yet.");
  assert.equal(await alternative().locator(".alternative-text").inputValue(), "A keeper hears drowned ships.");
  assert.equal(await alternative().locator(".tradeoff textarea").first().inputValue(), "An eerie hook from the first page");
  assert.equal(await panel().locator(".current-choice .tradeoff textarea").first().inputValue(), "Turns the haunting into a prophecy");

  await waitForSaved(page);
  await page.reload();
  await waitForSaved(page);
  await page.click("#stage-nav .nav-item >> nth=1");
  assert.equal((await panel().locator("summary").textContent()).trim(), "⇄ Alternatives (1)", "alternatives are saved");
  const markdown = await exportMarkdown(page);
  assert.ok(markdown.includes(
    "### Story statement\n\nA keeper hears ships that have not sunk yet.\n\n_Essential · Needs Work_\n\n"
    + "- What it gives the story: Turns the haunting into a prophecy\n- What it costs or risks: Loses the grief at the heart of it\n\n"
    + "Alternatives considered:\n\n- A keeper hears drowned ships.\n  - What it gives the story: An eerie hook from the first page\n",
  ));
  assert.ok(markdown.includes("### Choices still open\n\n- Story statement: 1 alternative under consideration\n"));

  // Removing an alternative with text asks for a second tap.
  await panel().locator("summary").click();
  const remove = alternative().getByRole("button", { name: "Remove" });
  await remove.click();
  assert.equal((await alternative().locator(".remove-alternative").textContent()).trim(), "Tap again to remove");
  await alternative().locator(".remove-alternative").click();
  assert.equal(await alternative().count(), 0);
  assert.equal((await panel().locator("summary").textContent()).trim(), "⇄ Compare alternatives");
  assert.deepEqual(page.errors, []);
  await context.close();
});

test("consistency checks record judgments, hold tensions before drafting, and ask again when answers change", async () => {
  const { context, page } = await open();
  await seedProject(page, {
    answers: {
      story_identity: "A keeper hears drowned ships.",
      core_theme: "Can grief be a form of loyalty?",
      protagonist: "Mara, the keeper, who wants the ships to stop calling.",
      character_change: "Mara learns to let the dead go.",
    },
  });
  await page.click("#checks-button");
  assert.equal(await breadcrumb(page), "CONSISTENCY CHECKS");
  assert.equal(await page.textContent("#checks-summary"), "0 of 10 judged · 1 ready for a look");
  const check = () => page.locator('#check-list [data-check-id="theme_and_change"]');
  assert.match(await check().locator(".check-decisions").textContent(), /Can grief be a form of loyalty\?[\s\S]*Mara learns to let the dead go\./);
  assert.equal(await page.locator('#check-list [data-check-id="want_and_opposition"] .check-waiting').count(), 1, "a check waits for its answers");

  await check().locator("select").selectOption("tension");
  await check().locator(".check-note").fill("Letting go contradicts loyalty; the ending must earn it.");
  assert.equal(await page.textContent("#checks-summary"), "1 of 10 judged · 1 tension to resolve");
  assert.match(await check().getAttribute("class"), /status-tension/);

  // A tension is something to address before drafting.
  await page.click("#overview-button");
  assert.match(await page.textContent("#readiness-verdict"), /and 1 tension between decisions needs resolving/);
  const tension = page.locator("#readiness-lists li", { hasText: "Consistency: Does the protagonist’s change test the theme?" });
  await tension.getByRole("button", { name: "Review" }).click();
  assert.equal(await breadcrumb(page), "CONSISTENCY CHECKS");
  assert.equal(await check().locator(".check-note").inputValue(), "Letting go contradicts loyalty; the ending must earn it.");

  // A judgment is tied to the answers it was made on.
  await check().locator("select").selectOption("consistent");
  await page.click("#stage-nav .nav-item >> nth=5");
  await answerField(page, "character_change").fill("Mara learns that letting go is its own loyalty.");
  await page.click("#checks-button");
  assert.match(await check().locator(".check-stale").textContent(), /changed since you judged them/);
  assert.equal(await page.textContent("#checks-summary"), "1 of 10 judged · 1 ready for a look");
  await check().getByRole("button", { name: "It still holds" }).click();
  assert.equal(await check().locator(".check-stale").count(), 0);
  assert.equal(await page.textContent("#checks-summary"), "1 of 10 judged");

  await waitForSaved(page);
  await page.reload();
  await waitForSaved(page);
  const markdown = await exportMarkdown(page);
  assert.ok(markdown.includes(
    "### Consistency checks\n\n- Does the protagonist’s change test the theme? — They fit together\n"
    + "  - Letting go contradicts loyalty; the ending must earn it.\n",
  ));
  assert.deepEqual(page.errors, []);
  await context.close();
});

test("one question at a time works through open decisions in order, and finishes a round", async () => {
  const { context, page } = await open();
  await page.click("#focus-button");
  assert.equal(await breadcrumb(page), "ONE QUESTION AT A TIME");
  const progress = await page.textContent("#focus-progress");
  const [, total] = progress.match(/^Question 1 of (\d+) · 0 settled$/);
  assert.equal(await page.textContent("#focus-next"), "Skip for now →");
  const first = await page.locator("#focus-card .question-card").getAttribute("data-question-id");
  await page.locator("#focus-card .answer-text").fill("Answered in focus mode");
  assert.equal(await page.textContent("#focus-next"), "Next question →");
  await page.click("#focus-next");
  assert.equal(await page.textContent("#focus-progress"), `Question 2 of ${total} · 0 settled`);
  await page.click("#focus-previous");
  assert.equal(await page.locator("#focus-card .question-card").getAttribute("data-question-id"), first);
  assert.equal(await page.locator("#focus-card .answer-text").inputValue(), "Answered in focus mode");
  await page.selectOption("#focus-scope", "open");
  assert.match(await page.textContent("#focus-progress"), /^Question 1 of \d+ · 0 settled$/);
  assert.notEqual(await page.textContent("#focus-progress"), progress, "every open decision is a longer round");

  // Unanswered prerequisites come along, marked, so nothing in the round is locked.
  await seedProject(page, settledProject(["climax_resolution"]));
  await page.click("#focus-button");
  assert.equal(await page.textContent("#focus-progress"), "Question 1 of 3 · 0 settled");
  const current = () => page.locator("#focus-card .question-card").getAttribute("data-question-id");
  assert.equal(await current(), "thematic_positions");
  assert.match(await page.textContent("#focus-card .focus-kicker"), /Theme · Answer first: a later question builds on this/);
  await page.locator("#focus-card .answer-text").fill("Loyalty as memory against loyalty as release.");
  await page.click("#focus-next");
  assert.equal(await current(), "theme_in_action");
  await page.locator("#focus-card .answer-text").fill("Every rescue costs Mara a memory.");
  await page.click("#focus-next");
  assert.equal(await current(), "climax_resolution");
  assert.equal(await page.locator("#focus-card .question-locked").count(), 0, "its prerequisites were answered on the way");
  assert.doesNotMatch(await page.textContent("#focus-card .focus-kicker"), /Answer first/);
  await page.locator("#focus-card .answer-text").fill("Mara lets the last ship pass.");
  await page.locator('#focus-card select[aria-label^="Decision state"]').selectOption("settled");
  assert.equal(await page.textContent("#focus-progress"), "Question 3 of 3 · 1 settled");
  assert.equal(await page.textContent("#focus-next"), "Finish round");
  await page.click("#focus-next");
  assert.equal(await page.isVisible("#focus-done"), true);
  assert.match(await page.textContent("#focus-done-text"), /^You went through 3 questions: 1 is settled for now\./);
  await page.click("#focus-resume");
  assert.equal(await current(), "climax_resolution", "back to the last question");
  await page.click("#focus-next");
  await page.click("#focus-restart");
  assert.equal(await page.isVisible("#focus-empty"), true, "nothing essential is left");
  assert.match(await page.textContent("#focus-empty-text"), /Every essential decision is settled for now/);
  await page.click("#focus-include-all");
  assert.equal(await page.inputValue("#focus-scope"), "open");
  assert.match(await page.textContent("#focus-progress"), /^Question 1 of \d+/);
  assert.deepEqual(page.errors, []);
  await context.close();
});

test("one question at a time shows each question in full, and the full-screen editor carries the round on", async () => {
  const { context, page } = await open();
  const voice = `Mara tells it, years later.\n\n${"She is honest about the storm and silent about the letter. ".repeat(5).trim()}`;
  const project = settledProject(["point_of_view", "style_charter"]);
  project.answers.narrative_voice = voice;
  await seedProject(page, project);
  await page.click("#focus-button");
  assert.equal(await page.textContent("#focus-progress"), "Question 1 of 2 · 0 settled");
  const focusCard = page.locator("#focus-card .question-card");
  assert.equal(await focusCard.getAttribute("data-question-id"), "point_of_view");
  const question = QUESTIONS.find((item) => item.question_id === "point_of_view");

  // What the question is, every hint about it, and what it builds on: all shown, none of it folded away or cut short.
  assert.equal(await focusCard.locator(".guided-label").textContent(), question.label);
  assert.equal(await focusCard.locator("h3").textContent(), question.prompt);
  assert.equal(await focusCard.locator(".question-meta").textContent(), `${question.definition} ${question.purpose}`);
  const guide = await focusCard.locator(".question-guide .guide-item").evaluateAll((items) => items.map((item) => ({
    label: item.querySelector("dt").textContent,
    text: item.querySelector("dd").textContent,
    points: [...item.querySelectorAll("li")].map((point) => point.textContent),
  })));
  assert.deepEqual(guide.map((item) => item.label), [
    "How to approach it", "Points to cover", "A strong answer", "A common weak answer", "Example", "This connects to",
  ]);
  assert.equal(guide[0].text, question.guidance);
  assert.deepEqual(guide[1].points, [
    "Viewpoint character(s)", "Narrative distance (close / middle / distant)", "When a viewpoint switch is allowed", "What each viewpoint may know",
  ]);
  assert.deepEqual(guide.slice(2).map((item) => item.text), [question.strong, question.weak, question.examples, question.affects]);
  assert.equal(await focusCard.locator(".question-guide").isVisible(), true);
  assert.equal(await focusCard.locator(".answer-help, .question-hint").count(), 0, "nothing is hidden behind a fold");
  assert.equal(await focusCard.locator(".question-context").evaluate((details) => details.open), true);
  assert.equal(await focusCard.locator(".context-answer").textContent(), voice, "the earlier answer is shown in full");
  assert.equal(await focusCard.locator(".context-answer").evaluate((span) => getComputedStyle(span).whiteSpace), "pre-wrap");
  const order = await focusCard.evaluate((element) => [".question-guide", ".answer-text", ".answer-controls", ".alternatives"]
    .map((selector) => element.querySelector(selector).getBoundingClientRect().top));
  assert.deepEqual([...order].sort((a, b) => a - b), order, "guidance, then the answer, then its status and alternatives");
  assert.equal(await page.textContent('label[for="focus-answer"]'), "Your answer");

  // The full-screen editor shows the whole question and its guidance, and "Next question" moves the round on from there.
  await focusCard.locator(".expand-answer").click();
  await page.waitForSelector("#editor-dialog[open]");
  assert.equal(await page.textContent("#editor-kicker"), "Tone, voice & style · Question 1 of 2");
  assert.equal(await page.textContent("#editor-title"), question.prompt);
  assert.equal(await page.$eval("#editor-title", (title) => title.scrollHeight <= title.clientHeight + 1), true, "the question is not cut short");
  assert.equal(await page.$eval("#editor-guide", (details) => details.open), true);
  assert.deepEqual(await page.locator("#editor-guide dt").allTextContents(), [
    "What this means", "Why it matters", "How to approach it", "Points to cover", "A strong answer", "A common weak answer", "Example",
    "This connects to",
  ]);
  assert.equal(await page.textContent("#editor-next"), "Skip for now →");
  await page.keyboard.type("Close third person on Mara; one viewpoint per scene.");
  assert.equal(await page.textContent("#editor-next"), "Next question →");
  assert.equal(await focusCard.locator(".answer-text").inputValue(), "Close third person on Mara; one viewpoint per scene.");
  await page.click("#editor-guide summary");
  await page.click("#editor-next");
  assert.equal(await page.textContent("#editor-kicker"), "Tone, voice & style · Question 2 of 2");
  assert.equal(await page.textContent("#editor-title"), QUESTIONS.find((item) => item.question_id === "style_charter").prompt);
  assert.equal(await page.inputValue("#editor-text"), "");
  assert.equal(await page.$eval("#editor-guide", (details) => details.open), false, "folding the guidance away is remembered");
  assert.equal(await page.textContent("#editor-next"), "Finish round");
  assert.equal(await page.evaluate(() => document.activeElement.id), "editor-text", "typing carries straight on");
  assert.equal(await page.textContent("#focus-progress"), "Question 2 of 2 · 0 settled");
  await page.keyboard.type("Short sentences under pressure.");
  assert.equal(await focusCard.locator(".answer-text").inputValue(), "Short sentences under pressure.");
  await page.click("#editor-guide summary");
  await page.click("#editor-next");
  await page.waitForSelector("#editor-dialog", { state: "hidden" });
  assert.equal(await page.isVisible("#focus-done"), true);
  assert.match(await page.textContent("#focus-done-text"), /^You went through 2 questions: 0 are settled for now\./);

  await waitForSaved(page);
  await page.reload();
  await waitForSaved(page);
  await page.click("#stage-nav .nav-item >> nth=3");
  assert.equal(await answerField(page, "point_of_view").inputValue(), "Close third person on Mara; one viewpoint per scene.");
  assert.equal(await answerField(page, "style_charter").inputValue(), "Short sentences under pressure.");
  assert.equal(await card(page, "point_of_view").locator(".question-hint").textContent(), question.guidance, "stage pages keep the compact card");
  await card(page, "point_of_view").locator(".expand-answer").click();
  await page.waitForSelector("#editor-dialog[open]");
  assert.equal(await page.textContent("#editor-kicker"), question.section);
  assert.equal(await page.isVisible("#editor-next"), false, "Next question belongs to the round");
  assert.equal(await page.$eval("#editor-guide", (details) => details.open), true);
  await page.click("#editor-done");
  assert.deepEqual(page.errors, []);
  await context.close();
});

test("the master blueprint shows the fourteen parts and leads back into the plan", async () => {
  const { context, page } = await open();
  await page.fill("#project-title", "The Keeper");
  await page.click("#stage-nav .nav-item >> nth=1");
  await answerField(page, "story_identity").fill("A keeper hears drowned ships.\nThey are warnings.");
  await page.click("#blueprint-button");
  assert.equal(await breadcrumb(page), "MASTER BLUEPRINT");
  assert.equal(await page.textContent("#blueprint-title"), "The Keeper");
  assert.equal(await page.locator(".blueprint-section").count(), 14);
  assert.equal(await page.locator("#blueprint-contents li").count(), 14);
  assert.equal(
    await page.locator(".blueprint-section h2").first().textContent(),
    "Novel identity and premise",
  );
  assert.match(await page.locator(".snapshot-row", { hasText: "Premise" }).textContent(), /A keeper hears drowned ships\. They are warnings\./);
  const entry = page.locator('.blueprint-entry[data-question-id="story_identity"]');
  assert.equal(await entry.locator(".blueprint-answer").textContent(), "A keeper hears drowned ships.\nThey are warnings.");
  assert.equal(await entry.locator(".status-chip").textContent(), "Needs development");
  assert.match(await page.textContent("#blueprint-verdict-text"), /^Not yet: 18 of 18 essential decisions are still open/);

  await page.selectOption("#blueprint-show", "written");
  assert.equal(await page.locator(".blueprint-entry").count(), 1, "only what is written");
  await page.selectOption("#blueprint-show", "all");
  assert.equal(await page.locator(".blueprint-entry").count(), 44, "every decision except the closing assessment");

  // Editing in place, and opening the decision in the planner.
  await entry.getByRole("button", { name: "Edit: Story statement" }).click();
  await page.waitForSelector("#editor-dialog[open]");
  await page.fill("#editor-text", "A keeper hears ships that have not sunk yet.");
  await page.click("#editor-done");
  assert.equal(await entry.locator(".blueprint-answer").textContent(), "A keeper hears ships that have not sunk yet.");
  await page.locator("#blueprint-contents button", { hasText: "Writing and consistency rules" }).click();
  await page.locator("#blueprint-rules").getByRole("button", { name: "Open the consistency checks" }).click();
  assert.equal(await breadcrumb(page), "CONSISTENCY CHECKS");
  await page.click("#blueprint-button");
  await entry.getByRole("button", { name: "Open Story statement in the planner" }).click();
  assert.equal(await breadcrumb(page), "STORY IDENTITY");
  assert.equal(await answerField(page, "story_identity").inputValue(), "A keeper hears ships that have not sunk yet.");

  // The page's own export and print buttons produce the same document.
  await page.click("#blueprint-button");
  const markdown = (await download(page, "#blueprint-export")).toString("utf8");
  assert.ok(markdown.startsWith("# The Keeper\n\n## Project Snapshot\n\n- Premise: A keeper hears ships that have not sunk yet.\n"));
  assert.ok(markdown.includes("\n## 1. Novel identity and premise\n\n### Story seed\n\nNot yet answered.\n"));
  assert.ok(markdown.includes("\n## 14. Checklist of requirements before drafting\n\n- [ ] Story identity: "));
  assert.equal((await page.textContent("#blueprint-print")).trim(), "Print or save as PDF");
  await page.evaluate(() => {
    window.__printed = [];
    window.print = () => window.__printed.push(document.body.classList.contains("printing-plan"));
  });
  await page.click("#blueprint-print");
  await page.waitForFunction(() => window.__printed.length === 1);
  const printView = await page.textContent("#print-view");
  for (const part of ["The Keeper", "Project Snapshot", "1. Novel identity and premise", "14. Checklist of requirements before drafting",
    "Ready to Write Chapter One?", "Appendix: Planning method and sources"]) {
    assert.ok(printView.includes(part), `the print view includes ${part}`);
  }
  assert.deepEqual(page.errors, []);
  await context.close();
});
