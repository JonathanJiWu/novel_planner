// Accounts without a server: the static build (the website and the Android app)
// with web/supabase-config.json pointing at a Supabase project, played here by
// tests/e2e/fake-supabase.mjs. Covers signing up and in, Google/GitHub sign-in,
// email links, syncing between devices, conflicts, privacy between accounts,
// expired sessions, offline use, and the Android app's browser sign-in.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { devices } from "playwright";
import { startFakeSupabase } from "./fake-supabase.mjs";
import {
  PASSWORD, addIdea, launchBrowser, nativeShim, signOut, startStaticServer, statusText, toastText, waitForSaved,
} from "./harness.mjs";

let server;
let browser;
let supabase;

before(async () => {
  server = await startStaticServer();
  browser = await launchBrowser();
  supabase = await startFakeSupabase({ providers: ["github", "google"] });
});

after(async () => {
  await browser?.close();
  await server?.stop();
  await supabase?.stop();
});

const { defaultBrowserType, ...PHONE } = devices["Pixel 7"];
const APP_CALLBACK = "io.github.jonathanjiwu.novelarchitect://login-callback";

/* A browser profile whose copy of the site is configured for the stand-in Supabase project. */
async function cloudContext(options = {}, { providers = "github,google" } = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, ...options });
  await context.route("**/supabase-config.json", (route) => route.fulfill({
    json: { supabase_url: supabase.url, supabase_anon_key: "test-publishable-key", oauth_providers: providers },
  }));
  return context;
}

async function open(context) {
  const page = await context.newPage();
  page.errors = [];
  page.on("pageerror", (error) => page.errors.push(error.message));
  await page.goto(server.app);
  await waitForSaved(page);
  return page;
}

async function submitAccount(page, button, email) {
  if (!(await page.isVisible("#auth-dialog[open]"))) await page.click("#login-button");
  await page.waitForSelector("#auth-dialog[open]");
  await page.fill("#auth-email", email);
  await page.fill("#auth-password", PASSWORD);
  await page.click(button);
  await page.waitForSelector("#auth-dialog", { state: "hidden" });
  await page.waitForSelector("#sign-out:not([hidden])");
  await waitForSaved(page);
}

const signUp = (page, email) => submitAccount(page, "#sign-up", email);
const signIn = (page, email) => submitAccount(page, "#sign-in", email);

/* A project record in this browser's IndexedDB ("guest", or "cloud:<user id>" for an account's copy). */
async function storedProject(page, ownerId) {
  return page.evaluate((ownerId) => new Promise((resolve) => {
    const request = indexedDB.open("novel-architect-auth", 1);
    request.onsuccess = () => {
      const read = request.result.transaction("projects").objectStore("projects").get(ownerId);
      read.onsuccess = () => {
        request.result.close();
        resolve(read.result || null);
      };
    };
  }), ownerId);
}

/* Play the phone's browser: from the authorize address to the link back into the app. */
async function approveInBrowser(url) {
  const toConsent = await fetch(url, { redirect: "manual" });
  const consent = await (await fetch(new URL(toConsent.headers.get("location"), supabase.url))).text();
  const approve = consent.match(/id="approve" href="([^"]+)"/)[1];
  const back = await fetch(new URL(approve, supabase.url), { redirect: "manual" });
  return back.headers.get("location");
}

async function nativeCalls(page, name) {
  return (await page.evaluate(() => window.__native.calls)).filter((call) => call.name === name);
}

test("an account keeps one project in sync across devices, starting with the work done before signing in", async () => {
  const deviceA = await cloudContext();
  const a = await open(deviceA);
  assert.equal(await statusText(a), "Saved in this browser", "planning starts without an account");
  await a.fill("#project-title", "Synced Novel");
  await addIdea(a, "An idea from before signing in");
  await waitForSaved(a);

  await a.click("#login-button");
  await a.waitForSelector("#auth-dialog[open]");
  assert.match(await a.textContent("#auth-intro"), /open it on any device/);
  assert.equal(await a.isVisible("#magic-link"), true);
  assert.equal(await a.isVisible('[data-provider="github"]'), true);
  assert.equal(await a.isVisible('[data-provider="google"]'), true);
  assert.equal(await a.isVisible('[data-provider="apple"]'), false, "only the configured providers are offered");
  await signUp(a, "sync@example.com");
  assert.equal(await statusText(a), "All changes saved");
  assert.equal(await a.inputValue("#project-title"), "Synced Novel");
  const saved = supabase.projectOf("sync@example.com");
  assert.equal(saved.title, "Synced Novel");
  assert.equal(saved.data.ideas[0].text, "An idea from before signing in");
  assert.equal(await storedProject(a, "guest"), null, "the browser's copy moved into the account");

  await a.reload();
  await waitForSaved(a);
  assert.equal(await a.isVisible("#sign-out"), true, "still signed in after a reload");
  assert.equal(await a.inputValue("#project-title"), "Synced Novel");

  const deviceB = await cloudContext();
  const b = await open(deviceB);
  assert.equal(await b.inputValue("#project-title"), "My Novel");
  await signIn(b, "sync@example.com");
  assert.equal(await b.inputValue("#project-title"), "Synced Novel", "another device opens the account's project");
  assert.equal(await b.locator(".idea-card").count(), 1);
  await b.click("#stage-nav .nav-item >> nth=1");
  await b.locator(".question-card textarea").first().fill("Written on the second device");
  await waitForSaved(b);

  // The first device is behind now: its next save is refused, and the writer chooses.
  await a.fill("#project-title", "Renamed on the first device");
  await a.waitForSelector("#sync-banner:not([hidden])");
  await a.click("#conflict-load");
  assert.equal(await a.inputValue("#project-title"), "Synced Novel");
  await a.click("#stage-nav .nav-item >> nth=1");
  assert.equal(await a.locator(".question-card textarea").first().inputValue(), "Written on the second device");
  await a.reload();
  await waitForSaved(a);
  assert.equal(await a.isVisible("#sync-banner"), false, "once resolved, the conflict does not come back");
  assert.deepEqual([...a.errors, ...b.errors], []);
  await deviceA.close();
  await deviceB.close();
});

test("each account sees only its own project, and signing out removes it from this device", async () => {
  const context = await cloudContext();
  const page = await open(context);
  await signUp(page, "first@example.com");
  await page.fill("#project-title", "First's novel");
  await waitForSaved(page);
  const firstCopy = `cloud:${supabase.users.get("first@example.com").id}`;
  assert.equal((await storedProject(page, firstCopy)).data.title, "First's novel", "kept on this device while signed in");

  await signOut(page);
  assert.equal(await page.inputValue("#project-title"), "My Novel");
  assert.equal(await storedProject(page, firstCopy), null, "signing out removes the account's copy");
  await signUp(page, "second@example.com");
  assert.equal(await page.inputValue("#project-title"), "My Novel", "another account starts with its own project");
  assert.equal(supabase.projectOf("first@example.com").title, "First's novel");
  assert.deepEqual(page.errors, []);
  await context.close();
});

test("signing in with GitHub returns to the planner signed in, bringing this browser's work", async () => {
  const context = await cloudContext();
  const page = await open(context);
  await page.fill("#project-title", "Planned before GitHub");
  await waitForSaved(page);
  await page.click("#login-button");
  await page.click('[data-provider="github"]');
  await page.waitForURL(/\/__provider\/github/);
  await page.click("#approve");
  await page.waitForSelector("#sign-out:not([hidden])");
  await waitForSaved(page);
  assert.ok(!page.url().includes("code="), "the sign-in code is removed from the address");
  assert.equal(await page.textContent("#account-email"), "github-reader@example.com");
  assert.equal(await page.inputValue("#project-title"), "Planned before GitHub");
  assert.equal(supabase.projectOf("github-reader@example.com").title, "Planned before GitHub");

  // A cancelled sign-in comes back with a message, and planning carries on.
  await signOut(page);
  await page.click("#login-button");
  await page.click('[data-provider="google"]');
  await page.waitForURL(/\/__provider\/google/);
  await page.click("#deny");
  await page.waitForSelector("#auth-dialog[open]");
  assert.equal(await page.textContent("#auth-message"), "Sign-in did not finish: The provider sign-in was cancelled");
  assert.ok(!/error/.test(page.url()), "the error is removed from the address");
  assert.equal(await statusText(page), "Saved in this browser");
  assert.deepEqual(page.errors, []);
  await context.close();
});

test("a sign-in link sent by email signs in on this browser", async () => {
  // Opened in another browser, the link explains where to open it instead of failing silently.
  const elsewhere = await cloudContext();
  const other = await open(elsewhere);
  await other.click("#login-button");
  await other.fill("#auth-email", "link@example.com");
  await other.click("#magic-link");
  await other.waitForFunction(() => /Sign-in link sent/.test(document.querySelector("#auth-message").textContent));
  const strayContext = await cloudContext();
  const stray = await strayContext.newPage();
  await stray.goto(supabase.lastLink("link@example.com", "magiclink"));
  await stray.waitForSelector("#auth-dialog[open]");
  assert.match(await stray.textContent("#auth-message"), /opened in a different browser/);
  assert.ok(!stray.url().includes("code="));
  await elsewhere.close();
  await strayContext.close();

  const context = await cloudContext();
  const page = await open(context);
  await page.click("#login-button");
  await page.fill("#auth-email", "link@example.com");
  await page.click("#magic-link");
  await page.waitForFunction(() => /Sign-in link sent/.test(document.querySelector("#auth-message").textContent));
  const link = supabase.lastLink("link@example.com", "magiclink");
  assert.ok(link, "a link was sent");
  await page.goto(link);
  await page.waitForSelector("#sign-out:not([hidden])");
  await waitForSaved(page);
  assert.equal(await page.textContent("#account-email"), "link@example.com");
  assert.ok(!page.url().includes("code="));
  await context.close();
});

test("with email confirmation on, a new account signs in from its confirmation link", async () => {
  supabase.autoconfirm = false;
  const context = await cloudContext();
  try {
    const page = await open(context);
    await page.click("#login-button");
    await page.fill("#auth-email", "confirm@example.com");
    await page.fill("#auth-password", PASSWORD);
    await page.click("#sign-up");
    await page.waitForFunction(() => /Check your email to confirm/.test(document.querySelector("#auth-message").textContent));
    await page.click("#sign-in");
    await page.waitForFunction(() => document.querySelector("#auth-message").classList.contains("error"));
    assert.match(await page.textContent("#auth-message"), /Email not confirmed/);
    await page.goto(supabase.lastLink("confirm@example.com", "signup"));
    await page.waitForSelector("#sign-out:not([hidden])");
    await waitForSaved(page);
    assert.equal(await page.textContent("#account-email"), "confirm@example.com");
  } finally {
    supabase.autoconfirm = true;
    await context.close();
  }
});

test("when the sign-in ends elsewhere, the work is kept and saving resumes after signing in again", async () => {
  const context = await cloudContext();
  const page = await open(context);
  await signUp(page, "ended@example.com");
  supabase.revoke("ended@example.com");
  await page.fill("#project-title", "Kept through a lost session");
  await page.waitForSelector("#auth-dialog[open]");
  assert.match(await page.textContent("#auth-message"), /session has expired/);
  assert.equal(await statusText(page), "Not saved — sign in again");
  await page.fill("#auth-email", "ended@example.com");
  await page.fill("#auth-password", PASSWORD);
  await page.click("#sign-in");
  await page.waitForSelector("#auth-dialog", { state: "hidden" });
  await waitForSaved(page);
  assert.equal(supabase.projectOf("ended@example.com").title, "Kept through a lost session");
  await context.close();
});

test("offline, a signed-in project opens from this device and syncs when the connection returns", async () => {
  const context = await cloudContext();
  const page = await open(context);
  await signUp(page, "offline@example.com");
  await page.fill("#project-title", "Written on a train");
  await waitForSaved(page);

  await context.route(`${supabase.url}/**`, (route) => route.abort("internetdisconnected"));
  await page.reload();
  assert.match(await toastText(page), /You're offline/);
  assert.equal(await statusText(page), "Offline — opened from this device");
  assert.equal(await page.inputValue("#project-title"), "Written on a train");
  await page.fill("#project-title", "Written on a train, still offline");
  await page.waitForFunction(() => document.querySelector("#save-state").textContent.includes("Offline — saved on this device"));

  await context.unroute(`${supabase.url}/**`);
  await waitForSaved(page);
  assert.equal(supabase.projectOf("offline@example.com").title, "Written on a train, still offline");
  await context.close();
});

test("in the Android app, Google sign-in goes through the browser and returns to the app by link", async () => {
  const context = await cloudContext({ ...PHONE });
  await context.addInitScript(nativeShim);
  const page = await open(context);
  assert.equal(await statusText(page), "Saved on this device");
  await page.fill("#idea-text", "Captured on the phone before signing in");
  await page.click("#add-idea");
  await waitForSaved(page);

  await page.click("#menu-button");
  assert.equal((await page.textContent("#drawer-login")).trim(), "Sign in", "real accounts, not on-device profiles");
  await page.click("#drawer-login");
  await page.waitForSelector("#auth-dialog[open]");
  await page.click('[data-provider="google"]');
  await page.waitForFunction(() => window.__native.calls.some((call) => call.name === "openExternal"));
  const [{ options }] = await nativeCalls(page, "openExternal");
  assert.ok(options.url.startsWith(`${supabase.url}/auth/v1/authorize?provider=google`));
  assert.ok(options.url.includes(`redirect_to=${encodeURIComponent(APP_CALLBACK)}`));
  assert.ok(options.url.includes("code_challenge="), "the app uses PKCE, so a link alone cannot sign anyone in");
  assert.match(await page.textContent("#auth-message"), /Finish signing in with Google in the browser/);

  const link = await approveInBrowser(options.url);
  assert.ok(link.startsWith(`${APP_CALLBACK}?code=`), link);
  await page.evaluate((url) => window.__native.fire("appUrlOpen", { url }), link);
  await page.waitForSelector("#drawer-sign-out:not([hidden])", { state: "attached" });
  await waitForSaved(page);
  assert.equal(await statusText(page), "All changes saved");
  const ideas = supabase.projectOf("google-reader@example.com").data.ideas.map((idea) => idea.text);
  assert.ok(ideas.includes("Captured on the phone before signing in"), "the phone's work moved into the account");
  assert.deepEqual(page.errors, []);
  await context.close();
});

test("in the Android app, a sign-in link that starts the app finishes signing in", async () => {
  const context = await cloudContext({ ...PHONE });
  await context.addInitScript(nativeShim);
  const page = await open(context);
  await page.click("#menu-button");
  await page.click("#drawer-login");
  await page.click('[data-provider="github"]');
  await page.waitForFunction(() => window.__native.calls.some((call) => call.name === "openExternal"));
  const [{ options }] = await nativeCalls(page, "openExternal");
  const link = await approveInBrowser(options.url);

  // Android stopped the app while the browser was open; the link starts it again.
  await context.addInitScript((url) => {
    window.__launchUrl = url;
  }, link);
  await page.reload();
  await page.waitForSelector("#drawer-sign-out:not([hidden])", { state: "attached" });
  await waitForSaved(page);
  await page.click("#menu-button");
  assert.equal(await page.textContent("#drawer-account-label"), "Signed in as github-reader@example.com");

  // Android keeps reporting that launch link; after signing out, it is not used again.
  await page.click("#drawer-sign-out");
  await page.waitForSelector("#drawer-sign-out[hidden]", { state: "attached" });
  await waitForSaved(page);
  assert.equal(await statusText(page), "Saved on this device");
  assert.equal(await page.isVisible("#auth-dialog"), false, "no error about an old sign-in code");
  assert.deepEqual(page.errors, []);
  await context.close();
});

test("with no providers in the config, the sign-in buttons follow what is turned on in Supabase", async () => {
  const context = await cloudContext({}, { providers: "" });
  try {
    supabase.providers = ["github"];
    const page = await open(context);
    await page.click("#login-button");
    await page.waitForSelector('[data-provider="github"]', { state: "visible" });
    assert.equal(await page.isVisible('[data-provider="google"]'), false);

    // Turning Google on in the dashboard needs no change to the site or the app.
    supabase.providers = ["github", "google"];
    await page.reload();
    await waitForSaved(page);
    await page.click("#login-button");
    await page.waitForSelector('[data-provider="google"]', { state: "visible" });
    assert.equal(await page.isVisible('[data-provider="github"]'), true);
    assert.deepEqual(page.errors, []);
  } finally {
    supabase.providers = ["github", "google"];
    await context.close();
  }
});

test("when Supabase's built-in email cannot reach an address, sign-up says so in plain words", async () => {
  supabase.autoconfirm = false;
  supabase.deliverableEmails = ["owner@example.com"];
  const context = await cloudContext();
  try {
    const page = await open(context);
    await page.click("#login-button");
    await page.fill("#auth-email", "reader@example.com");
    await page.fill("#auth-password", PASSWORD);
    await page.click("#sign-up");
    await page.waitForFunction(() => document.querySelector("#auth-message").classList.contains("error"));
    assert.equal(
      await page.textContent("#auth-message"),
      "This site can't send sign-up or sign-in emails to that address yet. Sign in with Google or GitHub, or keep planning without an account: your work stays saved in this browser.",
    );
    await page.click("#magic-link");
    await page.waitForFunction(() => /can't send sign-up or sign-in emails/.test(document.querySelector("#auth-message").textContent));
    assert.equal(await statusText(page), "Saved in this browser", "planning carries on without an account");
  } finally {
    supabase.autoconfirm = true;
    supabase.deliverableEmails = null;
    await context.close();
  }
});
