// The phone layout and the Android app, against the static build (the same
// files the app packages): readable type and touch-sized controls, the menu
// drawer, writing long paragraphs, saving that survives page changes, the app
// going to the background, crashes, and restarts, and the native Back button,
// export, and print with Capacitor's bridge simulated in the page.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium, devices } from "playwright";
import { launchBrowser, nativeShim, startStaticServer, toastText, waitForSaved, wakeLockShim } from "./harness.mjs";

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

const { defaultBrowserType, ...PHONE } = devices["Pixel 7"];
const SMALL_PHONE = { ...PHONE, viewport: { width: 360, height: 640 }, screen: { width: 360, height: 640 }, deviceScaleFactor: 2 };
const { defaultBrowserType: tabletBrowser, ...TABLET } = devices["Galaxy Tab S4 landscape"];

async function openPhone({ device = PHONE, native = false, wakeLock = false } = {}) {
  const context = await browser.newContext({ ...device, acceptDownloads: true });
  if (native) await context.addInitScript(nativeShim);
  if (wakeLock) await context.addInitScript(wakeLockShim);
  const page = await context.newPage();
  page.errors = [];
  page.requests = [];
  page.on("pageerror", (error) => page.errors.push(error.message));
  page.on("request", (request) => page.requests.push(request.url()));
  await page.goto(server.app);
  await waitForSaved(page);
  return { context, page };
}

/* Open the menu drawer and choose an item; the drawer closes behind it. */
async function fromMenu(page, selector) {
  await page.click("#menu-button");
  await page.waitForSelector("body.drawer-open");
  await page.click(selector);
  await page.waitForSelector("body:not(.drawer-open)");
}

/*
 * The same, keeping the page's scroll position exactly: Playwright's click
 * scrolls the page to "reveal" the menu button in its sticky bar first, which
 * a finger's tap does not.
 */
async function fromMenuInPlace(page, selector) {
  await page.evaluate(() => document.querySelector("#menu-button").click());
  await page.waitForSelector("body.drawer-open");
  await page.click(selector);
  await page.waitForSelector("body:not(.drawer-open)");
}

const STAGE_ONE = "#stage-nav .nav-item >> nth=1";

async function nativeCalls(page, name) {
  return (await page.evaluate(() => window.__native.calls)).filter((call) => call.name === name);
}

/* The drafts the app journals field by field (see "Draft journal" in web/app.js). */
async function storedDrafts(page) {
  return page.evaluate(() => new Promise((resolve) => {
    const request = indexedDB.open("novel-architect-drafts", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("drafts", { keyPath: "key" });
    request.onsuccess = () => {
      const database = request.result;
      const all = database.transaction("drafts").objectStore("drafts").getAll();
      all.onsuccess = () => {
        database.close();
        resolve(all.result);
      };
    };
    request.onerror = () => resolve([]);
  }));
}

async function waitForDraft(page, field, value) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const records = await storedDrafts(page);
    if (records.some((record) => record.field === field && record.value === value)) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.fail(`the draft for ${field} was not stored`);
}

/*
 * Type into the first answer on the page, run `trigger` at once, and report how
 * many milliseconds later the stored project held the text (null: not within 2 s).
 * Autosave waits 400 ms after typing, so a faster save came from the trigger.
 */
async function msUntilStored(page, text, trigger) {
  return page.evaluate(async ({ text, trigger }) => {
    const field = document.querySelector("#question-page.active .question-card textarea");
    field.value = text;
    field.dispatchEvent(new Event("input", { bubbles: true }));
    const started = performance.now();
    if (trigger === "next") document.querySelector("#next-stage").click();
    if (trigger === "hidden") {
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
      document.dispatchEvent(new Event("visibilitychange"));
    }
    if (trigger === "pause") window.__native.fire("pause");
    const stored = () => new Promise((resolve) => {
      const request = indexedDB.open("novel-architect-auth", 1);
      request.onsuccess = () => {
        const database = request.result;
        const read = database.transaction("projects").objectStore("projects").get("guest");
        read.onsuccess = () => {
          database.close();
          resolve(read.result);
        };
      };
    });
    while (performance.now() - started < 2000) {
      const record = await stored();
      if (record && Object.values(record.data.answers || {}).includes(text)) return performance.now() - started;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    return null;
  }, { text, trigger });
}

/* Text size, touch-target size, and overflow of whatever is on screen (menu open or not). */
function measureScreen() {
  const drawerOpen = document.body.classList.contains("drawer-open");
  const visible = (element) => {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    if (!rect.width || !rect.height || style.visibility === "hidden" || style.display === "none") return false;
    if (element.closest("[inert]") || element.closest("dialog:not([open])")) return false;
    return Boolean(element.closest("#sidebar")) === drawerOpen || Boolean(element.closest("dialog[open], .toast"));
  };
  const name = (element) => `${element.tagName.toLowerCase()}${element.id ? `#${element.id}` : ""}${
    typeof element.className === "string" && element.className.trim() ? `.${element.className.trim().split(/\s+/).join(".")}` : ""}`;
  const fontSize = (element) => parseFloat(getComputedStyle(element).fontSize);
  const withText = [...document.querySelectorAll("body *")].filter((element) => visible(element)
    && [...element.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.textContent.trim()));
  const reading = [...document.querySelectorAll(
    ".intro-copy, .question-meta, .guide-block p, .stage-standard p, .idea-text, .overview-card p, .readiness-verdict, "
    + ".continue-card p, .nav-item, .question-card textarea, #idea-text, .export-link, .drawer-account-label",
  )].filter(visible);
  const controls = [...document.querySelectorAll("button, a[href], select, input:not([type=file]), textarea, summary, label.file-button")]
    .filter(visible);
  return {
    overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    smallText: withText.filter((element) => fontSize(element) < 12).map((element) => `${name(element)} ${fontSize(element)}px`),
    smallReading: reading.filter((element) => fontSize(element) < 15).map((element) => `${name(element)} ${fontSize(element)}px`),
    smallTargets: controls.filter((element) => element.getBoundingClientRect().height < 44)
      .map((element) => `${name(element)} ${Math.round(element.getBoundingClientRect().height)}px`),
    controls: controls.length,
  };
}

function assertComfortable(report, where) {
  assert.equal(report.overflow, 0, `${where}: no sideways scrolling`);
  assert.deepEqual(report.smallText, [], `${where}: no text under 12px`);
  assert.deepEqual(report.smallReading, [], `${where}: reading text and fields at least 15px`);
  assert.deepEqual(report.smallTargets, [], `${where}: every control at least 44px tall`);
  assert.ok(report.controls > 0, `${where}: controls were measured`);
}

test("on phones and tablets, every page uses comfortable type and finger-sized controls", async () => {
  for (const [label, device] of [["Pixel 7", PHONE], ["360 × 640", SMALL_PHONE], ["Galaxy Tab S4 landscape", TABLET]]) {
    const { context, page } = await openPhone({ device });
    await page.fill("#idea-text", "A lighthouse keeper collects the last words of drowned sailors.");
    await page.click("#add-idea");
    assertComfortable(await page.evaluate(measureScreen), `${label} idea inbox`);
    await page.click("#menu-button");
    await page.waitForSelector("body.drawer-open");
    assertComfortable(await page.evaluate(measureScreen), `${label} menu`);
    await page.click(STAGE_ONE);
    await page.waitForSelector("body:not(.drawer-open)");
    await page.click(".question-card .answer-help summary");
    assertComfortable(await page.evaluate(measureScreen), `${label} planning stage`);
    await fromMenu(page, "#overview-button");
    assertComfortable(await page.evaluate(measureScreen), `${label} project overview`);
    assert.deepEqual(page.errors, []);
    await context.close();
  }
});

test("on phones, alternatives, the blueprint, the checks, and one question at a time are comfortable", async () => {
  for (const [label, device] of [["Pixel 7", PHONE], ["360 × 640", SMALL_PHONE]]) {
    const { context, page } = await openPhone({ device });
    await page.fill("#idea-text", "A storm keeps the ferry away.");
    await page.selectOption("#idea-category", "Story");
    await page.click("#add-idea");
    await fromMenu(page, STAGE_ONE);
    const statement = page.locator('#question-list .question-card[data-question-id="story_identity"]');
    await statement.locator(".answer-text").fill("A keeper hears drowned ships.");
    await statement.locator(".alternatives summary").click();
    await statement.locator(".add-alternative").click();
    await statement.locator(".alternative-text").fill("A keeper hears ships that have not sunk yet.");
    await page.click("#stage-notes summary");
    assertComfortable(await page.evaluate(measureScreen), `${label} alternatives and stage notes`);
    await fromMenu(page, "#blueprint-button");
    await page.locator(".blueprint-alternatives summary").first().click();
    assertComfortable(await page.evaluate(measureScreen), `${label} master blueprint`);
    await fromMenu(page, "#checks-button");
    assertComfortable(await page.evaluate(measureScreen), `${label} consistency checks`);
    await fromMenu(page, "#focus-button");
    assertComfortable(await page.evaluate(measureScreen), `${label} one question at a time`);
    await fromMenu(page, "#overview-button");
    assertComfortable(await page.evaluate(measureScreen), `${label} readiness with its new actions`);
    assert.deepEqual(page.errors, []);
    await context.close();
  }
});

test("the menu drawer opens, navigates, and closes like an app menu", async () => {
  const { context, page } = await openPhone();
  assert.equal(await page.isVisible("#sidebar .nav-item >> nth=0"), false, "the menu starts closed");
  assert.equal(await page.textContent("#current-breadcrumb"), "IDEA INBOX");

  await page.click("#menu-button");
  await page.waitForSelector("body.drawer-open");
  assert.equal(await page.getAttribute("#menu-button", "aria-expanded"), "true");
  assert.equal(await page.evaluate(() => document.querySelector(".main-content").inert), true, "the page behind the menu is inert");
  await page.fill("#project-title", "Named on a phone");
  await page.click(STAGE_ONE);
  await page.waitForSelector("body:not(.drawer-open)");
  assert.equal(await page.textContent("#current-breadcrumb"), "STORY IDENTITY");
  assert.equal(await page.evaluate(() => document.querySelector(".main-content").inert), false);

  await page.click("#menu-button");
  await page.waitForSelector("body.drawer-open");
  await page.keyboard.press("Escape");
  await page.waitForSelector("body:not(.drawer-open)");
  await page.click("#menu-button");
  await page.waitForSelector("body.drawer-open");
  await page.mouse.click(400, 400); // the dimmed page beside the drawer
  await page.waitForSelector("body:not(.drawer-open)");

  await page.click("#menu-button");
  await page.click(".brand");
  await page.waitForSelector("body:not(.drawer-open)");
  assert.equal(await page.textContent("#current-breadcrumb"), "IDEA INBOX", "the brand goes home without reloading");

  await waitForSaved(page);
  await page.reload();
  await waitForSaved(page);
  await page.click("#menu-button");
  assert.equal(await page.inputValue("#project-title"), "Named on a phone");
  assert.deepEqual(page.errors, []);
  await context.close();
});

test("long answers grow with their text, and the full-screen editor keeps every change", async () => {
  const { context, page } = await openPhone();
  await fromMenu(page, STAGE_ONE);
  const card = page.locator(".question-card").first();
  const long = Array.from({ length: 6 }, (_, index) => `Paragraph ${index + 1}. ${"The keeper writes down what the drowned say. ".repeat(12)}`)
    .join("\n\n");
  await card.locator("textarea").fill(long);
  const field = await card.locator("textarea").evaluate((element) => ({
    client: element.clientHeight, scroll: element.scrollHeight, size: parseFloat(getComputedStyle(element).fontSize),
  }));
  assert.ok(field.scroll <= field.client + 2, `the field shows all its text (${field.scroll} > ${field.client})`);
  assert.ok(field.size >= 16, "answers are typed at a comfortable size");

  await card.locator(".expand-answer").click();
  await page.waitForSelector("#editor-dialog[open]");
  const box = await page.locator("#editor-dialog").boundingBox();
  const screen = page.viewportSize();
  assert.ok(box.width >= screen.width - 1 && box.height >= screen.height - 1, "the editor fills the screen");
  assert.equal(await page.inputValue("#editor-text"), long);
  assert.equal(await page.evaluate(() => document.activeElement.id), "editor-text");
  assert.equal(await page.textContent("#editor-title"), await card.locator("h3").textContent());
  await page.keyboard.type("\n\nA closing paragraph, typed in full screen.");
  const expected = `${long}\n\nA closing paragraph, typed in full screen.`;
  assert.equal(await card.locator("textarea").inputValue(), expected, "the answer updates while typing");
  assert.match(await page.textContent("#editor-count"), /^\d[\d,]* words$/);
  await page.click("#editor-done");
  await page.waitForSelector("#editor-dialog", { state: "hidden" });

  await waitForSaved(page);
  await page.reload();
  await waitForSaved(page);
  await fromMenu(page, STAGE_ONE);
  assert.equal(await page.locator(".question-card textarea").first().inputValue(), expected);

  // Answers can also be edited from the project overview.
  await fromMenu(page, "#overview-button");
  await page.locator(".overview-card", { hasText: "A closing paragraph" }).getByRole("button", { name: "Edit here" }).click();
  await page.waitForSelector("#editor-dialog[open]");
  await page.keyboard.type(" Edited from the overview.");
  await page.click("#editor-done");
  await page.waitForSelector(".overview-card p >> text=Edited from the overview.");
  await waitForSaved(page);
  assert.deepEqual(page.errors, []);
  await context.close();
});

test("on phones, answering is voice-first: a Speak button, a full-screen space with the guidance, and Next from there", async () => {
  const { context, page } = await openPhone();
  assert.equal((await page.textContent("#capture-expand")).trim(), "Speak or type");
  assert.equal(await page.locator("#capture-expand svg.mic-icon").count(), 1);
  await fromMenu(page, "#focus-button");
  const speak = page.locator("#focus-card .voice-answer-main");
  assert.equal((await speak.textContent()).trim(), "Speak or type your answer");
  assert.equal(await speak.locator("svg.mic-icon").count(), 1);
  const [button, field] = [await speak.boundingBox(), await page.locator("#focus-card .answer-text").boundingBox()];
  assert.ok(button.height >= 48 && Math.abs(button.width - field.width) <= 1, "a full-width button, easy to hit");
  assert.match(await page.getAttribute("#focus-card .answer-text", "placeholder"), /keyboard’s microphone/);
  assert.equal(await page.getAttribute("#focus-card .answer-text", "autocapitalize"), "sentences");
  const first = await page.locator("#focus-card .question-card").getAttribute("data-question-id");

  await speak.click();
  await page.waitForSelector("#editor-dialog[open]");
  assert.equal(await page.evaluate(() => document.activeElement.id), "editor-text", "the keyboard comes up, ready for its microphone");
  assert.match(await page.getAttribute("#editor-text", "placeholder"), /^Tap the microphone on your keyboard to speak\./);
  assert.equal(await page.$eval("#editor-title", (title) => getComputedStyle(title).webkitLineClamp), "none");
  assert.equal(await page.$eval("#editor-title", (title) => title.scrollHeight <= title.clientHeight + 1), true);
  assert.equal(await page.isVisible("#editor-guide-body .question-guide"), true, "the guidance is open above the writing space");
  assertComfortable(await page.evaluate(measureScreen), "full-screen editor with its guidance");
  await page.keyboard.type("A keeper who hears the drowned.");
  assert.equal(await page.textContent("#editor-next"), "Next question →");
  await page.click("#editor-next");
  assert.notEqual(await page.locator("#focus-card .question-card").getAttribute("data-question-id"), first);
  assert.match(await page.textContent("#editor-kicker"), /· Question 2 of \d+$/);
  assert.notEqual(await page.evaluate(() => document.activeElement.id), "editor-text", "the keyboard stays down to read the next question");
  assert.equal(await page.inputValue("#editor-text"), "");
  await page.click("#editor-done");
  await page.waitForSelector("#editor-dialog", { state: "hidden" });
  await page.click("#focus-previous");
  assert.equal(await page.locator("#focus-card .answer-text").inputValue(), "A keeper who hears the drowned.");
  assert.deepEqual(page.errors, []);
  await context.close();
});

/*
 * Voice keyboards (Gboard voice typing and Rambler, Samsung voice input, ...)
 * show each phrase as an underlined composition while it is recognized and
 * then commit it; Chromium's IME interface does the same here. Redrawing a
 * field mid-phrase would end the composition and lose or garble words.
 */
test("voice typing streams in uninterrupted, on the card and in full screen, and every word is kept", async () => {
  const { context, page } = await openPhone();
  const ime = await context.newCDPSession(page);
  const speak = async (phrase, committed) => {
    for (let end = Math.ceil(phrase.length / 2); ; end = phrase.length) {
      await ime.send("Input.imeSetComposition", { text: phrase.slice(0, end), selectionStart: end, selectionEnd: end });
      if (end === phrase.length) break;
    }
    await page.waitForTimeout(900); // longer than the autosave pause: the project saves mid-phrase
    const during = await page.evaluate(() => ({ events: [...window.__ime], same: document.activeElement.dataset.watched === "yes" }));
    await ime.send("Input.insertText", { text: committed });
    return during;
  };
  const watch = (selector) => page.$eval(selector, (element) => {
    element.dataset.watched = "yes";
    window.__ime = [];
    ["compositionstart", "compositionend"].forEach((type) => element.addEventListener(type, () => window.__ime.push(type)));
  });

  await fromMenu(page, "#focus-button");
  const field = page.locator("#focus-card .answer-text");
  await field.click();
  await watch("#focus-card .answer-text");
  const during = await speak("the keeper hears the drowned", "The keeper hears the drowned.");
  assert.deepEqual(during, { events: ["compositionstart"], same: true }, "the phrase is still being recognized in the same field");
  assert.deepEqual(await page.evaluate(() => window.__ime), ["compositionstart", "compositionend"]);
  assert.equal(await field.inputValue(), "The keeper hears the drowned.");
  assert.equal(await page.textContent("#focus-next"), "Next question →", "the round follows what was said");

  await page.click("#focus-card .voice-answer-main");
  await page.waitForSelector("#editor-dialog[open]");
  await watch("#editor-text");
  const inEditor = await speak(" every night they ask", " Every night they ask for a name.");
  assert.deepEqual(inEditor, { events: ["compositionstart"], same: true });
  const said = "The keeper hears the drowned. Every night they ask for a name.";
  assert.equal(await page.inputValue("#editor-text"), said);
  assert.equal(await field.inputValue(), said, "the card follows the full-screen space");
  await page.click("#editor-done");

  await waitForSaved(page);
  await page.reload();
  await waitForSaved(page);
  await fromMenu(page, "#focus-button");
  assert.equal(await page.locator("#focus-card .answer-text").inputValue(), said);
  assert.deepEqual(page.errors, []);
  await context.close();
});

test("in the browser, phones keep the screen on while the planner is open, until the writer turns that off", async () => {
  const { context, page } = await openPhone({ wakeLock: true });
  const lock = () => page.evaluate(() => ({ held: window.__wakeLock.held, log: [...window.__wakeLock.log] }));
  const setVisibility = (state) => page.evaluate((value) => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => value });
    document.dispatchEvent(new Event("visibilitychange"));
  }, state);
  assert.deepEqual(await lock(), { held: true, log: ["request:screen"] });

  // Browsers drop the lock whenever the page is hidden; it is taken again on return.
  await setVisibility("hidden");
  await page.evaluate(() => window.__wakeLock.drop());
  await setVisibility("visible");
  await page.waitForFunction(() => window.__wakeLock.held);
  // Refused for now (battery saver): asked again on the next tap, without errors.
  await page.evaluate(() => {
    window.__wakeLock.refuse(true);
    window.__wakeLock.drop();
  });
  await page.mouse.click(200, 300);
  assert.equal((await lock()).held, false);
  await page.evaluate(() => window.__wakeLock.refuse(false));
  await page.mouse.click(200, 300);
  await page.waitForFunction(() => window.__wakeLock.held);

  await page.click("#menu-button");
  assert.equal(await page.inputValue("#screen-select"), "awake");
  await page.selectOption("#screen-select", "auto");
  assert.deepEqual(await lock(), { held: false, log: ["request:screen", "release", "request:screen", "release", "request:screen", "request:screen", "release"] });
  await page.mouse.click(200, 300);
  assert.equal((await lock()).log.length, 7, "no new request once it is off");
  await page.reload();
  await waitForSaved(page);
  assert.equal(await page.inputValue("#screen-select"), "auto", "the choice is remembered on this device");
  assert.deepEqual(await lock(), { held: false, log: [] });
  assert.deepEqual(page.errors, []);
  await context.close();

  // On a computer the screen turns off as usual unless the writer asks otherwise.
  const desktop = await openPhone({ device: { viewport: { width: 1280, height: 800 } }, wakeLock: true });
  assert.equal(await desktop.page.inputValue("#screen-select"), "auto");
  assert.deepEqual(await desktop.page.evaluate(() => window.__wakeLock.log), []);
  assert.equal((await desktop.page.textContent("#capture-expand")).trim(), "⤢ Full screen", "computers keep the plain button");
  await desktop.page.selectOption("#screen-select", "awake");
  await desktop.page.waitForFunction(() => window.__wakeLock.held);
  await desktop.context.close();
});

test("ideas can be edited at full length, and an idea still being typed survives a reload", async () => {
  const { context, page } = await openPhone();
  await page.fill("#idea-text", "First version of the idea");
  await page.click("#add-idea");
  await page.click(".idea-edit");
  await page.waitForSelector("#editor-dialog[open]");
  assert.equal(await page.inputValue("#editor-text"), "First version of the idea");
  await page.fill("#editor-text", "A longer version of the idea.\n\nWith a second paragraph.");
  await page.click("#editor-done");
  assert.equal(await page.textContent(".idea-text"), "A longer version of the idea.\n\nWith a second paragraph.");

  await page.click(".idea-edit");
  await page.fill("#editor-text", "   ");
  assert.match(await page.textContent("#editor-note"), /can’t be empty/);
  await page.click("#editor-done");
  assert.equal(await page.textContent(".idea-text"), "A longer version of the idea.\n\nWith a second paragraph.", "an idea is never emptied");

  await page.click("#capture-expand");
  await page.waitForSelector("#editor-dialog[open]");
  await page.keyboard.type("Half-formed thought, not on the shelf yet");
  await page.click("#editor-done");
  assert.equal(await page.inputValue("#idea-text"), "Half-formed thought, not on the shelf yet");
  await waitForDraft(page, "capture", "Half-formed thought, not on the shelf yet");
  await waitForSaved(page);
  await page.reload();
  await waitForSaved(page);
  assert.equal(await page.inputValue("#idea-text"), "Half-formed thought, not on the shelf yet");
  assert.equal(await page.locator(".idea-card").count(), 1);
  assert.equal(await page.textContent(".idea-text"), "A longer version of the idea.\n\nWith a second paragraph.");

  await page.click("#add-idea");
  await waitForSaved(page);
  assert.equal((await storedDrafts(page)).filter((record) => record.field === "capture").length, 0, "saving the idea clears its draft");
  await context.close();
});

test("leaving a page or hiding the app saves at once, without waiting for the autosave pause", async () => {
  const { context, page } = await openPhone();
  await fromMenu(page, STAGE_ONE);
  const onLeave = await msUntilStored(page, "Saved the moment I left this page", "next");
  assert.ok(onLeave !== null && onLeave < 300, `stored ${onLeave} ms after leaving the page`);
  const onHide = await msUntilStored(page, "Saved the moment the app was hidden", "hidden");
  assert.ok(onHide !== null && onHide < 300, `stored ${onHide} ms after the app was hidden`);
  await context.close();
});

test("text typed just before the app is killed comes back on the next start", async () => {
  const { context, page } = await openPhone();
  await fromMenu(page, STAGE_ONE);
  // The project save never finishes: the app is stopped before it can.
  await page.evaluate(() => {
    const open = indexedDB.open.bind(indexedDB);
    indexedDB.open = (name, version) => (name === "novel-architect-auth" ? {} : open(name, version));
  });
  const questionId = await page.locator(".question-card").first().getAttribute("data-question-id");
  await page.locator(".question-card textarea").first().fill("Typed a moment before the crash");
  await waitForDraft(page, `answer:${questionId}`, "Typed a moment before the crash");
  const session = await context.newCDPSession(page);
  const crashed = new Promise((resolve) => page.once("crash", resolve));
  session.send("Page.crash").catch(() => {}); // a crashed page never answers
  await crashed;

  const restarted = await context.newPage();
  restarted.errors = [];
  restarted.on("pageerror", (error) => restarted.errors.push(error.message));
  await restarted.goto(server.app);
  assert.match(await toastText(restarted), /Restored 1 unsaved change/);
  await waitForSaved(restarted);
  await fromMenu(restarted, STAGE_ONE);
  assert.equal(await restarted.locator(".question-card textarea").first().inputValue(), "Typed a moment before the crash");

  // Once saved normally, the draft is gone and nothing is restored again.
  await restarted.reload();
  await waitForSaved(restarted);
  await fromMenu(restarted, STAGE_ONE);
  assert.equal(await restarted.locator(".question-card textarea").first().inputValue(), "Typed a moment before the crash");
  assert.equal((await storedDrafts(restarted)).filter((record) => record.field.startsWith("answer:")).length, 0);
  assert.deepEqual(restarted.errors, []);
  await context.close();
});

test("a draft older than the saved project is kept for review instead of overwriting newer work", async () => {
  const { context, page } = await openPhone();
  await fromMenu(page, STAGE_ONE);
  await page.locator(".question-card textarea").first().fill("The answer saved later");
  await waitForSaved(page);
  const questionId = await page.locator(".question-card").first().getAttribute("data-question-id");
  // A draft typed on an older revision, e.g. in a tab that closed before saving.
  await page.evaluate((questionId) => new Promise((resolve) => {
    const request = indexedDB.open("novel-architect-drafts", 1);
    request.onsuccess = () => {
      const database = request.result;
      const transaction = database.transaction("drafts", "readwrite");
      transaction.objectStore("drafts").put({
        key: `guest|answer:${questionId}`,
        owner: "guest",
        field: `answer:${questionId}`,
        value: "An older answer that was never saved",
        baseRevision: 0,
        updatedAt: Date.now(),
      });
      transaction.oncomplete = () => {
        database.close();
        resolve();
      };
    };
  }), questionId);
  await page.reload();
  assert.match(await toastText(page), /kept as material to review/);
  await waitForSaved(page);
  await fromMenu(page, STAGE_ONE);
  assert.equal(await page.locator(".question-card textarea").first().inputValue(), "The answer saved later");
  await fromMenu(page, "#overview-button");
  const recovered = page.locator(".overview-card", { hasText: "An older answer that was never saved" });
  assert.equal(await recovered.count(), 1);
  assert.match(await recovered.locator(".overview-meta").textContent(), /Tentative · Recovered unsaved text/);
  await context.close();
});

test("everything is still there after the app is closed and opened again", async () => {
  const profile = mkdtempSync(path.join(tmpdir(), "novel-architect-phone-"));
  const launch = async () => {
    const context = await chromium.launchPersistentContext(profile, { ...PHONE });
    const page = context.pages()[0] || (await context.newPage());
    await page.goto(server.app);
    await waitForSaved(page);
    return { context, page };
  };
  try {
    let { context, page } = await launch();
    await page.click("#menu-button");
    await page.fill("#project-title", "The Drowned Choir");
    await page.selectOption("#theme-select", "paper");
    await page.click("#drawer-close");
    await page.fill("#idea-text", "An idea saved on the shelf");
    await page.click("#add-idea");
    await page.fill("#idea-text", "An idea still being written");
    await fromMenu(page, STAGE_ONE);
    await page.locator(".question-card textarea").first().fill("Stage one, answered on the phone");
    await page.click("#next-stage");
    await page.locator(".question-card textarea").first().fill("Stage two, answered on the phone");
    await waitForSaved(page);
    await waitForDraft(page, "capture", "An idea still being written");
    await context.close();

    ({ context, page } = await launch());
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), "paper");
    assert.equal(await page.inputValue("#idea-text"), "An idea still being written");
    assert.equal(await page.textContent(".idea-text"), "An idea saved on the shelf");
    await page.click("#menu-button");
    assert.equal(await page.inputValue("#project-title"), "The Drowned Choir");
    await page.click(STAGE_ONE);
    await page.waitForSelector("body:not(.drawer-open)");
    assert.equal(await page.locator(".question-card textarea").first().inputValue(), "Stage one, answered on the phone");
    await page.click("#next-stage");
    assert.equal(await page.locator(".question-card textarea").first().inputValue(), "Stage two, answered on the phone");
    await context.close();
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
});

test("in the Android app: no server, device wording, no sign-in prompts, and bars that follow the theme", async () => {
  const { context, page } = await openPhone({ native: true });
  assert.equal(await page.textContent("#save-state").then((text) => text.trim()), "Saved on this device");
  assert.ok(!page.requests.some((url) => url.includes("/api/")), "the app never calls a server");
  assert.equal(await page.isHidden("#android-app-link"), true);
  await page.click("#menu-button");
  assert.equal(await page.textContent("#app-version"), "Novel Architect 1.1.0 for Android");
  assert.equal((await page.textContent("#drawer-login")).trim(), "Profiles");
  assert.match(await page.textContent("#drawer-account-label"), /saved on this device/);
  await page.selectOption("#theme-select", "light");
  await page.click("#drawer-close");
  const appearance = await nativeCalls(page, "setAppearance");
  assert.deepEqual(appearance[0].options, { dark: true, color: "#080909" });
  assert.deepEqual(appearance.at(-1).options, { dark: false, color: "#fafaf7" });

  await page.fill("#idea-text", "An idea, saved without being asked to sign in");
  await page.click("#add-idea");
  await waitForSaved(page);
  await page.waitForTimeout(300);
  assert.equal(await page.isVisible("#account-prompt"), false, "the app does not prompt for profiles");
  assert.deepEqual(page.errors, []);
  await context.close();
});

test("the Android app keeps the screen on while it is open, with no permission to ask for, until turned off", async () => {
  const { context, page } = await openPhone({ native: true });
  assert.deepEqual(await nativeCalls(page, "keepScreenOn"), [{ name: "keepScreenOn", options: { enabled: true } }]);
  await page.click("#menu-button");
  assert.equal(await page.isVisible("#screen-select"), true);
  assert.equal(await page.inputValue("#screen-select"), "awake");
  await page.selectOption("#screen-select", "auto");
  assert.deepEqual((await nativeCalls(page, "keepScreenOn")).map((call) => call.options.enabled), [true, false]);
  await page.reload();
  await waitForSaved(page);
  assert.deepEqual(await nativeCalls(page, "keepScreenOn"), [{ name: "keepScreenOn", options: { enabled: false } }]);
  assert.deepEqual(page.errors, []);
  await context.close();
});

test("Android Back closes what is open, steps back through pages, then leaves the app after saving", async () => {
  const { context, page } = await openPhone({ native: true });
  const back = () => page.evaluate(() => window.__native.fire("backButton", { canGoBack: false }));

  await fromMenu(page, STAGE_ONE);
  await page.click("#next-stage");
  await fromMenu(page, "#overview-button");
  await page.click("#menu-button");
  await page.waitForSelector("body.drawer-open");
  await back();
  await page.waitForSelector("body:not(.drawer-open)");
  assert.equal(await page.textContent("#current-breadcrumb"), "PROJECT OVERVIEW", "Back first closes the menu");

  await back();
  assert.equal(await page.textContent("#current-breadcrumb"), "READER PROMISE");
  await page.locator(".question-card .expand-answer").first().click();
  await page.waitForSelector("#editor-dialog[open]");
  await back();
  await page.waitForSelector("#editor-dialog", { state: "hidden" });
  assert.equal(await page.textContent("#current-breadcrumb"), "READER PROMISE", "Back closes the editor first");

  await back();
  assert.equal(await page.textContent("#current-breadcrumb"), "STORY IDENTITY");
  await page.locator(".question-card textarea").first().fill("Typed right before leaving the app");
  await back();
  assert.equal(await page.textContent("#current-breadcrumb"), "IDEA INBOX");
  await page.click("#menu-button");
  await page.click("#drawer-login");
  await page.waitForSelector("#auth-dialog[open]");
  assert.match(await page.textContent("#auth-intro"), /stay on this device/);
  await back();
  await page.waitForSelector("#auth-dialog", { state: "hidden" });
  assert.deepEqual(await nativeCalls(page, "minimizeApp"), []);

  await page.fill("#idea-text", "Captured just before pressing Back");
  await page.click("#add-idea");
  await back();
  await page.waitForFunction(() => window.__native.calls.some((call) => call.name === "minimizeApp"));
  const [leave] = await nativeCalls(page, "minimizeApp");
  assert.equal(leave.options.status, "Saved on this device", "the work was saved before the app left");
  assert.deepEqual(page.errors, []);
  await context.close();
});

test("Android Back returns through the blueprint, the checks, and a question in progress", async () => {
  const { context, page } = await openPhone({ native: true });
  const back = () => page.evaluate(() => window.__native.fire("backButton", { canGoBack: false }));
  await fromMenu(page, "#blueprint-button");
  await page.locator("#blueprint-contents button", { hasText: "Writing and consistency rules" }).click();
  const blueprintScroll = await page.evaluate(() => window.scrollY);
  assert.ok(blueprintScroll > 0, "the contents lead down the page");
  await fromMenuInPlace(page, "#checks-button");
  await fromMenu(page, "#focus-button");
  await page.click("#focus-next");
  const progress = await page.textContent("#focus-progress");
  await fromMenu(page, "#overview-button");

  await back();
  assert.equal(await page.textContent("#current-breadcrumb"), "ONE QUESTION AT A TIME");
  assert.equal(await page.textContent("#focus-progress"), progress, "the round resumes at the same question");
  await back();
  assert.equal(await page.textContent("#current-breadcrumb"), "CONSISTENCY CHECKS");
  await back();
  assert.equal(await page.textContent("#current-breadcrumb"), "MASTER BLUEPRINT");
  assert.equal(await page.evaluate(() => window.scrollY), blueprintScroll, "the blueprint opens where it was being read");
  await back();
  assert.equal(await page.textContent("#current-breadcrumb"), "IDEA INBOX");
  assert.deepEqual(page.errors, []);
  await context.close();
});

test("Android saves the app's work at once when the system pauses it", async () => {
  const { context, page } = await openPhone({ native: true });
  await fromMenu(page, STAGE_ONE);
  const onPause = await msUntilStored(page, "Saved the moment Android paused the app", "pause");
  assert.ok(onPause !== null && onPause < 300, `stored ${onPause} ms after the pause`);
  await context.close();
});

test("Android exports through the system's save screen and prints the print view", async () => {
  const { context, page } = await openPhone({ native: true });
  await page.click("#menu-button");
  await page.fill("#project-title", "Phone Plan");
  await page.click(STAGE_ONE);
  await page.locator(".question-card textarea").first().fill("A premise typed on a phone.");

  await page.click("#menu-button");
  await page.click("#export-markdown");
  await page.waitForFunction(() => window.__native.calls.some((call) => call.name === "saveText"));
  const [saved] = await nativeCalls(page, "saveText");
  assert.equal(saved.options.fileName, "novel-writing-plan.md");
  assert.equal(saved.options.mimeType, "text/markdown");
  assert.ok(saved.options.text.startsWith("# Phone Plan\n"));
  assert.ok(saved.options.text.includes("A premise typed on a phone."));
  assert.ok(saved.options.text.includes("## Ready to Write Chapter One?"));
  assert.match(await toastText(page), /saved/);

  await page.click("#menu-button");
  assert.equal((await page.textContent("#export-pdf")).trim(), "↓  Print or save as PDF");
  await page.click("#export-pdf");
  await page.waitForFunction(() => window.__native.calls.some((call) => call.name === "print"));
  const [printed] = await nativeCalls(page, "print");
  assert.equal(printed.options.name, "Phone Plan — writing plan");
  assert.equal(printed.options.printing, true, "the print view is shown while printing");
  assert.ok(printed.options.view.includes("A premise typed on a phone."));
  await page.waitForFunction(() => !document.body.classList.contains("printing-plan"));
  assert.deepEqual(page.errors, []);
  await context.close();
});
