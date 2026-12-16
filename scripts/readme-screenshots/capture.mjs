// Regenerate the README screenshots in docs/images/ from the static build, showing an
// original sample novel ("The Salt Archive", see sample-novel.mjs). The copy the test
// harness serves has accounts turned off, so nothing reaches the live Supabase project.
//
// Run after visible changes to the app:  npm run screenshots
// Needs Playwright's Chromium (as for the browser tests) and Python with Pillow, which
// comes with requirements.txt; set PYTHON if your interpreter is not python3.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, devices } from "playwright";
import { PYTHON, ROOT, startStaticServer, waitForSaved } from "../../tests/e2e/harness.mjs";
import { JUDGMENTS, sampleProject } from "./sample-novel.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(ROOT, "docs", "images");
const QUESTIONS = JSON.parse(readFileSync(path.join(ROOT, "web", "questions.json"), "utf8"));
const DESKTOP = { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 };
// A Pixel 7 layout at pixel ratio 2: the README shows phones about 300 px wide, so the real
// 2.625 adds nothing there, and this setting gives identical pictures run after run.
const PHONE = { ...devices["Pixel 7"], deviceScaleFactor: 2 };
const SPOKEN = "Every chapter brings one object back from the sea and one truth about Mara. "
  + "It opens slow and salt-stung, then tightens into a race against the vote";

/* Store the sample as this browser's saved work (with real check fingerprints), then load it. */
async function seed(page, options) {
  const record = sampleProject({ questions: QUESTIONS, ...options });
  await page.evaluate(async ({ record, judgments }) => {
    const blueprint = await (await fetch("blueprint.json")).json();
    for (const check of blueprint.checks) {
      if (judgments[check.id]) {
        record.consistency[check.id] = { ...judgments[check.id], basis: window.PlannerLogic.checkBasis(check, record.answers) };
      }
    }
    await new Promise((resolve, reject) => {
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
    });
    localStorage.setItem("novel-architect-theme", record.theme);
    // Keep the optional sign-in suggestion out of the pictures.
    localStorage.setItem("novel-architect-signin-prompt-dismissed", String(Date.now()));
  }, { record, judgments: JUDGMENTS });
  await page.reload();
  await waitForSaved(page);
}

/* Page-coordinate box from the top of `top` to the bottom of `bottom`, padded. */
async function region(page, top, bottom, pad, padBottom = pad) {
  const box = (selector) => page.locator(selector).first().evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return { x: rect.left + window.scrollX, y: rect.top + window.scrollY, width: rect.width, height: rect.height };
  });
  const a = await box(top);
  const b = await box(bottom);
  const x = Math.min(a.x, b.x) - pad;
  const right = Math.max(a.x + a.width, b.x + b.width) + pad;
  return { x, y: a.y - pad, width: right - x, height: b.y + b.height + padBottom - (a.y - pad) };
}

async function capture(raw) {
  const server = await startStaticServer();
  const browser = await chromium.launch();
  const errors = [];
  const open = async (contextOptions, theme, options = {}) => {
    const context = await browser.newContext(contextOptions);
    // No transitions or animations from the first paint: the page starts in the dark theme
    // and fades to the saved one, and a fade caught midway changes the pictures.
    await context.addInitScript(() => {
      const still = () => {
        const style = document.createElement("style");
        style.textContent = "*, *::before, *::after { transition: none !important; animation: none !important; }";
        document.documentElement.append(style);
      };
      // Init scripts run before the page's <html> element exists.
      if (document.documentElement) still();
      else new MutationObserver((_, observer) => {
        if (!document.documentElement) return;
        observer.disconnect();
        still();
      }).observe(document, { childList: true });
    });
    const page = await context.newPage();
    page.on("pageerror", (error) => errors.push(`${theme}: ${error.message}`));
    await page.goto(server.app);
    await waitForSaved(page);
    await seed(page, { theme, ...options });
    return { context, page };
  };
  const shoot = (page, name) => page.screenshot({ path: path.join(raw, name), animations: "disabled" });
  const rest = (page) => page.mouse.move(5, 795); // no hover highlight
  const crop = async (page, name, top, bottom, pad, padBottom) => {
    await rest(page);
    const clip = await region(page, top, bottom, pad, padBottom);
    await page.screenshot({ path: path.join(raw, name), clip, fullPage: true, animations: "disabled" });
  };
  try {
    {
      const { context, page } = await open(DESKTOP, "light");
      await page.click("#blueprint-button");
      await page.evaluate(() => window.scrollTo(0, 0));
      await rest(page);
      await shoot(page, "hero-desk.png");
      await crop(page, "crop-blueprint.png", "#blueprint-page", "#blueprint-snapshot .snapshot-row:nth-child(3)", 28);

      await page.click("#stage-nav .nav-item >> nth=0");
      await crop(page, "crop-ideas.png", "#idea-shelf-heading", "#idea-list .idea-card:nth-child(5)", 28, 5);

      await page.click("#stage-nav .nav-item >> nth=3");
      const panel = '#question-list .question-card[data-question-id="point_of_view"] details.alternatives';
      await page.locator(`${panel} > summary`).click();
      await crop(page, "crop-alternatives.png", panel, `${panel} .alternative:not(.current-choice)`, 12, 10);

      await page.click("#checks-button");
      await page.locator("#check-list .check-card", { hasText: "inciting pressure" }).evaluate((card) => card.setAttribute("data-shot", "tension"));
      await crop(page, "crop-check.png", '[data-shot="tension"]', '[data-shot="tension"]', 12);
      await context.close();
    }
    {
      const { context, page } = await open(DESKTOP, "dark");
      await page.click("#blueprint-button");
      await page.evaluate(() => window.scrollTo(0, 0));
      await rest(page);
      await shoot(page, "hero-desk-dark.png");
      await context.close();
    }
    // One question at a time, with "Narrative promise" left open, and the full-screen editor.
    for (const theme of ["dark", "paper"]) {
      const { context, page } = await open(PHONE, theme, { omit: ["reading_experience"] });
      await page.click("#menu-button");
      await page.click("#focus-button");
      await page.waitForSelector("#focus-card .question-card");
      await page.locator("#focus-progress").evaluate((element) => {
        window.scrollTo({ top: element.getBoundingClientRect().top + window.scrollY - 16, behavior: "instant" });
      });
      await page.waitForTimeout(250);
      await shoot(page, `phone-${theme}-focus.png`);
      await page.locator("#focus-card .voice-answer").first().click();
      await page.waitForSelector("#editor-dialog[open]");
      await page.locator("#editor-text").pressSequentially(SPOKEN, { delay: 0 });
      await page.waitForTimeout(400);
      await shoot(page, `phone-${theme}-editor.png`);
      await context.close();
    }
    // The three looks, shown on the Master Blueprint. (Pages with a text box don't work here:
    // in Parchment, Chromium draws text-box text a pixel higher or lower from run to run.)
    for (const theme of ["dark", "light", "paper"]) {
      const { context, page } = await open(PHONE, theme);
      await page.click("#menu-button");
      await page.click("#blueprint-button");
      await page.evaluate(() => window.scrollTo(0, 0));
      await shoot(page, `phone-${theme}-blueprint.png`);
      await context.close();
    }
  } finally {
    await browser.close();
    await server.stop();
  }
  if (errors.length) throw new Error(`The app reported errors while capturing:\n${errors.join("\n")}`);
}

const STYLE = `
  * { box-sizing: border-box; margin: 0; }
  html, body { background: transparent; }
  body { font-family: Inter, "Segoe UI", Roboto, Arial, sans-serif; }
  img { display: block; }
  #shot { display: inline-block; }
  .stage { position: relative; width: 1240px; height: 790px; border-radius: 28px; overflow: hidden; }
  .stage.light { background: linear-gradient(160deg, #f1f4ee 0%, #dfe7da 100%); }
  .stage.dark { background: linear-gradient(160deg, #1d231c 0%, #0f130f 100%); box-shadow: inset 0 0 0 1px rgba(255, 255, 255, .06); }
  .window { position: absolute; left: 56px; top: 56px; width: 940px; border-radius: 12px; overflow: hidden;
    box-shadow: 0 22px 50px rgba(20, 30, 20, .22), 0 3px 10px rgba(20, 30, 20, .10), 0 0 0 1px rgba(20, 30, 20, .10); }
  .dark .window { box-shadow: 0 22px 50px rgba(0, 0, 0, .55), 0 0 0 1px rgba(255, 255, 255, .10); }
  .bar { height: 38px; display: flex; align-items: center; gap: 8px; padding: 0 14px; background: #eef0ec; border-bottom: 1px solid #dfe2dc; }
  .dark .bar { background: #1b1f1b; border-bottom-color: #2a2f2a; }
  .dot { width: 12px; height: 12px; border-radius: 50%; background: #cfd3cb; }
  .dark .dot { background: #3a403a; }
  .url { margin-left: 18px; flex: 0 1 420px; height: 24px; border-radius: 12px; background: #fff; color: #6b7168;
    font-size: 12.5px; display: flex; align-items: center; padding: 0 12px; border: 1px solid #e1e4dd; }
  .dark .url { background: #111411; color: #8d948b; border-color: #2a2f2a; }
  .phone { background: #0b0c0b; padding: 10px; border-radius: 46px; border: 1px solid #2c302c; }
  .phone img { border-radius: 36px; }
  .stage .phone { position: absolute; right: 56px; bottom: 44px; box-shadow: 0 20px 44px rgba(0, 0, 0, .30); }
  #shot.phones { padding: 8px; display: inline-flex; gap: 44px; align-items: flex-start; }
  .framed { padding: 2px; }
  .card { position: relative; border-radius: 16px; overflow: hidden; background: #fafaf7; border: 1px solid #dde1da; }
  .card.fade::after { content: ""; position: absolute; left: 0; right: 0; bottom: 0; height: 30%;
    background: linear-gradient(to bottom, rgba(250, 250, 247, 0), #fafaf7 92%); }
`;

const hero = (theme, desk, phone) => `
  <div id="shot"><div class="stage ${theme}">
    <div class="window">
      <div class="bar"><span class="dot"></span><span class="dot"></span><span class="dot"></span><span class="url">jonathanjiwu.github.io/novel_planner</span></div>
      <img src="${desk}" style="width:940px;">
    </div>
    <div class="phone"><img src="${phone}" style="width:272px;"></div>
  </div></div>`;

/* Each README image as a small page around the raw screenshots; widths are the crops' CSS widths. */
const IMAGES = {
  "hero-light.png": hero("light", "hero-desk.png", "phone-dark-focus.png"),
  "hero-dark.png": hero("dark", "hero-desk-dark.png", "phone-paper-focus.png"),
  "one-question.png": `<div id="shot" class="phones">
      <div class="phone"><img src="phone-dark-focus.png" style="width:300px;"></div>
      <div class="phone"><img src="phone-dark-editor.png" style="width:300px;"></div></div>`,
  "themes.png": `<div id="shot" class="phones" style="gap:40px;">
      <div class="phone"><img src="phone-dark-blueprint.png" style="width:262px;"></div>
      <div class="phone"><img src="phone-light-blueprint.png" style="width:262px;"></div>
      <div class="phone"><img src="phone-paper-blueprint.png" style="width:262px;"></div></div>`,
  "ideas.png": `<div id="shot" class="framed"><div class="card"><img src="crop-ideas.png" data-crop></div></div>`,
  "blueprint.png": `<div id="shot" class="framed"><div class="card fade"><img src="crop-blueprint.png" data-crop></div></div>`,
  "alternatives.png": `<div id="shot" class="framed"><div class="card" style="background:#fff;"><img src="crop-alternatives.png" data-crop></div></div>`,
  "checks.png": `<div id="shot" class="framed"><div class="card"><img src="crop-check.png" data-crop></div></div>`,
};

async function compose(raw) {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ deviceScaleFactor: 2, viewport: { width: 1400, height: 1000 } });
    for (const [name, body] of Object.entries(IMAGES)) {
      const file = path.join(raw, `compose-${name}.html`);
      writeFileSync(file, `<!doctype html><meta charset="utf-8"><style>${STYLE}</style>${body}`);
      await page.goto(`file://${file}`);
      await page.waitForFunction(() => [...document.images].every((image) => image.complete && image.naturalWidth > 0));
      // Crops were taken at 2x: show them at their CSS size, pixel for pixel.
      await page.evaluate(() => document.querySelectorAll("img[data-crop]").forEach((image) => {
        image.style.width = `${image.naturalWidth / 2}px`;
      }));
      await page.locator("#shot").screenshot({ path: path.join(OUT, name), omitBackground: true });
      console.log(`docs/images/${name}`);
    }
  } finally {
    await browser.close();
  }
}

const raw = mkdtempSync(path.join(os.tmpdir(), "novel-readme-"));
try {
  await capture(raw);
  await compose(raw);
} finally {
  rmSync(raw, { recursive: true, force: true });
}
const compressed = spawnSync(PYTHON, [path.join(HERE, "compress.py"), ...Object.keys(IMAGES).map((name) => path.join(OUT, name))], { stdio: "inherit" });
if (compressed.status !== 0) {
  throw new Error(`Compressing the images failed (${PYTHON} ${path.join(HERE, "compress.py")}); is Pillow installed?`);
}
