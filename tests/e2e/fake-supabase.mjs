// A small stand-in for a Supabase project, for browser tests of accounts without
// a server (the website and the Android app with web/supabase-config.json set).
// It answers the parts of the HTTP API that supabase-js 2 uses: Auth (sign-up,
// password sign-in, refresh, PKCE code exchange, sign-in links, OAuth with a
// pretend provider, sign-out) and the two database functions the app calls.
// The real functions and Row Level Security are tested on PostgreSQL in
// tests/test_supabase_schema.py; this keeps their contract in memory.
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import http from "node:http";

const MAX_PROJECT_BYTES = 2000000;

export async function startFakeSupabase({ providers = ["github", "google"] } = {}) {
  const secret = randomBytes(32);
  const users = new Map(); // email -> user
  const refreshTokens = new Map(); // token -> user id
  const authCodes = new Map(); // code -> { userId, challenge }
  const linkTokens = new Map(); // token -> { userId, challenge, redirectTo }
  const oauthStates = new Map(); // state -> { provider, redirectTo, challenge }
  const projects = new Map(); // user id -> row
  const revoked = new Set(); // user ids whose access tokens are refused
  const mail = []; // { email, type, link }
  const calls = []; // { method, path }
  // deliverableEmails: like Supabase's built-in email, which only reaches the project's own team.
  const fake = { autoconfirm: true, providers: [...providers], deliverableEmails: null, users, projects, mail, calls };

  const b64 = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const now = () => Math.floor(Date.now() / 1000);

  function accessToken(user) {
    const header = b64({ alg: "HS256", typ: "JWT" });
    const payload = b64({
      sub: user.id, email: user.email, role: "authenticated", aud: "authenticated",
      iat: now(), exp: now() + 3600, session_id: randomUUID(), is_anonymous: false,
    });
    const signature = createHmac("sha256", secret).update(`${header}.${payload}`).digest("base64url");
    return `${header}.${payload}.${signature}`;
  }

  function userFromRequest(request) {
    const token = String(request.headers.authorization || "").replace(/^Bearer /, "");
    const [header, payload, signature] = token.split(".");
    if (!signature) return null;
    const expected = createHmac("sha256", secret).update(`${header}.${payload}`).digest("base64url");
    if (signature !== expected) return null;
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (claims.exp < now() || revoked.has(claims.sub)) return null;
    return [...users.values()].find((user) => user.id === claims.sub) || null;
  }

  function userJson(user) {
    return {
      id: user.id, aud: "authenticated", role: "authenticated", email: user.email,
      email_confirmed_at: user.confirmedAt, confirmed_at: user.confirmedAt, phone: "",
      last_sign_in_at: new Date().toISOString(),
      app_metadata: { provider: user.provider, providers: [user.provider] },
      user_metadata: user.metadata, identities: [], created_at: user.createdAt, updated_at: user.createdAt,
      is_anonymous: false,
    };
  }

  function session(user) {
    revoked.delete(user.id);
    const refreshToken = randomBytes(16).toString("hex");
    refreshTokens.set(refreshToken, user.id);
    return {
      access_token: accessToken(user), token_type: "bearer", expires_in: 3600, expires_at: now() + 3600,
      refresh_token: refreshToken, user: userJson(user),
    };
  }

  function findOrCreate(email, { provider = "email", password = null, confirmed = false } = {}) {
    let user = users.get(email);
    if (!user) {
      const createdAt = new Date().toISOString();
      user = { id: randomUUID(), email, password, provider, metadata: {}, createdAt, confirmedAt: null };
      users.set(email, user);
    }
    if (confirmed && !user.confirmedAt) user.confirmedAt = new Date().toISOString();
    return user;
  }

  /* A PKCE code to send the browser back with (exchanged at /token?grant_type=pkce). */
  function codeFor(user, challenge) {
    const code = randomUUID();
    authCodes.set(code, { userId: user.id, challenge });
    return code;
  }

  function withParams(base, params) {
    const separator = base.includes("?") ? "&" : "?";
    return `${base}${separator}${new URLSearchParams(params)}`;
  }

  function refusesEmailTo(email) {
    return Array.isArray(fake.deliverableEmails) && !fake.deliverableEmails.includes(email);
  }

  function mailLink(user, type, challenge, redirectTo) {
    const token = randomBytes(12).toString("hex");
    linkTokens.set(token, { userId: user.id, challenge, redirectTo });
    const link = withParams(`${fake.url}/auth/v1/verify`, { token, type, redirect_to: redirectTo || "" });
    mail.push({ email: user.email, type, link });
  }

  const authError = (status, code, message) => [status, { code: status, error_code: code, msg: message }];

  /* The two database functions, as supabase_schema.sql defines them. */
  function saveMyProject(user, { expected_revision: expected, new_title: title, new_data: data }) {
    if (typeof title !== "string" || !title.trim() || title.length > 200) {
      return [400, { code: "22023", message: "The project name must have 1 to 200 characters." }];
    }
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      return [400, { code: "22023", message: "The project must be a JSON object." }];
    }
    if (Buffer.byteLength(JSON.stringify(data)) > MAX_PROJECT_BYTES) {
      return [400, { code: "54000", message: "The project is larger than 2 MB." }];
    }
    const stored = projects.get(user.id) || null;
    const time = new Date().toISOString();
    if (!expected) {
      if (stored) return [200, { ok: false, project: stored }];
      const row = { owner_id: user.id, title, data, revision: 1, created_at: time, updated_at: time };
      projects.set(user.id, row);
      return [200, { ok: true, project: row }];
    }
    if (!stored || stored.revision !== expected) return [200, { ok: false, project: stored }];
    const row = { ...stored, title, data, revision: stored.revision + 1, updated_at: time };
    projects.set(user.id, row);
    return [200, { ok: true, project: row }];
  }

  async function route(request, url, body) {
    const path = url.pathname;
    const query = url.searchParams;
    if (path === "/auth/v1/signup" && request.method === "POST") {
      if (users.has(body.email) && users.get(body.email).password) return authError(422, "user_already_exists", "User already registered");
      if (!body.password || body.password.length < 6) return authError(422, "weak_password", "Password should be at least 6 characters.");
      if (!fake.autoconfirm && refusesEmailTo(body.email)) return authError(400, "email_address_not_authorized", "Email address not authorized");
      const user = findOrCreate(body.email, { password: body.password, confirmed: fake.autoconfirm });
      user.password = body.password;
      if (fake.autoconfirm) return [200, session(user)];
      mailLink(user, "signup", body.code_challenge, query.get("redirect_to"));
      return [200, userJson(user)];
    }
    if (path === "/auth/v1/token" && request.method === "POST") {
      const grant = query.get("grant_type");
      if (grant === "password") {
        const user = users.get(body.email);
        if (!user || user.password !== body.password) return authError(400, "invalid_credentials", "Invalid login credentials");
        if (!user.confirmedAt) return authError(400, "email_not_confirmed", "Email not confirmed");
        return [200, session(user)];
      }
      if (grant === "refresh_token") {
        const userId = refreshTokens.get(body.refresh_token);
        refreshTokens.delete(body.refresh_token);
        const user = [...users.values()].find((candidate) => candidate.id === userId);
        if (!user || revoked.has(user.id)) return authError(400, "refresh_token_not_found", "Invalid Refresh Token: Refresh Token Not Found");
        return [200, session(user)];
      }
      if (grant === "pkce") {
        const entry = authCodes.get(body.auth_code);
        authCodes.delete(body.auth_code);
        const verifier = createHash("sha256").update(String(body.code_verifier || "")).digest("base64url");
        if (!entry || entry.challenge !== verifier) return authError(400, "bad_code_verifier", "code challenge does not match previously saved code verifier");
        return [200, session([...users.values()].find((candidate) => candidate.id === entry.userId))];
      }
      return authError(400, "unsupported_grant_type", "unsupported grant type");
    }
    if (path === "/auth/v1/settings" && request.method === "GET") {
      const external = { email: true, phone: false, anonymous_users: false };
      for (const name of ["apple", "facebook", "github", "gitlab", "google"]) external[name] = fake.providers.includes(name);
      return [200, { external, disable_signup: false, mailer_autoconfirm: fake.autoconfirm, phone_autoconfirm: false }];
    }
    if (path === "/auth/v1/user" && request.method === "GET") {
      const user = userFromRequest(request);
      return user ? [200, userJson(user)] : authError(403, "bad_jwt", "invalid JWT");
    }
    if (path === "/auth/v1/logout" && request.method === "POST") {
      const user = userFromRequest(request);
      if (user) {
        revoked.add(user.id);
        for (const [token, userId] of refreshTokens) if (userId === user.id) refreshTokens.delete(token);
      }
      return [204, null];
    }
    if (path === "/auth/v1/otp" && request.method === "POST") {
      if (refusesEmailTo(body.email)) return authError(400, "email_address_not_authorized", "Email address not authorized");
      const user = findOrCreate(body.email);
      mailLink(user, "magiclink", body.code_challenge, query.get("redirect_to"));
      return [200, {}];
    }
    if (path === "/auth/v1/verify" && request.method === "GET") {
      const entry = linkTokens.get(query.get("token"));
      linkTokens.delete(query.get("token"));
      const redirectTo = query.get("redirect_to") || "";
      if (!entry) {
        return [303, null, withParams(redirectTo, { error: "access_denied", error_code: "otp_expired", error_description: "Email link is invalid or has expired" })];
      }
      const user = [...users.values()].find((candidate) => candidate.id === entry.userId);
      user.confirmedAt = user.confirmedAt || new Date().toISOString();
      return [303, null, withParams(entry.redirectTo || redirectTo, { code: codeFor(user, entry.challenge) })];
    }
    if (path === "/auth/v1/authorize" && request.method === "GET") {
      const provider = query.get("provider");
      if (!fake.providers.includes(provider)) return authError(400, "validation_failed", "Unsupported provider: provider is not enabled");
      const state = randomUUID();
      oauthStates.set(state, { provider, redirectTo: query.get("redirect_to"), challenge: query.get("code_challenge") });
      return [302, null, `${fake.url}/__provider/${provider}?state=${state}`];
    }
    if (path.startsWith("/__provider/")) {
      // The pretend provider's consent page.
      const state = query.get("state");
      const html = `<!doctype html><title>Sign in with ${path.slice(12)}</title><h1>Pretend ${path.slice(12)}</h1>`
        + `<a id="approve" href="/auth/v1/callback?state=${state}&approve=1">Continue as reader</a> `
        + `<a id="deny" href="/auth/v1/callback?state=${state}&error=access_denied">Cancel</a>`;
      return [200, html, null, "text/html"];
    }
    if (path === "/auth/v1/callback" && request.method === "GET") {
      const flow = oauthStates.get(query.get("state"));
      oauthStates.delete(query.get("state"));
      if (!flow) return authError(400, "bad_oauth_state", "OAuth state is invalid");
      if (!query.get("approve")) {
        return [303, null, withParams(flow.redirectTo, { error: "access_denied", error_code: "provider_denied", error_description: "The provider sign-in was cancelled" })];
      }
      const user = findOrCreate(`${flow.provider}-reader@example.com`, { provider: flow.provider, confirmed: true });
      return [303, null, withParams(flow.redirectTo, { code: codeFor(user, flow.challenge) })];
    }
    if (path === "/rest/v1/rpc/save_my_project" && request.method === "POST") {
      const user = userFromRequest(request);
      if (!user) return [401, { code: "42501", message: "permission denied for function save_my_project" }];
      return saveMyProject(user, body || {});
    }
    if (path === "/rest/v1/rpc/load_my_project" && request.method === "POST") {
      const user = userFromRequest(request);
      if (!user) return [401, { code: "42501", message: "permission denied for function load_my_project" }];
      return [200, projects.get(user.id) || null];
    }
    return [404, { message: `No route ${request.method} ${path}` }];
  }

  const server = http.createServer(async (request, response) => {
    const origin = request.headers.origin;
    response.setHeader("Access-Control-Allow-Origin", origin || "*");
    response.setHeader("Vary", "Origin");
    response.setHeader("Access-Control-Allow-Headers", request.headers["access-control-request-headers"] || "*");
    response.setHeader("Access-Control-Allow-Methods", "GET, POST, PATCH, PUT, DELETE, OPTIONS");
    if (request.method === "OPTIONS") {
      response.writeHead(204).end();
      return;
    }
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const text = Buffer.concat(chunks).toString("utf8");
    const url = new URL(request.url, fake.url);
    calls.push({ method: request.method, path: url.pathname });
    let body = {};
    try {
      body = text ? JSON.parse(text) : {};
    } catch {
      body = {};
    }
    const [status, payload, location, type] = await route(request, url, body);
    if (location) response.setHeader("Location", location);
    if (status === 204 || payload === undefined) {
      response.writeHead(status).end();
      return;
    }
    if (type === "text/html") {
      response.writeHead(status, { "Content-Type": "text/html; charset=utf-8" }).end(payload);
      return;
    }
    response.writeHead(status, { "Content-Type": "application/json" }).end(payload === null && location ? "" : JSON.stringify(payload));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  fake.url = `http://127.0.0.1:${server.address().port}`;

  /** Refuse a user's tokens, as when they sign out everywhere or an administrator ends their session. */
  fake.revoke = (email) => {
    const user = users.get(email);
    revoked.add(user.id);
    for (const [token, userId] of refreshTokens) if (userId === user.id) refreshTokens.delete(token);
  };
  fake.projectOf = (email) => (users.has(email) ? projects.get(users.get(email).id) || null : null);
  fake.lastLink = (email, type) => [...mail].reverse().find((item) => item.email === email && (!type || item.type === type))?.link || null;
  fake.stop = () => new Promise((resolve) => server.close(resolve));
  return fake;
}
