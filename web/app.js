"use strict";

/*
 * Novel Architect browser application.
 *
 * Storage modes (chosen from GET /api/config):
 *   local     web_app.py: one project in a JSON file, no accounts
 *   builtin   app.py with its own accounts (SQLite)
 *   supabase  app.py with Supabase Auth and Postgres
 *   indexeddb static hosting (GitHub Pages) and the Android app: profiles and
 *             projects stay in this browser (or on the device)
 *   cloud     static hosting and the Android app with web/supabase-config.json
 *             filled in: Supabase accounts (email, magic link, Google, GitHub, …)
 *             and projects synced through Supabase, with no server of our own
 *
 * Signing in is optional in every mode: visitors plan right away with their
 * project kept in this browser, and sign-in is offered as they work.
 */

const Logic = window.PlannerLogic;
const { LIMITS } = Logic;

const SUPABASE_SDK = Object.freeze({
  src: "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.118.0/dist/umd/supabase.js",
  integrity: "sha384-TcHRA3zBbn+Lexh5n+Oil4guNPOS3rjNDpGRAN46u/s/mB2IZ50ceC6TYDU2yvgK",
});
// The same library shipped with the site, for accounts without a server (web/vendor/README.md).
const SUPABASE_LOCAL_SDK = Object.freeze({ src: "./vendor/supabase.js" });
const CLOUD_CONFIG_URL = "./supabase-config.json";
// Where Supabase sends the Android app back after signing in in the browser (AndroidManifest.xml).
const NATIVE_AUTH_CALLBACK = "io.github.jonathanjiwu.novelarchitect://login-callback";
// The copy of a signed-in account's project kept on this device (IndexedDB "projects").
const CLOUD_COPY_PREFIX = "cloud:";
const STORAGE_KEYS = Object.freeze({
  promptDismissed: "novel-architect-signin-prompt-dismissed",
  token: "novel-architect-auth-token",
  staticEmail: "novel-architect-auth-email",
  legacyProject: "novel-architect-project",
  migratedProject: "novel-architect-project-migrated",
  theme: "novel-architect-theme",
  handledSignInCode: "novel-architect-handled-sign-in-code",
  textSize: "novel-architect-text-size",
});
// Text size is a preference of this device (styles.css scales every font size from it).
const TEXT_SIZES = Object.freeze(["standard", "large", "xlarge"]);
const AUTH_COPY = Object.freeze({
  account: "Sign in or create an account to keep your project with your account and open it on any device. "
    + "Anything you wrote before signing in comes with you.",
  indexeddb: "Profiles keep separate projects for different people using this browser. This public demo has no server: "
    + "profiles and projects stay in this browser only, don't sync to other devices, and are deleted if this site's data "
    + "is cleared, so export your plan regularly. Anything you wrote before signing in comes with you.",
  native: "Profiles keep separate projects for different people who use this device. Profiles and projects stay on this "
    + "device: they don't sync anywhere and are removed if the app is uninstalled or its data is cleared, so export your "
    + "plan regularly. Anything you wrote before choosing a profile comes with you.",
});
const PROMPT_COPY = Object.freeze({
  account: "Your work is saved in this browser. Sign in or create an account to keep it with your account and open it on any device.",
  indexeddb: "Your work is saved in this browser. If other people use this browser, create a profile to keep your project "
    + "separate. This demo has no server, so profiles stay on this device.",
});
const PROMPT_DISMISS_DAYS = 14;
const GUEST_OWNER = "guest";
const SAVE_DELAY = 400;
const MAX_RETRY_DELAY = 30000;
const THEME_COLORS = Object.freeze({ dark: "#080909", light: "#fafaf7", paper: "#e6d0a5" });
const HISTORY_LIMIT = 50;
const DRAFT_DATABASE = "novel-architect-drafts";

/*
 * The Android app (Capacitor) runs this same page from files packaged inside
 * the app, with no server. Its native features are reached through
 * window.Capacitor.Plugins: App (back button, lifecycle) and NovelArchitect
 * (saving files, printing, and system bar colors; see
 * android/app/src/main/java/io/github/jonathanjiwu/novelarchitect/NovelArchitectPlugin.java).
 */
const Native = (() => {
  const capacitor = window.Capacitor;
  const isNative = Boolean(capacitor && typeof capacitor.isNativePlatform === "function" && capacitor.isNativePlatform());
  const plugin = (name) => (isNative && capacitor.Plugins && capacitor.Plugins[name]) || null;
  return Object.freeze({ isNative, app: plugin("App"), shell: plugin("NovelArchitect") });
})();
const HERE = Native.isNative ? "this device" : "this browser";
// Phones and touch-first screens use the phone layout (styles.css uses the same query).
const phoneLayout = window.matchMedia("(max-width: 780px), (pointer: coarse)");
// Writing fields grow with their text through CSS where supported (see styles.css).
const AUTO_SIZING = Boolean(window.CSS && typeof window.CSS.supports === "function" && window.CSS.supports("field-sizing", "content"));

const state = Logic.emptyProject();
let questionBank = [];
let stages = [];
let activeStage = -1;
let appLoaded = false;
let toastTimer;
const pageHistory = []; // pages to return to with Back: { page, scrollTop }
let returningToPage = false;

const session = {
  mode: "local",
  target: "local",
  token: "",
  user: null,
  supabase: null,
  staticUser: null,
  authRedirectUrl: "",
};
const sync = {
  dirty: false,
  editVersion: 0,
  inFlight: null,
  timer: null,
  retryDelay: 0,
  blocked: null, // null | { kind: "invalid" | "conflict" | "auth", message }
  pendingConflict: null,
};

const $ = (selector) => document.querySelector(selector);

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function readStorage(key) {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key, value) {
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
  } catch {
    // Storage can be unavailable (private browsing, blocked site data).
  }
}

function newId() {
  if (window.crypto && typeof window.crypto.randomUUID === "function") return window.crypto.randomUUID();
  return `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]);
}

function toast(message) {
  const element = $("#toast");
  element.textContent = message;
  element.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => element.classList.remove("show"), 3200);
}

function setStatus(message, tone = "ok") {
  const status = $("#save-state");
  status.replaceChildren();
  const dot = document.createElement("span");
  dot.className = "save-dot";
  status.append(dot, document.createTextNode(` ${message}`));
  status.classList.toggle("error", tone === "error");
  status.classList.toggle("pending", tone === "pending");
}

function savedLabel() {
  if (!["guest", "profile", "memory"].includes(session.target)) return "All changes saved";
  return Native.isNative ? "Saved on this device" : "Saved in this browser";
}

/* Accounts through Supabase: with our server ("supabase") or straight from this page ("cloud"). */
function usesSupabase() {
  return session.mode === "supabase" || session.mode === "cloud";
}

/* Projects kept by this page itself rather than by a Novel Architect server. */
function serverless() {
  return session.mode === "indexeddb" || session.mode === "cloud";
}

function plural(count, noun) {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

/* Fallback for engines without CSS field-sizing: grow a writing field to fit its text. */
function fitTextarea(textarea) {
  if (AUTO_SIZING || !textarea || !textarea.isConnected) return;
  const scrollTop = window.scrollY;
  textarea.style.height = "auto";
  textarea.style.height = `${textarea.scrollHeight + 2}px`;
  if (window.scrollY !== scrollTop) window.scrollTo(0, scrollTop);
}

function option(value, label) {
  const element = document.createElement("option");
  element.value = value;
  element.textContent = label;
  return element;
}

async function responseDetail(response, fallback) {
  try {
    const body = await response.json();
    return body.detail || body.error || fallback;
  } catch {
    return fallback;
  }
}

function apiFetch(url, options = {}) {
  const headers = new Headers(options.headers || {});
  if (session.token) headers.set("Authorization", `Bearer ${session.token}`);
  return fetch(url, { ...options, headers, cache: "no-store" });
}

// ---------------------------------------------------------------------------
// Project state
// ---------------------------------------------------------------------------

function replaceProject(project) {
  const fresh = Logic.emptyProject();
  Object.keys(state).forEach((key) => delete state[key]);
  Object.assign(state, fresh, project || {});
  state.answers = state.answers || {};
  state.question_states = state.question_states || {};
  state.ideas = state.ideas || [];
  state.materials = state.materials || [];
  state.revision = Number.isInteger(state.revision) ? state.revision : 0;
  if (!Logic.THEMES.includes(state.theme)) state.theme = "dark";
}

function projectPayload() {
  return {
    title: state.title,
    answers: state.answers,
    question_states: state.question_states,
    ideas: state.ideas,
    materials: state.materials,
    theme: state.theme,
    revision: state.revision,
  };
}

function questionById(questionId) {
  return questionBank.find((question) => question.question_id === questionId);
}

function questionsForStage(stageTitle) {
  return questionBank.filter((question) => question.section === stageTitle);
}

// ---------------------------------------------------------------------------
// Saving
// ---------------------------------------------------------------------------

function markDirty() {
  sync.dirty = true;
  sync.editVersion += 1;
  if (sync.blocked && sync.blocked.kind === "invalid") sync.blocked = null;
  if (sync.blocked) return; // waiting for the author to resolve a conflict or log in again
  setStatus("Unsaved changes", "pending");
  scheduleSave(SAVE_DELAY);
}

function scheduleSave(delay) {
  clearTimeout(sync.timer);
  sync.timer = setTimeout(() => { saveProject(); }, delay);
}

function hasUnsavedWork() {
  return sync.dirty || Boolean(sync.inFlight);
}

async function persist(payload) {
  if (session.target === "guest" || session.target === "profile") {
    const owner = session.target === "guest" ? GUEST_OWNER : session.staticUser.id;
    try {
      return { ok: true, project: await saveBrowserProject(owner, payload) };
    } catch (error) {
      if (error && error.conflict) return { ok: false, status: 409, project: error.current };
      return { ok: false, status: 0, detail: "This browser could not store the project." };
    }
  }
  if (session.mode === "cloud") return persistCloud(payload);
  let response;
  try {
    response = await apiFetch("/api/project", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  } catch {
    return { ok: false, status: 0, detail: "The server could not be reached." };
  }
  if (response.ok) {
    try {
      return { ok: true, project: await response.json() };
    } catch {
      return { ok: false, status: 0, detail: "The server sent an unexpected response." };
    }
  }
  let body = {};
  try {
    body = await response.json();
  } catch {
    body = {};
  }
  return { ok: false, status: response.status, detail: body.detail || body.error, project: body.project };
}

/*
 * Save the project if it has unsaved changes. Resolves true once everything
 * the author typed so far is stored. Saves never overlap, and each one carries
 * the revision it was based on so the server can refuse a stale overwrite.
 */
async function saveProject({ force = false } = {}) {
  clearTimeout(sync.timer);
  // Wait for any save in progress, including one that chains another save.
  while (sync.inFlight) await sync.inFlight;
  if (!sync.dirty) return true;
  if (sync.blocked && !force) return false;
  if (force) sync.blocked = null;

  const problem = Logic.validationError(state);
  if (problem) return blockSaving("invalid", problem);
  const payload = projectPayload();
  const body = JSON.stringify(payload);
  if (Logic.utf8Length(body) > LIMITS.requestBytes) {
    return blockSaving("invalid", "The project is larger than 2 MB, so the latest change was not saved. Remove or shorten some imported material.");
  }

  const version = sync.editVersion;
  const draftValues = snapshotDraftValues();
  setStatus("Saving…", "pending");
  sync.inFlight = persist(payload);
  let result;
  try {
    result = await sync.inFlight;
  } finally {
    sync.inFlight = null;
  }

  if (result.ok) {
    state.revision = result.project.revision;
    state.saved_at = result.project.saved_at;
    sync.retryDelay = 0;
    settleDrafts(draftValues, state.revision);
    if (sync.editVersion === version) {
      sync.dirty = false;
      setStatus(savedLabel());
      renderProgress();
      maybeOfferSignIn();
      return true;
    }
    // More edits arrived while saving; store them too.
    return saveProject();
  }
  if (result.status === 409) {
    showConflict(result.project);
    return false;
  }
  if (result.status === 401) {
    sessionExpired();
    return false;
  }
  if (result.status === 400 || result.status === 413 || result.status === 422) {
    return blockSaving("invalid", result.detail || "The project could not be saved.");
  }
  // Network failure or temporary server problem: retry with backoff.
  sync.retryDelay = Math.min(MAX_RETRY_DELAY, sync.retryDelay ? sync.retryDelay * 2 : 1000);
  if (session.mode === "cloud" && result.status === 0 && result.keptOnDevice) {
    // The project is already stored on this device; it syncs when the account is reachable.
    setStatus("Offline — saved on this device", "pending");
  } else {
    setStatus(`Not saved yet — retrying in ${Math.round(sync.retryDelay / 1000)}s`, "error");
  }
  scheduleSave(sync.retryDelay);
  return false;
}

/* The account's sign-in ended (expired, or signed out elsewhere): keep the work and ask to sign in again. */
function sessionExpired() {
  session.target = "expired";
  session.token = "";
  writeStorage(STORAGE_KEYS.token, null);
  sync.blocked = { kind: "auth", message: "Session expired" };
  setStatus("Not saved — sign in again", "error");
  renderAccountControls();
  showAuthPage(
    `Your session has expired. Sign in again to keep saving to your account, or continue without signing in to keep your changes ${Native.isNative ? "on this device" : "in this browser"}.`,
    { error: true, reason: "expired" },
  );
}

/* Save now instead of after the usual short pause: on page changes and when the app goes to the background. */
function flushPendingSave() {
  if (!appLoaded || sync.blocked) return Promise.resolve(false);
  if (!sync.dirty && !sync.inFlight) return Promise.resolve(true);
  return saveProject();
}

// ---------------------------------------------------------------------------
// Accounts without a server ("cloud"): the project row is read and written
// through two database functions (supabase_schema.sql) that run as the
// signed-in person, so Row Level Security keeps every account to its own row.
// A copy is also kept on this device, so the project opens and keeps saving
// offline and syncs when the account is reachable again.
// ---------------------------------------------------------------------------

function cloudStatus(error, status) {
  const code = String((error && error.code) || "");
  const message = String((error && error.message) || "");
  if (status === 401 || code.startsWith("PGRST30") || /jwt/i.test(message)) return 401;
  if (code === "42501") return status === 403 ? 403 : 401;
  if (["22023", "22P02", "54000"].includes(code)) return 400;
  if (!status) return 0;
  return status;
}

/* A projects row (owner_id, title, data, revision, updated_at) as the page's project. */
function cloudProject(row) {
  if (!row || typeof row !== "object") return null;
  const data = row.data && typeof row.data === "object" ? row.data : {};
  return { ...data, title: data.title || row.title, revision: Number(row.revision) || 1, saved_at: row.updated_at || null };
}

async function cloudLoadProject() {
  let result;
  try {
    result = await session.supabase.rpc("load_my_project");
  } catch (error) {
    throw Object.assign(new Error("The account could not be reached."), { status: 0 });
  }
  if (result.error) {
    throw Object.assign(new Error(result.error.message), { status: cloudStatus(result.error, result.status) });
  }
  return cloudProject(result.data) || Logic.emptyProject();
}

async function cloudSaveProject(payload) {
  const title = Logic.normalizeTitle(payload.title);
  const data = { ...payload, title };
  delete data.revision;
  delete data.saved_at;
  let result;
  try {
    result = await session.supabase.rpc("save_my_project", {
      expected_revision: Number.isInteger(payload.revision) ? payload.revision : 0,
      new_title: title,
      new_data: data,
    });
  } catch (error) {
    return { ok: false, status: 0, detail: "The account could not be reached." };
  }
  if (result.error) {
    const status = cloudStatus(result.error, result.status);
    return { ok: false, status, detail: status === 400 ? result.error.message : "The project could not be saved." };
  }
  const body = result.data || {};
  if (body.ok) return { ok: true, project: cloudProject(body.project) };
  return { ok: false, status: 409, project: cloudProject(body.project) || Logic.emptyProject() };
}

function cloudCopyOwner() {
  return session.user && session.user.id ? `${CLOUD_COPY_PREFIX}${session.user.id}` : null;
}

async function readCloudCopy() {
  const ownerId = cloudCopyOwner();
  if (!ownerId) return null;
  const record = await withStaticDatabase((database) => staticDatabaseRequest(database, "projects", "readonly", (store) => store.get(ownerId)));
  if (!record) return null;
  return { project: { ...record.data, revision: record.revision || 0, saved_at: record.updatedAt || null }, unsynced: Boolean(record.unsynced) };
}

/* Keep the account's project on this device; `unsynced` marks changes the account does not have yet. */
async function writeCloudCopy(project, unsynced) {
  const ownerId = cloudCopyOwner();
  if (!ownerId || !project) return false;
  const data = { ...project };
  const revision = Number.isInteger(data.revision) ? data.revision : 0;
  delete data.revision;
  delete data.saved_at;
  const record = { ownerId, email: (session.user && session.user.email) || null, data, revision, unsynced, updatedAt: project.saved_at || new Date().toISOString() };
  try {
    await withStaticDatabase((database) => staticDatabaseRequest(database, "projects", "readwrite", (store) => store.put(record)));
    return true;
  } catch (error) {
    console.error(error);
    return false;
  }
}

async function persistCloud(payload) {
  const keptOnDevice = await writeCloudCopy(payload, true);
  const result = await cloudSaveProject(payload);
  if (result.ok) await writeCloudCopy(result.project, false);
  return { ...result, keptOnDevice };
}

/*
 * The account's project to open: the account's own copy, unless this device has
 * changes the account doesn't have yet. Returns { project, newer, offline }:
 * `newer` is the account's copy when it moved on while this device also changed
 * (the writer chooses which to keep); `offline` when only the device copy is available.
 */
async function openCloudProject() {
  let local = null;
  try {
    local = await readCloudCopy();
  } catch (error) {
    console.error(error);
  }
  let remote;
  try {
    remote = await cloudLoadProject();
  } catch (error) {
    if (error.status === 401 || !local) throw error;
    return { project: local.project, unsynced: local.unsynced, offline: true };
  }
  if (local && local.unsynced && local.project.revision === (remote.revision || 0)) {
    return { project: local.project, unsynced: true };
  }
  if (local && local.unsynced) return { project: local.project, unsynced: true, newer: remote };
  await writeCloudCopy(remote, false);
  return { project: remote, unsynced: false };
}

/* The signed-in user Supabase stored on this device, for opening the account's copy offline. */
function storedSupabaseUser() {
  try {
    for (let index = 0; index < window.localStorage.length; index += 1) {
      const key = window.localStorage.key(index);
      if (!/^sb-.+-auth-token$/.test(key)) continue;
      const stored = JSON.parse(window.localStorage.getItem(key) || "null");
      const user = stored && (stored.user || (stored.currentSession && stored.currentSession.user));
      if (user && user.id) return { id: user.id, email: user.email || "" };
    }
  } catch {
    // Unreadable storage: treat as signed out.
  }
  return null;
}

function blockSaving(kind, message) {
  sync.blocked = { kind, message };
  setStatus("Not saved — see message", "error");
  toast(message);
  return false;
}

function showConflict(serverProject) {
  sync.blocked = { kind: "conflict", message: "Conflict" };
  sync.pendingConflict = serverProject || Logic.emptyProject();
  const saved = sync.pendingConflict.saved_at ? ` (saved ${new Date(sync.pendingConflict.saved_at).toLocaleString()})` : "";
  $("#sync-banner-text").textContent =
    `This project was changed in another window or on another device${saved}. `
    + "Your latest edits in this window are not saved yet. Load the saved version to discard them, "
    + "or keep your version to replace the other changes.";
  $("#sync-banner").hidden = false;
  setStatus("Not saved — resolve the conflict", "error");
}

function resolveConflict(keepMine) {
  const serverProject = sync.pendingConflict || Logic.emptyProject();
  sync.pendingConflict = null;
  sync.blocked = null;
  $("#sync-banner").hidden = true;
  if (keepMine) {
    state.revision = serverProject.revision || 0;
    sync.dirty = true;
    saveProject({ force: true });
    return;
  }
  replaceProject(serverProject);
  sync.dirty = false;
  discardDrafts();
  // The device copy now matches the account again (accounts without a server).
  if (session.mode === "cloud" && isSignedIn()) writeCloudCopy(serverProject, false);
  renderAll();
  setStatus(savedLabel());
  toast("Loaded the saved version of the project.");
}

// ---------------------------------------------------------------------------
// Draft journal. Each keystroke in a writing field (an answer, the project
// name, an idea, the capture box) is stored at once, field by field, in a
// small IndexedDB database of its own; the full project save follows a moment
// later. If the app is closed or stopped in between, the next start restores
// those drafts. A draft remembers the project revision it was typed on, so it
// never overwrites a newer save made in another tab or on another device.
// ---------------------------------------------------------------------------

const drafts = {
  database: null, // Promise<IDBDatabase> while open
  unavailable: false,
  pending: new Map(), // key -> { key, owner, field, value, baseRevision, updatedAt }
  queued: new Map(), // key -> record to store, or null to delete
  writing: false,
  clearAfterSave: new Set(),
};

function draftOwner() {
  switch (session.target) {
    case "guest":
    case "memory":
      return GUEST_OWNER;
    case "local":
      return "local";
    case "profile":
      return session.staticUser ? `profile:${session.staticUser.id}` : null;
    default:
      return session.user && session.user.id ? `account:${session.user.id}` : null;
  }
}

function draftKey(owner, field) {
  return `${owner}|${field}`;
}

function openDraftDatabase() {
  if (!drafts.database) {
    drafts.database = new Promise((resolve, reject) => {
      const request = window.indexedDB.open(DRAFT_DATABASE, 1);
      request.onupgradeneeded = () => request.result.createObjectStore("drafts", { keyPath: "key" });
      request.onsuccess = () => {
        const database = request.result;
        database.onversionchange = () => {
          database.close();
          drafts.database = null;
        };
        database.onclose = () => {
          drafts.database = null;
        };
        resolve(database);
      };
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error("The drafts database is blocked by another tab."));
    }).catch((error) => {
      drafts.database = null;
      throw error;
    });
  }
  return drafts.database;
}

function queueDraftWrite(key, record) {
  if (drafts.unavailable) return;
  drafts.queued.set(key, record);
  if (!drafts.writing) writeQueuedDrafts();
}

async function writeQueuedDrafts() {
  drafts.writing = true;
  try {
    while (drafts.queued.size) {
      const database = await openDraftDatabase();
      const batch = Array.from(drafts.queued);
      drafts.queued.clear();
      await new Promise((resolve, reject) => {
        const transaction = database.transaction("drafts", "readwrite");
        const store = transaction.objectStore("drafts");
        batch.forEach(([key, record]) => (record ? store.put(record) : store.delete(key)));
        transaction.oncomplete = resolve;
        transaction.onerror = () => reject(transaction.error);
        transaction.onabort = () => reject(transaction.error);
      });
    }
  } catch (error) {
    // Drafts are a safety net; the regular project save does not depend on them.
    console.error(error);
    if (!window.indexedDB) drafts.unavailable = true;
  } finally {
    drafts.writing = false;
  }
}

async function readDrafts(owner) {
  if (drafts.unavailable) return [];
  const database = await openDraftDatabase();
  return new Promise((resolve, reject) => {
    const request = database.transaction("drafts", "readonly").objectStore("drafts").getAll();
    request.onsuccess = () => resolve(request.result.filter((record) => record && record.owner === owner));
    request.onerror = () => reject(request.error);
  });
}

/* Store what was just typed in `field` ("title", "answer:<id>", or "idea:<id>"). */
function journal(field, value) {
  const owner = draftOwner();
  if (!owner) return;
  const key = draftKey(owner, field);
  const record = { key, owner, field, value: String(value), baseRevision: state.revision, updatedAt: Date.now() };
  drafts.pending.set(key, record);
  queueDraftWrite(key, record);
}

function dropDraft(field) {
  const owner = draftOwner();
  if (!owner) return;
  const key = draftKey(owner, field);
  drafts.pending.delete(key);
  queueDraftWrite(key, null);
}

/* The capture box is not part of the project until an idea is saved, so its draft is kept on its own. */
function journalCapture() {
  const owner = draftOwner();
  if (!owner) return;
  const key = draftKey(owner, "capture");
  const value = $("#idea-text").value;
  queueDraftWrite(key, value ? { key, owner, field: "capture", value, baseRevision: 0, updatedAt: Date.now() } : null);
}

function discardDrafts() {
  const owner = draftOwner();
  drafts.pending.forEach((record, key) => {
    if (record.owner !== owner) return;
    drafts.pending.delete(key);
    queueDraftWrite(key, null);
  });
}

/* What each pending draft's field holds in the payload about to be saved. */
function snapshotDraftValues() {
  const owner = draftOwner();
  const values = new Map();
  drafts.pending.forEach((record, key) => {
    if (record.owner === owner) values.set(key, Logic.draftFieldValue(state, record.field));
  });
  return values;
}

/* After a save: forget drafts it included; the others now build on the new revision. */
function settleDrafts(savedValues, revision) {
  const owner = draftOwner();
  drafts.pending.forEach((record, key) => {
    if (record.owner !== owner) return;
    if (savedValues.has(key) && (savedValues.get(key) === record.value || savedValues.get(key) === undefined)) {
      drafts.pending.delete(key);
      queueDraftWrite(key, null);
    } else if (record.baseRevision !== revision) {
      record.baseRevision = revision;
      queueDraftWrite(key, record);
    }
  });
  drafts.clearAfterSave.forEach((key) => queueDraftWrite(key, null));
  drafts.clearAfterSave.clear();
}

function draftLabel(field) {
  if (field === "title") return "project name";
  if (field.startsWith("answer:")) {
    const question = questionById(field.slice("answer:".length));
    return question ? excerpt(question.prompt, 120) : "planning answer";
  }
  return "idea";
}

/* A draft that predates a newer save is kept as material to review, never dropped. */
function keepDraftForReview(record) {
  const text = String(record.value || "");
  if (state.materials.length >= LIMITS.items || text.length > LIMITS.material) return false;
  state.materials.unshift({
    id: newId(),
    text,
    category: "Unsorted",
    status: "tentative",
    source: `Recovered unsaved text: ${draftLabel(record.field)}`.slice(0, 200),
  });
  return true;
}

/* At start-up: bring back what was typed but not saved when the app last closed. */
async function recoverDrafts() {
  const owner = draftOwner();
  if (!owner) return;
  let records;
  try {
    records = await readDrafts(owner);
  } catch (error) {
    console.error(error);
    return;
  }
  const capture = records.find((record) => record.field === "capture");
  const box = $("#idea-text");
  if (capture && capture.value && box.value !== capture.value) {
    box.value = box.value ? `${box.value}\n\n${capture.value}` : String(capture.value);
    fitTextarea(box);
  }
  const outcome = Logic.reconcileDrafts(state, records, questionBank.map((question) => question.question_id));
  outcome.discard.forEach((record) => queueDraftWrite(record.key, null));
  outcome.applied.forEach((record) => drafts.pending.set(record.key, { ...record, value: String(record.value) }));
  let kept = 0;
  outcome.review.forEach((record) => {
    if (keepDraftForReview(record)) {
      drafts.clearAfterSave.add(record.key);
      kept += 1;
    }
  });
  if (!outcome.applied.length && !kept) return;
  markDirty();
  renderAll();
  const parts = [];
  if (outcome.applied.length) parts.push(`Restored ${plural(outcome.applied.length, "unsaved change")} from when the app last closed.`);
  if (kept) parts.push(`${plural(kept, "older unsaved draft")} ${kept === 1 ? "was" : "were"} kept as material to review in the project overview.`);
  toast(parts.join(" "));
}

/* After signing in, an idea still being typed in the capture box stays with the person now signed in. */
async function releaseGuestCapture() {
  if (draftOwner() === GUEST_OWNER || drafts.unavailable) return;
  let records = [];
  try {
    records = await readDrafts(GUEST_OWNER);
  } catch (error) {
    console.error(error);
    return;
  }
  const capture = records.find((record) => record.field === "capture");
  if (!capture) return;
  const box = $("#idea-text");
  if (capture.value && !box.value.includes(capture.value)) {
    box.value = box.value ? `${box.value}\n\n${capture.value}` : String(capture.value);
    fitTextarea(box);
  }
  journalCapture();
  queueDraftWrite(capture.key, null);
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function applyTheme() {
  const theme = Logic.THEMES.includes(state.theme) ? state.theme : "dark";
  document.documentElement.dataset.theme = theme;
  $("#theme-select").value = theme;
  writeStorage(STORAGE_KEYS.theme, theme);
  applySystemColors(theme);
}

function applyTextSize(size) {
  const textSize = TEXT_SIZES.includes(size) ? size : "standard";
  if (textSize === "standard") delete document.documentElement.dataset.textSize;
  else document.documentElement.dataset.textSize = textSize;
  $("#text-size-select").value = textSize;
  writeStorage(STORAGE_KEYS.textSize, textSize === "standard" ? null : textSize);
}

/* Match the browser's address bar and Android's status and navigation bar icons to the theme. */
function applySystemColors(theme) {
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = THEME_COLORS[theme] || THEME_COLORS.dark;
  if (Native.shell) {
    Promise.resolve(Native.shell.setAppearance({ dark: theme === "dark", color: THEME_COLORS[theme] || THEME_COLORS.dark }))
      .catch((error) => console.error(error));
  }
}

function renderNavigation() {
  const nav = $("#stage-nav");
  nav.replaceChildren();
  const inbox = document.createElement("button");
  inbox.type = "button";
  inbox.className = `nav-item ${activeStage === -1 ? "active" : ""}`;
  inbox.innerHTML = '<span class="nav-number">✳</span><span>Idea inbox</span>';
  inbox.addEventListener("click", () => {
    closeDrawer();
    showInbox();
  });
  nav.append(inbox);

  stages.forEach((stage, index) => {
    const button = document.createElement("button");
    button.type = "button";
    const complete = Logic.stageComplete(questionsForStage(stage.title), state.answers, state.question_states);
    button.className = `nav-item ${activeStage === index ? "active" : ""} ${complete ? "done" : ""}`;
    button.innerHTML = `<span class="nav-number">${complete ? "✓" : String(index + 1).padStart(2, "0")}</span><span>${escapeHtml(stage.label)}</span>`;
    if (complete) button.setAttribute("aria-label", `${stage.label} (essential decisions settled)`);
    button.addEventListener("click", () => {
      closeDrawer();
      showStage(index);
    });
    nav.append(button);
  });
  $("#overview-button").classList.toggle("active", activeStage === -2);
  $("#admin-button").classList.toggle("active", activeStage === -3);
}

function renderProgress() {
  const { settled, total, percent } = Logic.progress(questionBank, state.answers, state.question_states);
  $("#progress-value").textContent = `${percent}%`;
  $("#progress-bar").style.width = `${percent}%`;
  $("#progress-detail").textContent = `${settled} of ${total} essential decisions settled`;
  renderContinueCard();
  renderNavigation();
}

function renderIdeas() {
  const list = $("#idea-list");
  list.replaceChildren();
  $("#idea-count").textContent = String(state.ideas.length);
  $("#empty-ideas").hidden = state.ideas.length > 0;
  state.ideas.forEach((idea) => {
    const card = document.createElement("article");
    card.className = "idea-card";
    const content = document.createElement("div");
    const text = document.createElement("div");
    text.className = "idea-text";
    text.textContent = idea.text;
    const meta = document.createElement("div");
    meta.className = "idea-meta";
    const category = document.createElement("select");
    category.className = "idea-category-select";
    category.setAttribute("aria-label", "Idea category");
    Logic.IDEA_CATEGORIES.forEach((value) => category.append(option(value, value)));
    category.value = idea.category;
    category.addEventListener("change", () => {
      idea.category = category.value;
      markDirty();
    });
    const edit = document.createElement("button");
    edit.type = "button";
    edit.className = "idea-edit";
    edit.textContent = "Edit";
    edit.setAttribute("aria-label", "Edit idea");
    edit.addEventListener("click", () => openIdeaEditor(idea));
    meta.append(category, edit);
    content.append(text, meta);
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "delete-idea";
    remove.setAttribute("aria-label", "Remove idea");
    remove.textContent = "×";
    remove.addEventListener("click", () => {
      state.ideas = state.ideas.filter((item) => item.id !== idea.id);
      dropDraft(`idea:${idea.id}`);
      renderIdeas();
      markDirty();
    });
    card.append(content, remove);
    list.append(card);
  });
}

function overviewEntries(filter) {
  const entries = [];
  questionBank.forEach((question) => {
    const answer = Logic.answerText(state.answers, question.question_id);
    const open = Logic.isOpenDecision(question, state.answers, state.question_states);
    if (!answer && !(filter === "open" && open)) return;
    const decision = Logic.effectiveState(question, state.question_states);
    entries.push({
      type: "answers",
      open,
      title: question.prompt,
      text: answer || "Not yet answered.",
      meta: `${question.section} · ${Logic.planningLabel(decision.planning_level)} · ${Logic.planningLabel(decision.certainty)}`,
      questionId: question.question_id,
    });
  });
  state.ideas.forEach((idea) => entries.push({
    type: "ideas", open: false, title: idea.category, text: idea.text, meta: "Idea inbox · author note",
  }));
  state.materials.forEach((material) => entries.push({
    type: "materials",
    open: Logic.isOpenMaterial(material),
    title: material.category,
    text: material.text,
    meta: `${Logic.planningLabel(material.status)} · ${material.source}`,
    id: material.id,
  }));
  return entries.filter((entry) => {
    if (filter === "open") return entry.open;
    return filter === "all" || entry.type === filter;
  });
}

function renderOverview() {
  renderReadiness();
  const list = $("#overview-list");
  const query = ($("#overview-search").value || "").trim().toLowerCase();
  const filter = $("#overview-filter").value;
  const entries = overviewEntries(filter).filter(
    (entry) => !query || `${entry.title} ${entry.text} ${entry.meta}`.toLowerCase().includes(query),
  );
  const { settled, total } = Logic.progress(questionBank, state.answers, state.question_states);
  $("#overview-summary").textContent =
    `${settled} of ${total} essential decisions settled · ${state.ideas.length} ideas · ${state.materials.length} original materials`;
  list.replaceChildren();
  if (!entries.length) {
    const empty = document.createElement("p");
    empty.className = "overview-empty";
    empty.textContent = "Nothing matches this view yet.";
    list.append(empty);
    return;
  }
  entries.forEach((entry) => {
    const card = document.createElement("article");
    card.className = "overview-card";
    const heading = document.createElement("h3");
    heading.textContent = entry.title;
    const meta = document.createElement("div");
    meta.className = "overview-meta";
    meta.textContent = entry.meta;
    const text = document.createElement("p");
    text.textContent = entry.text;
    card.append(heading, meta, text);
    if (entry.type === "answers") {
      const actions = element("div", "overview-actions");
      const open = element("button", "secondary-button", "Open in planner");
      open.type = "button";
      open.addEventListener("click", () => openQuestion(entry.questionId));
      const question = questionById(entry.questionId);
      const edit = element("button", "secondary-button", "Edit here");
      edit.type = "button";
      edit.disabled = !question || Logic.blockedDependencies(question, state.answers).length > 0;
      edit.addEventListener("click", () => openAnswerEditor(question));
      actions.append(open, edit);
      card.append(actions);
    }
    if (entry.type === "materials") {
      const material = state.materials.find((item) => item.id === entry.id);
      if (material) card.append(materialControls(material, entry.title));
    }
    list.append(card);
  });
}

function materialControls(material, title) {
  const controls = document.createElement("div");
  controls.className = "overview-controls";
  const status = document.createElement("select");
  status.setAttribute("aria-label", `Review status for ${title}`);
  [
    ["imported", "Imported — review"],
    ["approved", "Approved"],
    ["tentative", "Tentative"],
    ["deferred", "Deferred"],
    ["intentionally_unknown", "Intentionally unknown"],
    ["archived", "Archived"],
  ].forEach(([value, label]) => status.append(option(value, label)));
  status.value = material.status;
  status.addEventListener("change", () => {
    material.status = status.value;
    markDirty();
    renderOverview();
  });
  const category = document.createElement("select");
  category.setAttribute("aria-label", `Category for ${title}`);
  Logic.IDEA_CATEGORIES.forEach((value) => category.append(option(value, value)));
  category.value = material.category;
  category.addEventListener("change", () => {
    material.category = category.value;
    markDirty();
    renderOverview();
  });
  controls.append(status, category);
  return controls;
}

function setActiveSection(id) {
  ["idea-inbox", "question-page", "overview-page", "admin-page"].forEach((sectionId) => {
    $(`#${sectionId}`).classList.toggle("active", sectionId === id);
  });
}

/*
 * Pages are numbered like activeStage: stages 0 and up, -1 the idea inbox,
 * -2 the project overview, -3 database administration. Leaving a page saves
 * right away and remembers it, so Android's Back button can return to it.
 */
function leavePage(next) {
  if (!appLoaded || next === activeStage) return;
  flushPendingSave();
  if (returningToPage) return;
  pageHistory.push({ page: activeStage, scrollTop: window.scrollY });
  if (pageHistory.length > HISTORY_LIMIT) pageHistory.shift();
}

/* A new page starts at the top; returning to a page restores where it was read. */
function settleScroll(changed, { scrollTop } = {}) {
  if (Number.isFinite(scrollTop)) window.scrollTo(0, scrollTop);
  else if (changed) window.scrollTo(0, 0);
}

function showInbox(options = {}) {
  const changed = activeStage !== -1;
  leavePage(-1);
  activeStage = -1;
  setActiveSection("idea-inbox");
  $("#current-breadcrumb").textContent = "IDEA INBOX";
  renderNavigation();
  settleScroll(changed, options);
}

function showOverview({ focusReadiness = false, scrollTop } = {}) {
  const changed = activeStage !== -2;
  leavePage(-2);
  activeStage = -2;
  setActiveSection("overview-page");
  $("#current-breadcrumb").textContent = "PROJECT OVERVIEW";
  renderOverview();
  renderNavigation();
  if (focusReadiness) $("#readiness").scrollIntoView({ block: "start" });
  else settleScroll(changed, { scrollTop });
}

function excerpt(text, length = 220) {
  const clean = String(text).replace(/\s+/g, " ").trim();
  return clean.length > length ? `${clean.slice(0, length - 1)}…` : clean;
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/* Notes from the idea inbox and imported material filed under this stage's categories. */
function renderStageNotes(stage) {
  const block = $("#stage-notes");
  const categories = Logic.categoriesForStage(stage.title);
  const notes = [
    ...state.ideas.filter((idea) => categories.includes(idea.category)).map((idea) => ({ text: idea.text, source: "Idea" })),
    ...state.materials
      .filter((material) => categories.includes(material.category) && material.status !== "archived")
      .map((material) => ({ text: material.text, source: `${Logic.planningLabel(material.status)} material · ${material.source}` })),
  ];
  block.hidden = notes.length === 0;
  if (!notes.length) return;
  $("#stage-notes-summary").textContent = `Your notes for this stage (${notes.length}) — ${categories.join(" and ")}`;
  const list = $("#stage-notes-list");
  list.replaceChildren();
  notes.forEach((note) => {
    const item = element("li");
    item.append(element("span", "note-source", note.source), element("span", "note-text", excerpt(note.text, 400)));
    list.append(item);
  });
}

function questionContext(question, promptsById) {
  const dependencies = question.dependencies || [];
  if (!dependencies.length) return null;
  const answered = dependencies.filter((id) => Logic.answerText(state.answers, id)).length;
  const details = element("details", "question-context");
  details.append(element("summary", "", `What you've already decided (${answered} of ${dependencies.length} answered)`));
  dependencies.forEach((id) => {
    const answer = Logic.answerText(state.answers, id);
    const item = element("p", "context-item");
    item.append(element("strong", "", promptsById.get(id) || id), element("span", answer ? "" : "context-missing", answer ? excerpt(answer) : "Not answered yet."));
    details.append(item);
  });
  return details;
}

function answerHelp(question) {
  const details = element("details", "answer-help");
  details.append(element("summary", "", "What makes a strong answer"));
  [
    ["A strong answer", question.strong],
    ["A common weak answer", question.weak],
    ["Example", question.examples],
  ].forEach(([label, text]) => {
    if (!text) return;
    const paragraph = element("p");
    paragraph.append(element("strong", "", `${label}: `), document.createTextNode(text));
    details.append(paragraph);
  });
  return details;
}

function showStage(index, focusQuestionId, options = {}) {
  if (index < 0 || index >= stages.length) return;
  const changed = activeStage !== index;
  leavePage(index);
  activeStage = index;
  const stage = stages[index];
  setActiveSection("question-page");
  $("#current-breadcrumb").textContent = stage.label.toUpperCase();
  $("#stage-heading").textContent = stage.label;
  $("#stage-intro").textContent = stage.intro;
  const guide = $("#stage-guide");
  guide.replaceChildren();
  [
    ["PURPOSE", stage.purpose],
    ["WHY IT MATTERS", stage.why],
    ["A WAY IN", stage.method],
    ["TRY THIS", stage.exercise],
  ].forEach(([label, text]) => {
    const block = element("div", "guide-block");
    block.append(element("span", "guide-label", label), element("p", "", text));
    guide.append(block);
  });
  $("#stage-output").textContent = stage.output;
  $("#stage-completion").textContent = stage.completion;
  $("#stage-criteria").textContent = stage.criteria;
  $("#stage-watch").textContent = stage.watch_for;
  $("#stage-sources").textContent = stage.sources;
  renderStageNotes(stage);
  const container = $("#question-list");
  container.replaceChildren();
  const promptsById = new Map(questionBank.map((item) => [item.question_id, item.prompt]));
  let focusTarget = null;

  questionsForStage(stage.title).forEach((question) => {
    const blocked = Logic.blockedDependencies(question, state.answers).length > 0;
    const card = element("article", `question-card ${blocked ? "question-locked" : ""}`);
    card.dataset.questionId = question.question_id;
    const heading = element("h3", "", question.prompt);
    const description = element("p", "question-meta", [question.definition, question.purpose].filter(Boolean).join(" "));

    const controls = element("div", "answer-controls");
    const importance = document.createElement("select");
    importance.setAttribute("aria-label", `Planning status for ${question.prompt}`);
    [
      ["essential", "Essential"],
      ["important", "Important"],
      ["optional", "Optional"],
      ["deferred", "Deferred"],
      ["intentionally_unknown", "Intentionally unknown"],
    ].forEach(([value, label]) => {
      const choice = option(value, label);
      choice.title = Logic.PLANNING_LEVEL_HELP[value];
      importance.append(choice);
    });
    const decision = document.createElement("select");
    decision.setAttribute("aria-label", `Decision state for ${question.prompt}`);
    [
      ["needs_work", "Needs development"],
      ["provisional", "Provisional"],
      ["settled", "Settled for now"],
    ].forEach(([value, label]) => {
      const choice = option(value, label);
      choice.title = Logic.CERTAINTY_HELP[value];
      decision.append(choice);
    });
    const current = Logic.effectiveState(question, state.question_states);
    importance.value = current.planning_level;
    decision.value = current.certainty;
    importance.disabled = blocked;
    decision.disabled = blocked;
    const statusHelp = element("p", "status-help");
    const describeStatus = () => {
      statusHelp.textContent = `${Logic.planningLabel(importance.value)}: ${Logic.PLANNING_LEVEL_HELP[importance.value]}`;
    };
    describeStatus();
    const updateQuestionState = () => {
      state.question_states[question.question_id] = {
        planning_level: importance.value,
        certainty: decision.value,
      };
      describeStatus();
      markDirty();
      renderProgress();
    };
    importance.addEventListener("change", updateQuestionState);
    decision.addEventListener("change", updateQuestionState);
    [["PLANNING STATUS", importance], ["DECISION STATE", decision]].forEach(([labelText, select]) => {
      const wrap = element("div");
      wrap.append(element("label", "", labelText), select);
      controls.append(wrap);
    });

    const textarea = document.createElement("textarea");
    textarea.value = state.answers[question.question_id] || "";
    textarea.disabled = blocked;
    textarea.maxLength = LIMITS.answer;
    textarea.placeholder = "Capture your thoughts…";
    textarea.setAttribute("aria-label", question.prompt);
    textarea.addEventListener("input", () => {
      updateAnswer(question, textarea.value);
      decision.value = Logic.effectiveState(question, state.question_states).certainty;
      fitTextarea(textarea);
    });

    const context = questionContext(question, promptsById);
    card.append(heading, description);
    if (context) card.append(context);
    card.append(controls, statusHelp, textarea);
    const tools = element("div", "answer-tools");
    const expand = element("button", "text-button expand-answer", "⤢ Write in full screen");
    expand.type = "button";
    expand.disabled = blocked;
    expand.addEventListener("click", () => openAnswerEditor(question, { textarea, decision }));
    tools.append(expand);
    if (question.template) {
      const worksheet = element("button", "text-button worksheet-button", "Insert worksheet");
      worksheet.type = "button";
      worksheet.disabled = blocked;
      worksheet.addEventListener("click", () => {
        const existing = textarea.value.replace(/\s+$/, "");
        textarea.value = existing ? `${existing}\n\n${question.template}` : question.template;
        textarea.dispatchEvent(new Event("input"));
        textarea.focus();
      });
      tools.append(worksheet);
    }
    card.append(tools);
    if (blocked) {
      card.append(element("p", "question-dependencies", "Answer the prerequisite questions before developing this decision."));
    }
    if (question.guidance) card.append(element("p", "question-hint", question.guidance));
    card.append(answerHelp(question));
    if (question.affects) card.append(element("p", "question-affects", `This connects to: ${question.affects}`));
    container.append(card);
    if (question.question_id === focusQuestionId) focusTarget = { card, textarea };
  });

  const last = index === stages.length - 1;
  $("#stage-readiness-link").hidden = !last;
  $("#previous-stage").disabled = index === 0;
  $("#previous-stage").style.visibility = index === 0 ? "hidden" : "visible";
  $("#next-stage").textContent = last ? "Back to idea inbox" : "Next section →";
  renderNavigation();
  if (!AUTO_SIZING) container.querySelectorAll("textarea").forEach(fitTextarea);
  if (focusTarget) {
    focusTarget.card.scrollIntoView({ block: "center" });
    // On phones, focusing would raise the keyboard over the question; tapping the field does that.
    if (!focusTarget.textarea.disabled && !phoneLayout.matches) focusTarget.textarea.focus({ preventScroll: true });
  } else {
    settleScroll(changed, options);
  }
}

/* Typing an answer: store it, journal it, and reopen it for review if it was settled. */
function updateAnswer(question, value) {
  state.answers[question.question_id] = value;
  const saved = state.question_states[question.question_id];
  if (saved && saved.certainty === "settled") saved.certainty = "provisional";
  journal(`answer:${question.question_id}`, value);
  markDirty();
  renderProgress();
}

/* The response categories from readme.txt §5 and the decision states, explained once per stage page. */
function renderStatusLegend() {
  const legend = $("#status-legend");
  legend.replaceChildren();
  Object.entries(Logic.PLANNING_LEVEL_HELP).forEach(([value, help]) => {
    legend.append(element("dt", "", Logic.planningLabel(value)), element("dd", "", help));
  });
  const certainties = { needs_work: "Needs development", provisional: "Provisional", settled: "Settled for now" };
  Object.entries(Logic.CERTAINTY_HELP).forEach(([value, help]) => {
    legend.append(element("dt", "", certainties[value]), element("dd", "", help));
  });
}

/* "Begin planning" becomes "Continue with …" once work is underway (readme §9). */
function nextPlanningStep() {
  const answered = Object.values(state.answers).some((answer) => String(answer).trim());
  if (!answered) return { label: "Begin planning", index: 0 };
  const next = Logic.nextStageIndex(stages, questionBank, state.answers, state.question_states);
  if (next >= 0) return { label: `Continue with ${stages[next].label}`, index: next };
  return { label: "Review Chapter One readiness", index: -1 };
}

function renderContinueCard() {
  if (!stages.length) return;
  const { label } = nextPlanningStep();
  $("#continue-planning-label").textContent = label;
}

function continuePlanning() {
  const { index } = nextPlanningStep();
  if (index >= 0) showStage(index);
  else showOverview({ focusReadiness: true });
}

function openQuestion(questionId) {
  const question = questionById(questionId);
  if (question) showStage(stages.findIndex((stage) => stage.title === question.section), questionId);
}

function renderReadiness() {
  const report = Logic.assess(state, questionBank, stages);
  $("#readiness-verdict").textContent = Logic.readinessVerdict(report);
  $("#readiness").classList.toggle("is-ready", report.ready);
  const dimensions = $("#readiness-dimensions");
  dimensions.replaceChildren();
  report.dimensions.forEach((dimension) => {
    const item = element("li", dimension.total && dimension.settled === dimension.total ? "complete" : "");
    item.textContent = Logic.dimensionLine(dimension);
    dimensions.append(item);
  });
  const lists = $("#readiness-lists");
  lists.replaceChildren();
  Logic.READINESS_SECTIONS.forEach(([key, heading]) => {
    if (!report[key].length) return;
    const group = element("div", "readiness-group");
    group.append(element("h3", "", heading));
    const list = element("ul");
    report[key].forEach((entry) => {
      const item = element("li");
      const open = element("button", "text-button", "Open");
      open.type = "button";
      open.addEventListener("click", () => openQuestion(entry.question_id));
      item.append(element("span", "", `${entry.stage}: ${entry.prompt}`), open);
      list.append(item);
    });
    group.append(list);
    lists.append(group);
  });
  if (report.other_open) lists.append(element("p", "readiness-note", Logic.otherOpenLine(report.other_open)));
  const assessment = element("p", "readiness-note");
  assessment.append(element("strong", "", "Your assessment: "), document.createTextNode(report.assessment || "Not yet written — answer the last question in Stage J."));
  lists.append(assessment);
}

function renderAll() {
  applyTheme();
  $("#project-title").value = state.title;
  renderIdeas();
  renderProgress();
  if (activeStage >= 0) showStage(activeStage);
  else if (activeStage === -2) showOverview();
  else if (activeStage === -3) showAdmin();
  else showInbox();
}

// ---------------------------------------------------------------------------
// Phone layout: the menu drawer, Back navigation, and the full-screen editor
// ---------------------------------------------------------------------------

function isDrawerOpen() {
  return document.body.classList.contains("drawer-open");
}

function openDrawer() {
  if (!phoneLayout.matches || isDrawerOpen()) return;
  document.body.classList.add("drawer-open");
  $("#menu-button").setAttribute("aria-expanded", "true");
  $(".main-content").inert = true;
  const current = document.querySelector("#sidebar .nav-item.active") || $("#drawer-close");
  current.focus({ preventScroll: true });
  current.scrollIntoView({ block: "nearest" });
}

function closeDrawer({ returnFocus = false } = {}) {
  if (!isDrawerOpen()) return;
  document.body.classList.remove("drawer-open");
  $("#menu-button").setAttribute("aria-expanded", "false");
  $(".main-content").inert = false;
  if (returnFocus) $("#menu-button").focus();
}

function pageAvailable(page) {
  if (page >= 0) return page < stages.length;
  if (page === -3) return !$("#admin-button").hidden;
  return true;
}

function returnToPage(page, options = {}) {
  returningToPage = true;
  try {
    if (page >= 0) showStage(page, undefined, options);
    else if (page === -2) showOverview(options);
    else if (page === -3) showAdmin();
    else showInbox(options);
  } finally {
    returningToPage = false;
  }
}

/* Back closes what is open, then returns to earlier pages. Returns false on the first page. */
function goBack() {
  if ($("#editor-dialog").open) {
    closeEditor();
    return true;
  }
  if ($("#auth-dialog").open) {
    hideAuthPage();
    return true;
  }
  if (isDrawerOpen()) {
    closeDrawer();
    return true;
  }
  if (!appLoaded) return false;
  while (pageHistory.length) {
    const entry = pageHistory.pop();
    if (entry.page === activeStage || !pageAvailable(entry.page)) continue;
    returnToPage(entry.page, { scrollTop: entry.scrollTop });
    return true;
  }
  if (activeStage !== -1) {
    returnToPage(-1);
    return true;
  }
  return false;
}

/* Android's Back button. On the first page it leaves the app like Home does, after saving. */
async function handleNativeBack() {
  if (goBack()) return;
  await flushPendingSave();
  try {
    await Native.app.minimizeApp();
  } catch (error) {
    console.error(error);
  }
}

const editor = { active: false, onInput: null, onClose: null, returnFocus: null };

function setEditorNote(message, failed = false) {
  const note = $("#editor-note");
  note.textContent = message;
  note.classList.toggle("error", failed);
}

function updateEditorCount() {
  const textarea = $("#editor-text");
  const words = (textarea.value.match(/\S+/g) || []).length;
  const left = textarea.maxLength - textarea.value.length;
  let label = `${words.toLocaleString()} word${words === 1 ? "" : "s"}`;
  if (left < textarea.maxLength * 0.1) label += ` · ${left.toLocaleString()} characters left`;
  $("#editor-count").textContent = label;
}

/* A full-screen editor for long writing; changes apply as they are typed. */
function openEditor({ kicker = "", title = "", value = "", maxLength = LIMITS.answer, placeholder = "", onInput, onClose }) {
  const dialog = $("#editor-dialog");
  const textarea = $("#editor-text");
  finishEditing();
  editor.active = true;
  editor.onInput = onInput || null;
  editor.onClose = onClose || null;
  editor.returnFocus = document.activeElement;
  $("#editor-kicker").textContent = kicker;
  $("#editor-title").textContent = title;
  textarea.maxLength = maxLength;
  textarea.placeholder = placeholder;
  textarea.value = value;
  setEditorNote("");
  updateEditorCount();
  closeDrawer();
  if (!dialog.open) dialog.showModal();
  textarea.focus();
  // Writing usually continues at the end.
  textarea.setSelectionRange(textarea.value.length, textarea.value.length);
  textarea.scrollTop = textarea.scrollHeight;
}

function onEditorInput() {
  if (editor.onInput) editor.onInput($("#editor-text").value);
  updateEditorCount();
}

function closeEditor() {
  const dialog = $("#editor-dialog");
  if (dialog.open) dialog.close();
  // The dialog's close event arrives a moment later; update the page right away.
  finishEditing();
}

/* Runs once per editing session: on Done, Back, or Escape (the dialog's close event). */
function finishEditing() {
  if (!editor.active) return;
  const done = editor.onClose;
  const focus = editor.returnFocus;
  editor.active = false;
  editor.onInput = null;
  editor.onClose = null;
  editor.returnFocus = null;
  if (done) done();
  // Return to the button that opened the editor (not a text field, which would raise the keyboard).
  if (focus && focus.isConnected && focus.tagName === "BUTTON") focus.focus({ preventScroll: true });
}

function openAnswerEditor(question, view = {}) {
  if (!question) return;
  openEditor({
    kicker: question.section,
    title: question.prompt,
    value: state.answers[question.question_id] || "",
    maxLength: LIMITS.answer,
    placeholder: "Capture your thoughts…",
    onInput: (value) => {
      updateAnswer(question, value);
      if (view.textarea) view.textarea.value = value;
      if (view.decision) view.decision.value = Logic.effectiveState(question, state.question_states).certainty;
    },
    onClose: () => {
      if (view.textarea) fitTextarea(view.textarea);
      if (activeStage === -2) renderOverview();
    },
  });
}

function openIdeaEditor(idea) {
  openEditor({
    kicker: `Idea · ${idea.category}`,
    title: "Edit idea",
    value: idea.text,
    maxLength: LIMITS.idea,
    onInput: (value) => {
      if (!value.trim()) {
        setEditorNote("An idea can’t be empty. To remove it, use × on the idea shelf.", true);
        return;
      }
      setEditorNote("");
      idea.text = value;
      journal(`idea:${idea.id}`, value);
      markDirty();
    },
    onClose: renderIdeas,
  });
}

function openCaptureEditor() {
  const box = $("#idea-text");
  openEditor({
    kicker: "Idea inbox",
    title: "What’s on your mind?",
    value: box.value,
    maxLength: box.maxLength > 0 ? box.maxLength : LIMITS.material,
    placeholder: box.placeholder,
    onInput: (value) => {
      box.value = value;
      journalCapture();
    },
    onClose: () => fitTextarea(box),
  });
}

// ---------------------------------------------------------------------------
// Ideas and imported material
// ---------------------------------------------------------------------------

function addIdea() {
  const textarea = $("#idea-text");
  const text = textarea.value.trim();
  if (!text) {
    textarea.focus();
    toast("Write a thought or fragment before saving it.");
    return;
  }
  if (text.length > LIMITS.idea) {
    toast(`Ideas can be up to ${LIMITS.idea.toLocaleString("en-US")} characters. Use “Import as material” for longer text.`);
    return;
  }
  if (state.ideas.length >= LIMITS.items) {
    toast(`A project can hold ${LIMITS.items} ideas. Remove some before adding more.`);
    return;
  }
  state.ideas.unshift({ id: newId(), text, category: $("#idea-category").value });
  textarea.value = "";
  journalCapture();
  fitTextarea(textarea);
  renderIdeas();
  markDirty();
  toast("Idea added to your shelf.");
}

/*
 * Import text as one or more materials (long text is split into parts).
 * Returns { added, problem } where problem explains why nothing was added.
 */
function importMaterial(rawText, source) {
  const text = String(rawText).replace(/^\uFEFF/, "");
  const label = String(source || "Pasted material").trim().slice(0, 200) || "Pasted material";
  if (!text.trim()) return { added: 0, problem: `${label} is empty` };
  if (text.includes("\u0000")) return { added: 0, problem: `${label} is not a plain-text file` };
  const parts = Logic.splitText(text, LIMITS.material);
  if (state.materials.length + parts.length > LIMITS.items) {
    return { added: 0, problem: `${label} would exceed the limit of ${LIMITS.items} imported materials` };
  }
  const projectedBytes = Logic.utf8Length(JSON.stringify(projectPayload()))
    + Logic.utf8Length(JSON.stringify(parts)) + 300 * parts.length;
  if (projectedBytes > LIMITS.requestBytes) {
    return { added: 0, problem: `${label} is too large (a project holds about 2 MB of text in total)` };
  }
  const items = parts.map((part, index) => ({
    id: newId(),
    text: part,
    category: "Unsorted",
    status: "imported",
    source: parts.length > 1 ? `${label} (part ${index + 1} of ${parts.length})` : label,
  }));
  state.materials.unshift(...items);
  markDirty();
  renderOverview();
  return { added: items.length, problem: null };
}

function importSummary(added, problems) {
  const parts = [];
  if (added) parts.push(added === 1 ? "Imported 1 material for review." : `Imported ${added} materials for review.`);
  if (problems.length) parts.push(`Not imported: ${problems.join("; ")}.`);
  return parts.join(" ") || "Nothing was imported.";
}

async function importFiles(files) {
  let added = 0;
  const problems = [];
  for (const file of files) {
    try {
      const result = importMaterial(await file.text(), file.name);
      added += result.added;
      if (result.problem) problems.push(result.problem);
    } catch (error) {
      console.error(error);
      problems.push(`${file.name} could not be read`);
    }
  }
  if (files.length) toast(importSummary(added, problems));
}

// ---------------------------------------------------------------------------
// Exports
// ---------------------------------------------------------------------------

function downloadBlob(blob, fileName) {
  const blobUrl = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = blobUrl;
  link.download = fileName;
  document.body.append(link);
  link.click();
  link.remove();
  // Keep the file available while the browser starts the download (slow devices can take a while).
  setTimeout(() => URL.revokeObjectURL(blobUrl), 60000);
}

async function exportPlan(kind) {
  const storageBlocked = Boolean(sync.blocked && sync.blocked.kind === "storage");
  // Offline with an account: the project is kept on this device, so export what is on screen.
  const offlineCloud = session.mode === "cloud" && !sync.blocked;
  if (!(await saveProject()) && !storageBlocked && !offlineCloud) {
    toast(sync.blocked ? "Your latest changes are not saved yet, so the export was not created." : "Your changes could not be saved. Try exporting again.");
    return;
  }
  if (serverless()) {
    if (kind === "pdf") {
      await printPlan();
      return;
    }
    const markdown = Logic.buildMarkdown(state, questionBank, stages);
    if (Native.shell) {
      await saveFileOnDevice("novel-writing-plan.md", "text/markdown", markdown);
      return;
    }
    downloadBlob(new Blob([markdown], { type: "text/markdown;charset=utf-8" }), "novel-writing-plan.md");
    maybeOfferSignIn();
    return;
  }
  const url = kind === "pdf" ? "/api/export/pdf" : "/api/export";
  // Signed-in exports use the saved project; visitors send the project they see.
  const response = isSignedIn() || session.target === "local"
    ? await apiFetch(url)
    : await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(projectPayload()) });
  if (!response.ok) {
    toast(await responseDetail(response, "The export could not be generated."));
    return;
  }
  downloadBlob(await response.blob(), kind === "pdf" ? "novel-writing-plan.pdf" : "novel-writing-plan.md");
  maybeOfferSignIn();
}

/* "Print or save as PDF": the browser's print dialog, or Android's (which offers Save as PDF). */
async function printPlan() {
  renderPrintView();
  document.body.classList.add("printing-plan");
  if (Native.shell) {
    try {
      await Native.shell.print({ name: `${Logic.normalizeTitle(state.title)} — writing plan` });
    } catch (error) {
      console.error(error);
      toast("Printing is not available on this device. Export the writing plan instead.");
    } finally {
      document.body.classList.remove("printing-plan");
    }
    return;
  }
  window.addEventListener("afterprint", () => document.body.classList.remove("printing-plan"), { once: true });
  window.print();
}

/* Android: let the writer choose where to save the file (Downloads, Drive, …). */
async function saveFileOnDevice(fileName, mimeType, text) {
  try {
    const result = await Native.shell.saveText({ fileName, mimeType, text });
    toast(result && result.saved ? "Your writing plan was saved." : "Export cancelled.");
  } catch (error) {
    console.error(error);
    toast("The file could not be saved. Try again, or choose another location.");
  }
}

function renderPrintView() {
  const view = $("#print-view");
  view.replaceChildren();
  const add = (tag, text, className) => {
    const element = document.createElement(tag);
    element.textContent = text;
    if (className) element.className = className;
    view.append(element);
    return element;
  };
  add("h1", Logic.normalizeTitle(state.title));
  add("p", "Novel Development Blueprint", "print-subtitle");
  add("p", `Exported ${new Date().toLocaleString()}`, "print-meta");
  const guides = new Map(stages.map((stage) => [stage.title, stage]));
  stages.forEach((stage) => {
    add("h2", stage.title);
    const guide = guides.get(stage.title);
    if (guide) {
      add("p", guide.purpose, "print-guide");
      add("p", `Output: ${guide.output}`, "print-guide");
      add("p", `Completion: ${guide.completion}`, "print-guide");
      add("p", `Draws on: ${guide.sources}`, "print-guide");
    }
    questionsForStage(stage.title).forEach((question) => {
      const decision = Logic.effectiveState(question, state.question_states);
      add("h3", question.prompt);
      add("p", `${Logic.planningLabel(decision.planning_level)} · ${Logic.planningLabel(decision.certainty)}`, "print-status");
      add("p", Logic.answerText(state.answers, question.question_id) || "Not yet answered", "print-answer");
    });
  });
  const report = Logic.assess(state, questionBank, stages);
  add("h2", "Ready to Write Chapter One?");
  add("p", Logic.readinessVerdict(report), "print-answer");
  report.dimensions.forEach((dimension) => add("p", `• ${Logic.dimensionLine(dimension)}`, "print-guide"));
  Logic.READINESS_SECTIONS.forEach(([key, heading]) => {
    if (!report[key].length) return;
    add("h3", heading);
    report[key].forEach((entry) => add("p", `• ${entry.stage}: ${entry.prompt}`, "print-guide"));
  });
  if (report.other_open) add("p", Logic.otherOpenLine(report.other_open), "print-guide");
  add("h3", "Your assessment");
  add("p", report.assessment || "Not yet written.", "print-answer");
  add("h2", "Pre-drafting checklist");
  if (report.checklist.length) {
    report.checklist.forEach((item) => add("p", `${item.done ? "☑" : "☐"} ${item.stage}: ${item.prompt}`, "print-guide"));
  } else {
    add("p", "No decisions are currently marked essential.", "print-guide");
  }
  if (state.ideas.length || state.materials.length) {
    add("h2", "Collected Material");
    state.ideas.forEach((idea) => {
      add("h3", `${idea.category} · Idea (Idea inbox)`);
      add("p", idea.text, "print-answer");
    });
    state.materials.forEach((material) => {
      add("h3", `${material.category} · ${Logic.planningLabel(material.status)} (${material.source})`);
      add("p", material.text, "print-answer");
    });
  }
}

// ---------------------------------------------------------------------------
// Administration (server modes only)
// ---------------------------------------------------------------------------

async function showAdmin() {
  const changed = activeStage !== -3;
  leavePage(-3);
  activeStage = -3;
  setActiveSection("admin-page");
  $("#current-breadcrumb").textContent = "DATABASE ADMIN";
  renderNavigation();
  settleScroll(changed);
  await loadAdminProjects();
}

async function loadAdminProjects() {
  const list = $("#admin-project-list");
  list.textContent = "Loading projects…";
  const response = await apiFetch("/api/admin/projects");
  if (!response.ok) {
    list.textContent = await responseDetail(response, "Administrator access is not available.");
    return;
  }
  const projects = await response.json();
  list.replaceChildren();
  if (!projects.length) {
    list.textContent = "No user projects have been saved yet.";
    return;
  }
  projects.forEach((project) => {
    const card = document.createElement("article");
    card.className = "overview-card";
    const heading = document.createElement("h3");
    heading.textContent = project.title || "Untitled project";
    const meta = document.createElement("p");
    const owner = project.email ? `${project.email} (${project.owner_id})` : project.owner_id;
    meta.textContent = `${owner} · Updated ${project.updated_at || "unknown"} · Revision ${project.revision || 1}`;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "secondary-button";
    remove.textContent = "Delete project";
    remove.addEventListener("click", async () => {
      if (!window.confirm(`Delete the project “${project.title}” owned by ${project.email || project.owner_id}? This cannot be undone.`)) return;
      const deleteResponse = await apiFetch(`/api/admin/projects/${encodeURIComponent(project.owner_id)}`, { method: "DELETE" });
      if (!deleteResponse.ok) {
        toast(await responseDetail(deleteResponse, "The project could not be deleted."));
        return;
      }
      toast("Project deleted.");
      await loadAdminProjects();
    });
    card.append(heading, meta, remove);
    list.append(card);
  });
}

// ---------------------------------------------------------------------------
// Accounts are optional: everyone can plan without signing in. Work done
// without an account is kept in this browser and comes along on sign-in.
//
// session.target says where the project is saved:
//   local    web_app.py's project file          account  the signed-in account
//   guest    this browser, not signed in         profile  a browser-only profile
//   expired  signed out by the server mid-edit   memory   nowhere (storage blocked)
// ---------------------------------------------------------------------------

function accountsEnabled() {
  return session.mode !== "local";
}

function isSignedIn() {
  return session.target === "account" || session.target === "profile";
}

function renderAccountControls() {
  const signedIn = isSignedIn();
  $("#login-button").hidden = !accountsEnabled() || signedIn;
  $("#sign-out").hidden = !signedIn;
  const email = signedIn && session.user && session.user.email;
  $("#account-email").hidden = !email;
  $("#account-email").textContent = email || "";
  $("#admin-button").hidden = !(signedIn && session.user && session.user.is_admin);
  const passwordless = usesSupabase();
  $("#magic-link").hidden = !passwordless;
  document.querySelector(".oauth-actions").hidden = !passwordless;
  if (signedIn || !accountsEnabled()) $("#account-prompt").hidden = true;
  document.querySelector(".drawer-account").hidden = !accountsEnabled();
  $("#drawer-login").hidden = !accountsEnabled() || signedIn;
  $("#drawer-sign-out").hidden = !signedIn;
  $("#drawer-account-label").textContent = accountLabel();
}

function accountLabel() {
  if (isSignedIn()) {
    const email = (session.user && session.user.email) || "";
    return session.target === "profile" ? `Profile: ${email}` : `Signed in as ${email}`;
  }
  if (session.target === "expired") return "Signed out. Sign in again to keep saving to your account.";
  if (session.target === "memory") return `Not signed in. ${Native.isNative ? "This device" : "This browser"} is blocking storage.`;
  if (Native.isNative && session.mode === "indexeddb") return "No profile. Your work is saved on this device.";
  return `Not signed in. Your work is saved ${Native.isNative ? "on this device" : "in this browser"}.`;
}

function setAuthMessage(message, failed = false) {
  const element = $("#auth-message");
  element.textContent = message;
  element.classList.toggle("error", failed);
}

let authReason = "signin";

function showAuthPage(message, { error = false, reason = "signin" } = {}) {
  authReason = reason;
  const dialog = $("#auth-dialog");
  const browserOnly = session.mode === "indexeddb";
  const profileTitle = Native.isNative ? "Use a profile on this device" : "Use a profile in this browser";
  $("#auth-title").textContent = browserOnly ? profileTitle : "Sign in to save your project";
  $("#auth-intro").textContent = !browserOnly ? AUTH_COPY.account : Native.isNative ? AUTH_COPY.native : AUTH_COPY.indexeddb;
  setAuthMessage(message || "", error);
  renderAccountControls();
  if (!dialog.open) dialog.showModal();
  $("#auth-email").focus();
}

function hideAuthPage() {
  const dialog = $("#auth-dialog");
  if (dialog.open) dialog.close();
}

function onAuthDialogClosed() {
  setAuthMessage("");
  $("#auth-password").value = "";
  const reason = authReason;
  authReason = "signin";
  // Closing the dialog after a session expired keeps the work in this browser.
  if (reason === "expired" && session.target === "expired") continueAsGuest();
}

function snapshotProject() {
  return JSON.parse(JSON.stringify({ ...projectPayload(), saved_at: state.saved_at }));
}

function signInSummary(summary, combined) {
  const where = session.target === "profile" ? "profile" : "account";
  if (!combined) return `Your work from ${HERE} is now saved to your ${where}.`;
  const parts = [];
  if (summary.answersAdded) parts.push(`${summary.answersAdded} answer${summary.answersAdded === 1 ? "" : "s"}`);
  if (summary.ideasAdded) parts.push(`${summary.ideasAdded} idea${summary.ideasAdded === 1 ? "" : "s"}`);
  if (summary.materialsAdded) parts.push(`${summary.materialsAdded} material${summary.materialsAdded === 1 ? "" : "s"}`);
  let message = parts.length ? `Added your work from ${HERE} to your ${where}: ${parts.join(", ")}.` : `Your ${where}'s project is open.`;
  if (summary.answersKeptAsMaterial) {
    const count = summary.answersKeptAsMaterial;
    message += ` ${count} answer${count === 1 ? " differed" : "s differed"} from your ${where}'s, so ${count === 1 ? "it was" : "they were"} kept as material to review in the project overview.`;
  }
  return message;
}

/*
 * Open `destination` (the account's or profile's project) and bring `carried`
 * (work done without signing in) into it without losing anything.
 */
async function adoptWork(destination, carried) {
  const base = destination || Logic.emptyProject();
  if (!carried || !Logic.hasContent(carried)) {
    replaceProject(base);
    sync.dirty = false;
    renderAll();
    setStatus(savedLabel());
    return;
  }
  const { project, summary } = Logic.mergeProjects(base, carried, questionBank);
  const tooLarge = Logic.utf8Length(JSON.stringify(project)) > LIMITS.requestBytes;
  if (Logic.validationError(project) || tooLarge) {
    replaceProject(base);
    sync.dirty = false;
    renderAll();
    setStatus(savedLabel());
    toast(`Your project is open. The work from ${HERE} was kept separately here, because combining them would exceed the project limits.`);
    return;
  }
  replaceProject({ ...project, revision: base.revision || 0 });
  sync.dirty = true;
  renderAll();
  if (await saveProject({ force: true })) {
    try {
      await deleteBrowserProject(GUEST_OWNER);
    } catch (error) {
      console.error(error);
    }
    toast(signInSummary(summary, Logic.hasContent(base)));
  }
}

async function loadDestinationProject() {
  if (session.mode === "indexeddb") return loadBrowserProject(session.staticUser.id);
  return fetchJson("/api/project");
}

/* Bring work that an earlier visit saved without signing in into the current account or profile. */
async function adoptStoredGuestWork() {
  let stored = null;
  try {
    stored = await loadBrowserProject(GUEST_OWNER);
  } catch {
    return;
  }
  if (stored && Logic.hasContent(stored)) await adoptWork(snapshotProject(), stored);
}

/* Called once credentials are accepted, in every account mode. */
async function completeSignIn(user) {
  const priorTarget = session.target;
  const previous = session.user;
  if (priorTarget === "expired" && previous && previous.id && user && user.id && previous.id !== user.id) {
    // Someone else signed in on this page: don't mix their work with the previous person's.
    window.location.reload();
    return;
  }
  // Make sure the latest work done without an account is stored before switching.
  if (priorTarget === "guest") await saveProject();
  let carried = (priorTarget === "guest" || priorTarget === "memory") && Logic.hasContent(state) ? snapshotProject() : null;
  session.user = { ...(priorTarget === "expired" && previous ? previous : {}), ...(user || {}) };
  session.target = session.mode === "indexeddb" ? "profile" : "account";
  if (session.mode !== "indexeddb") {
    try {
      await loadCurrentUser();
    } catch (error) {
      console.error(error);
    }
  }
  clearTimeout(sync.timer);
  sync.retryDelay = 0;
  sync.blocked = null;
  hideAuthPage();
  renderAccountControls();
  if (priorTarget === "expired") {
    // The same person signed in again: keep the unsaved work and save it.
    if (sync.dirty) await saveProject({ force: true });
    else setStatus(savedLabel());
    return;
  }
  setStatus("Opening your project…", "pending");
  let destination;
  let unsynced = false;
  try {
    if (session.mode === "cloud") {
      const opened = await openCloudProject();
      destination = opened.newer || opened.project;
      unsynced = opened.unsynced && !opened.newer;
      // Changes this device made while signed out of a newer account copy come along like browser work.
      if (opened.newer) carried = carried ? Logic.mergeProjects(opened.project, carried, questionBank).project : opened.project;
    } else {
      destination = await loadDestinationProject();
    }
  } catch (error) {
    console.error(error);
    // Everything done so far is stored in this browser; a reload adopts it.
    window.location.reload();
    return;
  }
  await adoptWork(destination, carried);
  if (unsynced && !sync.dirty) markDirty();
  renderAccountControls();
  await releaseGuestCapture();
}

/* After a session expired, keep editing with the work stored in this browser. */
async function continueAsGuest() {
  session.token = "";
  writeStorage(STORAGE_KEYS.token, null);
  session.user = null;
  session.target = "guest";
  sync.blocked = null;
  let stored = null;
  try {
    stored = await loadBrowserProject(GUEST_OWNER);
  } catch (error) {
    console.error(error);
    session.target = "memory";
  }
  let project = snapshotProject();
  if (stored && Logic.hasContent(stored)) project = Logic.mergeProjects(project, stored, questionBank).project;
  replaceProject({ ...project, revision: stored ? stored.revision : 0 });
  sync.dirty = true;
  renderAll();
  renderAccountControls();
  if (session.target === "memory") {
    blockStorage();
    return;
  }
  if (await saveProject({ force: true })) {
    toast("Your changes are saved in this browser. Sign in any time to move them to your account.");
  }
}

function blockStorage() {
  drafts.unavailable = true;
  sync.blocked = { kind: "storage", message: "Storage blocked" };
  setStatus(`Not saved — ${HERE} blocks storage`, "error");
  toast(session.mode === "indexeddb"
    ? "This browser is blocking site storage, so your work can't be kept. Allow site data for this page, or export your plan before leaving."
    : "This browser is blocking site storage, so your work can't be kept here. Sign in to save it to an account, or export your plan before leaving.");
}

function maybeOfferSignIn() {
  if ((Native.isNative && session.mode === "indexeddb") || session.target !== "guest" || !accountsEnabled() || !Logic.hasContent(state)) return;
  const dismissedAt = Number(readStorage(STORAGE_KEYS.promptDismissed) || 0);
  if (dismissedAt && Date.now() - dismissedAt < PROMPT_DISMISS_DAYS * 86400000) return;
  const browserOnly = session.mode === "indexeddb";
  $("#account-prompt-text").textContent = browserOnly ? PROMPT_COPY.indexeddb : PROMPT_COPY.account;
  $("#account-prompt-signin").textContent = browserOnly ? "Create a profile" : "Sign in to save it";
  $("#account-prompt").hidden = false;
}

function dismissAccountPrompt() {
  $("#account-prompt").hidden = true;
  writeStorage(STORAGE_KEYS.promptDismissed, String(Date.now()));
}

async function loadCurrentUser() {
  if (session.mode === "cloud") {
    const { data, error } = await session.supabase.auth.getUser();
    if (error || !data || !data.user) throw Object.assign(new Error("Session expired"), { status: 401 });
    session.user = { ...(session.user || {}), id: data.user.id, email: data.user.email || "", is_admin: false };
    return;
  }
  const response = await apiFetch("/api/me");
  if (response.status === 401) throw Object.assign(new Error("Session expired"), { status: 401 });
  if (!response.ok) throw new Error("Could not verify the current account.");
  const me = await response.json();
  session.user = { ...(session.user || {}), id: me.user_id, email: me.email, is_admin: Boolean(me.is_admin) };
}

function credentials() {
  return { email: $("#auth-email").value.trim(), password: $("#auth-password").value };
}

async function builtinAuth(path, { email, password }) {
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  let result = {};
  try {
    result = await response.json();
  } catch {
    result = {};
  }
  if (!response.ok) {
    const detail = Array.isArray(result.detail) ? "Enter a valid email and a password of at least 8 characters." : result.detail;
    throw new Error(detail || "The request could not be completed.");
  }
  session.token = result.access_token;
  writeStorage(STORAGE_KEYS.token, session.token);
  return result.user;
}

/* Supabase's messages, in plain words where its email limits are the cause. */
function authErrorMessage(error) {
  const code = String((error && (error.code || error.error_code)) || "");
  const where = Native.isNative ? "on this device" : "in this browser";
  const others = visibleProviderNames();
  const instead = others ? ` Sign in with ${others}, or keep planning without an account: your work stays saved ${where}.` : ` You can keep planning without an account: your work stays saved ${where}.`;
  if (code === "email_address_not_authorized") return `This site can't send sign-up or sign-in emails to that address yet.${instead}`;
  if (code === "over_email_send_rate_limit") return `This site has sent too many emails in the last hour. Try again later.${instead}`;
  return (error && error.message) || "Something went wrong. Try again.";
}

function visibleProviderNames() {
  const names = Array.from(document.querySelectorAll("[data-provider]")).filter((button) => !button.hidden).map((button) => button.textContent.trim());
  return names.length > 1 ? `${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}` : names[0] || "";
}

function supabaseUnavailable() {
  if (!usesSupabase() || session.supabase) return false;
  setAuthMessage("Sign-in is unavailable right now because the authentication library could not be loaded. Your work is still saved in this browser.", true);
  return true;
}

async function handleSignIn(event) {
  event.preventDefault();
  const { email, password } = credentials();
  if (!email || password.length < 8) {
    setAuthMessage("Enter your email and a password of at least 8 characters.", true);
    return;
  }
  if (supabaseUnavailable()) return;
  setAuthMessage("Signing in…");
  try {
    if (session.mode === "indexeddb") {
      await startProfileSession(await staticLogin(email, password));
    } else if (session.mode === "builtin") {
      await completeSignIn(await builtinAuth("/api/auth/login", { email, password }));
    } else if (usesSupabase()) {
      const { error } = await session.supabase.auth.signInWithPassword({ email, password });
      if (error) setAuthMessage(authErrorMessage(error), true);
    }
  } catch (error) {
    setAuthMessage(error.message || "Could not sign in.", true);
  }
}

async function handleRegister() {
  const { email, password } = credentials();
  if (!email || password.length < 8) {
    setAuthMessage("Enter an email and a password of at least 8 characters.", true);
    return;
  }
  if (supabaseUnavailable()) return;
  setAuthMessage("Creating your account…");
  try {
    if (session.mode === "indexeddb") {
      await startProfileSession(await staticRegister(email, password));
    } else if (session.mode === "builtin") {
      await completeSignIn(await builtinAuth("/api/auth/register", { email, password }));
    } else if (usesSupabase()) {
      const { data, error } = await session.supabase.auth.signUp({ email, password, options: { emailRedirectTo: session.authRedirectUrl } });
      if (error) setAuthMessage(authErrorMessage(error), true);
      // With email confirmation off, the account is signed in at once (and the dialog closes).
      else if (!data || !data.session) {
        setAuthMessage(`Account created. Check your email to confirm it, then sign in. Your work stays saved ${Native.isNative ? "on this device" : "in this browser"} meanwhile.`);
      }
    }
  } catch (error) {
    setAuthMessage(error.message || "Could not create the account.", true);
  }
}

async function handleMagicLink() {
  const { email } = credentials();
  if (!email) {
    setAuthMessage("Enter your email first.", true);
    return;
  }
  if (supabaseUnavailable()) return;
  try {
    const { error } = await session.supabase.auth.signInWithOtp({ email, options: { emailRedirectTo: session.authRedirectUrl } });
    setAuthMessage(error ? authErrorMessage(error) : `Sign-in link sent. Open it on this ${Native.isNative ? "device" : "device and browser"}; your work stays saved here meanwhile.`, Boolean(error));
  } catch (error) {
    setAuthMessage(error.message || "Could not send the magic link.", true);
  }
}

async function handleOAuth(button) {
  if (supabaseUnavailable()) return;
  // Store the latest work first: the provider's sign-in page replaces this one.
  await saveProject();
  setAuthMessage(`Opening ${button.textContent.trim()} sign-in…`);
  try {
    // The Android app signs in in the system browser (providers refuse embedded pages) and returns by link.
    const external = Native.isNative && Native.shell;
    const { data, error } = await session.supabase.auth.signInWithOAuth({
      provider: button.dataset.provider,
      options: { redirectTo: session.authRedirectUrl, skipBrowserRedirect: Boolean(external) },
    });
    if (error) setAuthMessage(error.message, true);
    else if (external && data && data.url) {
      await Native.shell.openExternal({ url: data.url });
      setAuthMessage(`Finish signing in with ${button.textContent.trim()} in the browser; you'll come back here.`);
    }
  } catch (error) {
    setAuthMessage(error.message || `${button.textContent.trim()} sign-in could not start.`, true);
  }
}

async function signOut() {
  if (appLoaded && !(await saveProject())) {
    const discard = window.confirm("Some changes have not been saved. Sign out anyway and lose them?");
    if (!discard) return;
  }
  sync.dirty = false;
  session.signingOut = true;
  try {
    if (session.mode === "builtin" && session.token) {
      await apiFetch("/api/auth/logout", { method: "POST" });
    } else if (usesSupabase() && session.supabase) {
      await session.supabase.auth.signOut();
    }
    // The account's copy on this device goes too: the next person here starts fresh.
    const copy = session.mode === "cloud" && isSignedIn() ? cloudCopyOwner() : null;
    if (copy) await deleteBrowserProject(copy);
  } catch (error) {
    console.error(error);
  }
  writeStorage(STORAGE_KEYS.token, null);
  writeStorage(STORAGE_KEYS.staticEmail, null);
  // Reloading removes this person's project from the page; the next visitor starts fresh.
  window.location.reload();
}

// ---------------------------------------------------------------------------
// Browser storage (IndexedDB): projects of visitors who have not signed in,
// and the browser-only profiles of the static demo.
// ---------------------------------------------------------------------------

function openStaticAuthDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("novel-architect-auth", 1);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains("users")) database.createObjectStore("users", { keyPath: "email" });
      if (!database.objectStoreNames.contains("projects")) database.createObjectStore("projects", { keyPath: "ownerId" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function staticDatabaseRequest(database, storeName, mode, operation) {
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(storeName, mode);
    const request = operation(transaction.objectStore(storeName));
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function withStaticDatabase(work) {
  const database = await openStaticAuthDatabase();
  try {
    return await work(database);
  } finally {
    database.close();
  }
}

function bytesToBase64(bytes) {
  return btoa(String.fromCharCode(...new Uint8Array(bytes)));
}

function base64ToBytes(value) {
  return Uint8Array.from(atob(value), (character) => character.charCodeAt(0));
}

async function hashStaticPassword(password, salt) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt, iterations: 150000, hash: "SHA-256" }, key, 256);
  return bytesToBase64(bits);
}

async function staticRegister(email, password) {
  const normalized = email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) throw new Error("Enter a valid email address.");
  if (password.length < 8 || password.length > 200) throw new Error("Password must be between 8 and 200 characters.");
  return withStaticDatabase(async (database) => {
    const existing = await staticDatabaseRequest(database, "users", "readonly", (store) => store.get(normalized));
    if (existing) throw new Error(`A profile with this email already exists on ${HERE}.`);
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const user = {
      email: normalized,
      id: newId(),
      salt: bytesToBase64(salt),
      passwordHash: await hashStaticPassword(password, salt),
      createdAt: new Date().toISOString(),
    };
    await staticDatabaseRequest(database, "users", "readwrite", (store) => store.add(user));
    return user;
  });
}

async function staticLogin(email, password) {
  const normalized = email.trim().toLowerCase();
  return withStaticDatabase(async (database) => {
    const user = await staticDatabaseRequest(database, "users", "readonly", (store) => store.get(normalized));
    if (!user) throw new Error("Invalid email or password.");
    const candidate = await hashStaticPassword(password, base64ToBytes(user.salt));
    if (candidate !== user.passwordHash) throw new Error("Invalid email or password.");
    return user;
  });
}

async function loadStaticAuthSession() {
  const email = readStorage(STORAGE_KEYS.staticEmail);
  if (!email) return null;
  const user = await withStaticDatabase((database) => staticDatabaseRequest(database, "users", "readonly", (store) => store.get(email)));
  return user || null;
}

async function loadBrowserProject(ownerId) {
  const record = await withStaticDatabase((database) => staticDatabaseRequest(database, "projects", "readonly", (store) => store.get(ownerId)));
  if (!record) return null;
  return { ...record.data, revision: record.revision || 1, saved_at: record.updatedAt || null };
}

async function deleteBrowserProject(ownerId) {
  await withStaticDatabase((database) => staticDatabaseRequest(database, "projects", "readwrite", (store) => store.delete(ownerId)));
}

/* Store a project in IndexedDB, refusing the write if another tab saved first. */
async function saveBrowserProject(ownerId, project) {
  const email = session.staticUser && session.staticUser.id === ownerId ? session.staticUser.email : null;
  return withStaticDatabase((database) => new Promise((resolve, reject) => {
    const transaction = database.transaction("projects", "readwrite");
    const store = transaction.objectStore("projects");
    let saved = null;
    const read = store.get(ownerId);
    read.onsuccess = () => {
      const existing = read.result;
      const currentRevision = existing ? existing.revision || 1 : 0;
      if (Number.isInteger(project.revision) && project.revision !== currentRevision) {
        const current = existing ? { ...existing.data, revision: currentRevision, saved_at: existing.updatedAt || null } : Logic.emptyProject();
        transaction.abort();
        reject(Object.assign(new Error("conflict"), { conflict: true, current }));
        return;
      }
      const data = { ...project };
      delete data.revision;
      delete data.saved_at;
      const updatedAt = new Date().toISOString();
      saved = { ...data, revision: currentRevision + 1, saved_at: updatedAt };
      store.put({ ownerId, email, data, revision: currentRevision + 1, updatedAt });
    };
    transaction.oncomplete = () => resolve(saved);
    transaction.onerror = () => reject(transaction.error);
  }));
}

/*
 * The first version of the demo kept one project in localStorage. It becomes
 * the project of a visitor who has not signed in (a backup copy is kept).
 */
async function importLegacyIntoGuest() {
  const legacy = readStorage(STORAGE_KEYS.legacyProject);
  if (!legacy) return null;
  let project;
  try {
    project = JSON.parse(legacy);
  } catch {
    return null;
  }
  if (!project || typeof project !== "object") return null;
  replaceProject({ ...project, revision: 0 });
  const saved = await saveBrowserProject(GUEST_OWNER, projectPayload());
  writeStorage(STORAGE_KEYS.migratedProject, legacy);
  writeStorage(STORAGE_KEYS.legacyProject, null);
  return saved;
}

// ---------------------------------------------------------------------------
// Start-up
// ---------------------------------------------------------------------------

function loadScript({ src, integrity }) {
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = src;
    if (integrity) {
      script.integrity = integrity;
      script.crossOrigin = "anonymous";
    }
    script.onload = resolve;
    script.onerror = () => reject(new Error(`Could not load ${src}`));
    document.head.append(script);
  });
}

async function fetchJson(url) {
  const response = await apiFetch(url);
  if (!response.ok) throw Object.assign(new Error(`${url} returned ${response.status}`), { status: response.status });
  return response.json();
}

let applicationLoading = null;

/* Load questions, stages, and (for accounts and the local server) the project, then render. */
function loadApplication() {
  if (!applicationLoading) {
    applicationLoading = loadApplicationOnce().finally(() => { applicationLoading = null; });
  }
  return applicationLoading;
}

async function loadApplicationOnce() {
  if (appLoaded) return;
  const staticFiles = serverless();
  const fromServer = (session.target === "account" && session.mode !== "cloud") || session.target === "local";
  const [questions, stageList, project] = await Promise.all([
    fetchJson(staticFiles ? "./questions.json" : "/api/questions"),
    fetchJson(staticFiles ? "./stages.json" : "/api/stages"),
    fromServer ? fetchJson("/api/project") : Promise.resolve(null),
  ]);
  questionBank = questions;
  stages = stageList;
  if (project) replaceProject(project);
  appLoaded = true;
  sync.dirty = false;
  activeStage = -1;
  renderAll();
  renderAccountControls();
  setStatus(savedLabel());
}

async function detectMode() {
  // The Android app has no server of its own.
  if (Native.isNative) return serverlessMode();
  let response;
  try {
    response = await fetch("/api/config", { cache: "no-store" });
  } catch {
    return { mode: "unreachable" };
  }
  // Static hosting has no API: /api/config is missing (or answered with a page).
  if (response.status === 404) return serverlessMode();
  if (!response.ok) return { mode: "unreachable" };
  let config;
  try {
    config = await response.json();
  } catch {
    return serverlessMode();
  }
  const mode = config.auth_mode || (config.supabase_configured ? "supabase" : "local");
  return { mode, config };
}

/* Without a server: Supabase accounts when supabase-config.json is filled in, else on-device profiles. */
async function serverlessMode() {
  const config = await loadCloudConfig();
  return config ? { mode: "cloud", config } : { mode: "indexeddb" };
}

async function loadCloudConfig() {
  let config;
  try {
    const response = await fetch(CLOUD_CONFIG_URL, { cache: "no-store" });
    if (!response.ok) return null;
    config = await response.json();
  } catch {
    return null;
  }
  const url = String((config && config.supabase_url) || "").trim().replace(/\/+$/, "");
  const key = String((config && (config.supabase_anon_key || config.supabase_publishable_key)) || "").trim();
  // HTTPS, or plain HTTP on this computer for development.
  if (!key || !/^(https:\/\/[^/\s]+|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?)$/.test(url)) return null;
  return { supabase_url: url, supabase_anon_key: key, oauth_providers: String(config.oauth_providers || "") };
}

/* Not signed in: plan right away, with the project kept in this browser. */
async function startGuestSession(notice) {
  session.target = "guest";
  let project = null;
  try {
    project = (await loadBrowserProject(GUEST_OWNER)) || (await importLegacyIntoGuest());
  } catch (error) {
    console.error(error);
    session.target = "memory";
  }
  replaceProject(project || Logic.emptyProject());
  await loadApplication();
  if (session.target === "memory") {
    blockStorage();
    return;
  }
  await recoverDrafts();
  if (notice) toast(notice);
}

async function startAccountSession() {
  session.target = "account";
  let opened = null;
  try {
    if (session.mode === "cloud") {
      opened = await openCloudProject();
      replaceProject(opened.project);
    }
    await loadApplication();
  } catch (error) {
    if (error.status !== 401) throw error;
    session.token = "";
    writeStorage(STORAGE_KEYS.token, null);
    await startGuestSession("Your session expired, so you're working without signing in. Sign in to open your account's project.");
    return;
  }
  if (opened && opened.newer) {
    // This device changed the project while the account's copy also moved on: the writer chooses.
    sync.dirty = true;
    showConflict(opened.newer);
  } else if (opened && opened.unsynced) {
    markDirty();
  }
  if (opened && opened.offline) {
    setStatus(opened.unsynced ? "Offline — saved on this device" : "Offline — opened from this device", "pending");
    toast("You're offline, so your project opened from this device. Changes are kept here and sync when you're back online.");
  }
  await recoverDrafts();
  await adoptStoredGuestWork();
  renderAccountControls();
  await releaseGuestCapture();
}

/* A browser-only profile (static demo): at start-up, or right after signing in. */
async function startProfileSession(user, { atStartup = false } = {}) {
  session.staticUser = user;
  writeStorage(STORAGE_KEYS.staticEmail, user.email);
  if (!atStartup) {
    await completeSignIn({ id: user.id, email: user.email });
    return;
  }
  session.target = "profile";
  session.user = { id: user.id, email: user.email };
  replaceProject((await loadBrowserProject(user.id)) || Logic.emptyProject());
  await loadApplication();
  await recoverDrafts();
  await adoptStoredGuestWork();
  renderAccountControls();
  await releaseGuestCapture();
}

async function initializeBuiltin() {
  session.token = readStorage(STORAGE_KEYS.token) || "";
  if (!session.token) {
    await startGuestSession();
    return;
  }
  try {
    await loadCurrentUser();
  } catch (error) {
    if (error.status === 401) {
      session.token = "";
      writeStorage(STORAGE_KEYS.token, null);
      await startGuestSession("Your session expired, so you're working without signing in. Sign in to open your account's project.");
    } else {
      setStatus("Server unavailable", "error");
      toast("Your account could not be checked right now. Refresh the page in a moment.");
    }
    return;
  }
  await startAccountSession();
}

async function initializeSupabase(config) {
  const cloud = session.mode === "cloud";
  if (cloud) $("#export-pdf").textContent = "↓  Print or save as PDF";
  session.authRedirectUrl = Native.isNative
    ? NATIVE_AUTH_CALLBACK
    : config.public_app_url || `${window.location.origin}${window.location.pathname}`;
  showProviders(String(config.oauth_providers || "").split(","));
  // Unless the config names them, offer the providers turned on in the Supabase dashboard.
  if (cloud && !String(config.oauth_providers || "").trim()) detectProviders(config);
  // A sign-in that came back with an error (for example, cancelled at the provider).
  const returnedError = Native.isNative ? "" : takeAuthCallbackError();
  try {
    if (!window.supabase) await loadScript(cloud ? SUPABASE_LOCAL_SDK : SUPABASE_SDK);
  } catch (error) {
    // Planning still works; signing in waits until the library can load.
    console.error(error);
    await startGuestSession();
    return;
  }
  session.supabase = window.supabase.createClient(config.supabase_url, config.supabase_anon_key, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      // The app receives sign-in links itself (listenForNativeSignIn).
      detectSessionInUrl: !Native.isNative,
      ...(cloud ? { flowType: "pkce" } : {}),
    },
  });
  session.supabase.auth.onAuthStateChange((event, authSession) => {
    session.token = (authSession && authSession.access_token) || "";
    if (event === "SIGNED_OUT") {
      // Signed out elsewhere or the sign-in expired: keep the work and ask to sign in again.
      if (appLoaded && isSignedIn() && !session.signingOut) sessionExpired();
      return;
    }
    if (authSession && event === "SIGNED_IN" && !isSignedIn() && appLoaded) {
      // Defer so Supabase finishes its own bookkeeping before we call the API.
      setTimeout(() => completeSignIn({ id: authSession.user.id, email: authSession.user.email }), 0);
    }
  });
  if (cloud && Native.isNative) await listenForNativeSignIn();
  const { data, error } = await session.supabase.auth.getSession();
  session.token = (data.session && data.session.access_token) || "";
  let user = data.session ? { id: data.session.user.id, email: data.session.user.email } : null;
  // Offline with an expired token: open the account's copy on this device; Supabase refreshes the sign-in once online.
  if (!user && cloud && error && (error.name === "AuthRetryableFetchError" || !error.status)) user = storedSupabaseUser();
  // A sign-in link from another browser carries a code this browser cannot use (no PKCE verifier).
  const strandedCode = !user && cloud && !Native.isNative && takeStrandedSignInCode();
  if (!user) {
    await startGuestSession();
    if (returnedError) showAuthPage(`Sign-in did not finish: ${returnedError}`, { error: true });
    else if (strandedCode) {
      showAuthPage("This sign-in link was opened in a different browser from the one that asked for it. Open it there, or sign in here with your password or a new link.", { error: true });
    }
    return;
  }
  session.user = user;
  await startAccountSession();
}

function showProviders(names) {
  const providers = names.map((provider) => String(provider).trim()).filter(Boolean);
  document.querySelectorAll("[data-provider]").forEach((button) => {
    button.hidden = !providers.includes(button.dataset.provider);
  });
}

/* Ask Supabase which sign-in providers are on (its public settings), so the buttons follow the dashboard. */
async function detectProviders(config) {
  try {
    const response = await fetch(`${config.supabase_url}/auth/v1/settings`, { headers: { apikey: config.supabase_anon_key }, cache: "no-store" });
    if (!response.ok) return;
    const settings = await response.json();
    const external = (settings && settings.external) || {};
    showProviders(Object.keys(external).filter((provider) => external[provider] === true));
  } catch (error) {
    // Offline: email sign-in stays available; the buttons appear on the next start.
    console.error(error);
  }
}

/* Remove an OAuth or email-link error from the address and return its message. */
function takeAuthCallbackError() {
  const page = `${window.location.origin}${window.location.pathname}`;
  const callback = Logic.parseAuthCallback(window.location.href, page);
  if (!callback || !callback.error) return "";
  const url = new URL(window.location.href);
  ["error", "error_code", "error_description", "sb_flow_id"].forEach((name) => url.searchParams.delete(name));
  url.hash = "";
  window.history.replaceState(window.history.state, "", url.toString());
  return callback.error;
}

function takeStrandedSignInCode() {
  const url = new URL(window.location.href);
  if (!url.searchParams.has("code")) return false;
  url.searchParams.delete("code");
  url.searchParams.delete("sb_flow_id");
  window.history.replaceState(window.history.state, "", url.toString());
  return true;
}

/* Android: Supabase sends the browser back to io.github.jonathanjiwu.novelarchitect://login-callback. */
async function listenForNativeSignIn() {
  if (!Native.app) return;
  Native.app.addListener("appUrlOpen", (event) => {
    finishNativeSignIn(event && event.url);
  });
  try {
    // The app may have been started by the sign-in link itself.
    const launch = await Native.app.getLaunchUrl();
    if (launch && launch.url) await finishNativeSignIn(launch.url);
  } catch (error) {
    console.error(error);
  }
}

async function finishNativeSignIn(url) {
  const callback = Logic.parseAuthCallback(url, NATIVE_AUTH_CALLBACK);
  if (!callback || !session.supabase) return;
  if (callback.error) {
    showAuthPage(`Sign-in did not finish: ${callback.error}`, { error: true });
    return;
  }
  // Android reports the link that started the app again after every reload: use each code once.
  if (!callback.code || readStorage(STORAGE_KEYS.handledSignInCode) === callback.code) return;
  writeStorage(STORAGE_KEYS.handledSignInCode, callback.code);
  if ($("#auth-dialog").open) setAuthMessage("Signing in…");
  const { error } = await session.supabase.auth.exchangeCodeForSession(callback.code, callback.flowId ? { flowId: callback.flowId } : undefined);
  // On success Supabase reports SIGNED_IN, which opens the account (onAuthStateChange above).
  if (error) showAuthPage(`Sign-in did not finish: ${error.message}`, { error: true });
}

async function initializeStatic() {
  $("#export-pdf").textContent = "↓  Print or save as PDF";
  if (Native.isNative) {
    // On-device profiles in the app are called profiles, not accounts.
    $("#login-button").textContent = "Profiles";
    $("#drawer-login").textContent = "Profiles";
  }
  let user = null;
  try {
    user = await loadStaticAuthSession();
  } catch (error) {
    console.error(error);
  }
  if (user) await startProfileSession(user, { atStartup: true });
  else await startGuestSession();
}

function bindUi() {
  renderStatusLegend();
  $("#project-title").addEventListener("input", () => {
    state.title = $("#project-title").value;
    journal("title", state.title);
    markDirty();
  });
  $("#project-title").addEventListener("blur", () => {
    if (!state.title.trim()) {
      state.title = Logic.UNTITLED_TITLE;
      $("#project-title").value = state.title;
      journal("title", state.title);
      markDirty();
    }
  });
  $("#idea-text").addEventListener("input", () => {
    journalCapture();
    fitTextarea($("#idea-text"));
  });
  $("#capture-expand").addEventListener("click", openCaptureEditor);
  // The brand is the way home: show the idea inbox instead of reloading the page.
  document.querySelector(".brand").addEventListener("click", (event) => {
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    closeDrawer();
    showInbox();
  });
  $("#editor-text").addEventListener("input", onEditorInput);
  $("#editor-done").addEventListener("click", closeEditor);
  $("#editor-dialog").addEventListener("close", () => {
    if (!$("#editor-dialog").open) finishEditing();
  });
  $("#menu-button").addEventListener("click", () => (isDrawerOpen() ? closeDrawer() : openDrawer()));
  $("#drawer-close").addEventListener("click", () => closeDrawer({ returnFocus: true }));
  $("#drawer-scrim").addEventListener("click", () => closeDrawer());
  phoneLayout.addEventListener("change", () => {
    if (!phoneLayout.matches) closeDrawer();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && isDrawerOpen()) closeDrawer({ returnFocus: true });
  });
  $("#drawer-login").addEventListener("click", () => {
    closeDrawer();
    showAuthPage("");
  });
  $("#drawer-sign-out").addEventListener("click", () => {
    closeDrawer();
    signOut();
  });
  $("#add-idea").addEventListener("click", addIdea);
  $("#idea-text").addEventListener("keydown", (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") addIdea();
  });
  $("#add-material").addEventListener("click", () => {
    const textarea = $("#idea-text");
    if (!textarea.value.trim()) {
      textarea.focus();
      toast("Paste some material before importing it.");
      return;
    }
    const result = importMaterial(textarea.value, "Pasted material");
    if (result.added) {
      textarea.value = "";
      journalCapture();
      fitTextarea(textarea);
    }
    toast(importSummary(result.added, result.problem ? [result.problem] : []));
  });
  $("#material-file").addEventListener("change", async (event) => {
    const files = Array.from(event.target.files || []);
    event.target.value = "";
    await importFiles(files);
  });
  $("#overview-button").addEventListener("click", () => {
    closeDrawer();
    showOverview();
  });
  $("#admin-button").addEventListener("click", () => {
    closeDrawer();
    showAdmin();
  });
  $("#refresh-admin").addEventListener("click", loadAdminProjects);
  $("#text-size-select").addEventListener("change", (event) => applyTextSize(event.target.value));
  $("#theme-select").addEventListener("change", (event) => {
    state.theme = event.target.value;
    applyTheme();
    markDirty();
  });
  $("#overview-search").addEventListener("input", renderOverview);
  $("#overview-filter").addEventListener("change", renderOverview);
  $("#export-markdown").addEventListener("click", (event) => {
    event.preventDefault();
    closeDrawer();
    exportPlan("markdown");
  });
  $("#export-pdf").addEventListener("click", (event) => {
    event.preventDefault();
    closeDrawer();
    exportPlan("pdf");
  });
  $("#previous-stage").addEventListener("click", () => showStage(Math.max(0, activeStage - 1)));
  $("#next-stage").addEventListener("click", () => (activeStage === stages.length - 1 ? showInbox() : showStage(activeStage + 1)));
  $("#continue-planning").addEventListener("click", continuePlanning);
  $("#stage-readiness-link").addEventListener("click", () => showOverview({ focusReadiness: true }));
  $("#conflict-load").addEventListener("click", () => resolveConflict(false));
  $("#conflict-keep").addEventListener("click", () => resolveConflict(true));

  $("#login-button").addEventListener("click", () => showAuthPage(""));
  $("#account-prompt-signin").addEventListener("click", () => showAuthPage(""));
  $("#account-prompt-dismiss").addEventListener("click", dismissAccountPrompt);
  $("#auth-form").addEventListener("submit", handleSignIn);
  $("#sign-up").addEventListener("click", handleRegister);
  $("#magic-link").addEventListener("click", handleMagicLink);
  $("#auth-continue").addEventListener("click", hideAuthPage);
  $("#auth-close").addEventListener("click", hideAuthPage);
  $("#auth-dialog").addEventListener("close", onAuthDialogClosed);
  document.querySelectorAll("[data-provider]").forEach((button) => button.addEventListener("click", () => handleOAuth(button)));
  $("#sign-out").addEventListener("click", signOut);

  window.addEventListener("beforeunload", (event) => {
    if (!hasUnsavedWork()) return;
    event.preventDefault();
    event.returnValue = "";
  });
  // Save at once when the page is hidden, closed, or frozen (switching apps, closing the tab).
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flushPendingSave();
  });
  window.addEventListener("pagehide", () => {
    flushPendingSave();
  });
  document.addEventListener("freeze", () => {
    flushPendingSave();
  });
  window.addEventListener("online", () => {
    if (appLoaded && sync.dirty && !sync.blocked) saveProject();
  });
}

/* The Android app: Back button, saving when the app is paused, and app-specific wording. */
function setupNativeShell() {
  document.documentElement.dataset.platform = "android";
  $("#android-app-link").hidden = true;
  // Older Android versions don't label Markdown files as text; the importer still refuses binary files.
  $("#material-file").setAttribute("accept", "text/*,.md,.markdown,.txt,application/octet-stream");
  if (Native.app) {
    Native.app.addListener("backButton", () => {
      handleNativeBack();
    });
    Native.app.addListener("pause", () => {
      flushPendingSave();
    });
    Promise.resolve(Native.app.getInfo())
      .then((info) => {
        if (!info || !info.version) return;
        $("#app-version").textContent = `Novel Architect ${info.version} for Android`;
        $("#app-version").hidden = false;
      })
      .catch((error) => console.error(error));
  }
  // Ask the system to keep this app's storage even when the device runs low on space.
  if (navigator.storage && typeof navigator.storage.persist === "function") {
    navigator.storage.persist().catch(() => {});
  }
}

async function initialize() {
  const storedTheme = readStorage(STORAGE_KEYS.theme);
  if (Logic.THEMES.includes(storedTheme)) {
    state.theme = storedTheme;
    document.documentElement.dataset.theme = storedTheme;
  }
  applySystemColors(Logic.THEMES.includes(storedTheme) ? storedTheme : "dark");
  applyTextSize(readStorage(STORAGE_KEYS.textSize));
  if (Native.isNative) setupNativeShell();
  bindUi();
  setStatus("Loading project…", "pending");
  const { mode, config } = await detectMode();
  if (mode === "unreachable") {
    setStatus("Server unavailable", "error");
    toast("The server could not be reached. Check your connection and refresh the page.");
    return;
  }
  session.mode = mode;
  document.documentElement.dataset.storage = mode;
  renderAccountControls();
  try {
    if (mode === "indexeddb") await initializeStatic();
    else if (mode === "builtin") await initializeBuiltin();
    else if (mode === "supabase" || mode === "cloud") await initializeSupabase(config);
    else {
      session.target = "local";
      await loadApplication();
      await recoverDrafts();
    }
  } catch (error) {
    console.error(error);
    setStatus("Could not load project", "error");
    toast("The project could not be loaded. Check your connection and refresh the page.");
  }
}

initialize();
