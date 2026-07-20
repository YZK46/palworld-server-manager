// lib/auth.js
// Web-deployment auth: a single admin password gates every /api/* route and
// page behind a signed-cookie session. There is exactly one admin (no user
// list, no roles) because the desktop app this grew from had no auth at all -
// the goal is "stop strangers on the internet from controlling the server",
// not a multi-tenant model.
//
// Storage: the password hash + salt live in registry.sqlite (table `auth`,
// single row id=1), created by lib/db.js's migration. The session is stateless
// - a signed cookie - so restarting the manager never kicks the logged-in
// browser out, and there's no session table to prune.
//
// No new dependencies: scrypt and HMAC both come from node:crypto.
const crypto = require("crypto");
const path = require("path");
const fs = require("fs");
const { P } = require("./paths");
const dbm = require("./db");

const COOKIE_NAME = "psm_session";
// Session lifetime. 7 days matches the "stay logged in for a week" intuition;
// the cookie is an absolute expiry, not a sliding window, so a long-idle
// browser eventually has to log in again. Bump if you want longer-lived
// sessions, but keep in mind the cookie can't be revoked without a secret
// rotation (there's no server-side session store to delete).
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
// scrypt cost. N=2**14 is OWASP's current minimum recommendation and fast
// enough not to noticeably delay a login. We tune p=1, r=8 to match.
const SCRYPT_N = 1 << 14, SCRYPT_R = 8, SCRYPT_P = 1, SCRYPT_KEYLEN = 32;

// The HMAC secret used to sign session cookies. Stored in a standalone file
// (<dataDir>/session-secret) rather than the DB, so the launcher process can
// read/generate it WITHOUT opening SQLite - the WASM backend's close() doesn't
// fully release the OS file descriptor, and a DB held open by the parent
// blocks the spawned Next server from opening it.
//
// process.env.PSM_SESSION_SECRET is set by scripts/start-web.js at boot (it
// reads this file), so the Edge-runtime middleware can get the secret from env
// without touching either the DB or the filesystem. If the env var is set we
// trust it outright - it's already been loaded from the file by the launcher.
function secretFilePath() { return path.join(P.data(), "session-secret"); }
function sessionSecret() {
  const fromEnv = process.env.PSM_SESSION_SECRET;
  if (fromEnv && typeof fromEnv === "string" && fromEnv.length >= 32) return fromEnv;
  // Read from the secret file; generate + persist if missing or too short.
  let s = null;
  try {
    s = fs.readFileSync(secretFilePath(), "utf8").trim();
  } catch { /* not there yet */ }
  if (!s || s.length < 32) {
    s = crypto.randomBytes(48).toString("hex");
    try {
      fs.writeFileSync(secretFilePath(), s + "\n", { mode: 0o600 });
    } catch {}
  }
  process.env.PSM_SESSION_SECRET = s;
  return s;
}

// ---- password hashing ----
// Stored as `scrypt:<saltHex>:<hashHex>` so the format is self-describing and
// we can migrate algorithms later without a schema change.
function hashPassword(plaintext) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(plaintext, salt, SCRYPT_KEYLEN,
    { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P });
  return `scrypt:${salt.toString("hex")}:${hash.toString("hex")}`;
}

function verifyPassword(plaintext, stored) {
  if (!stored) return false;
  const parts = String(stored).split(":");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const salt = Buffer.from(parts[1], "hex");
  const want = Buffer.from(parts[2], "hex");
  if (salt.length === 0 || want.length === 0) return false;
  const got = crypto.scryptSync(plaintext, salt, want.length,
    { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P });
  // timingSafeEqual on equal-length buffers; scryptSync always produces
  // want.length bytes so this is safe.
  return crypto.timingSafeEqual(got, want);
}

// ---- auth row (single-row table, id=1) ----
function getAuthRow() {
  return dbm.db().prepare("SELECT password_hash AS passwordHash FROM auth WHERE id=1").get();
}
function isPasswordSet() {
  const r = getAuthRow();
  return !!(r && r.passwordHash);
}
function savePasswordHash(hash) {
  dbm.db().prepare(
    "INSERT INTO auth(id, password_hash, created_at) VALUES(1, ?, ?) ON CONFLICT(id) DO UPDATE SET password_hash=excluded.password_hash"
  ).run(hash, Date.now());
}
function setPassword(plaintext) {
  savePasswordHash(hashPassword(plaintext));
}

// Verify a plaintext password against the stored hash. Returns true/false.
// Callers should treat the result opaquely - the verify itself is constant
// time, but no rate limiting is applied here (the route handler owns that).
function verifyLogin(plaintext) {
  const r = getAuthRow();
  if (!r || !r.passwordHash) return false;
  return verifyPassword(plaintext, r.passwordHash);
}

// ---- session token (signed cookie) ----
// Format: `<expEpochMs>.<hex>` where hex is the HMAC of the whole payload up to
// the dot. Verifying recomputes the HMAC and checks expiry. Stateless, so
// "logout" is purely client-side (clear the cookie) - the token stays
// cryptographically valid until it expires, but the browser no longer sends it.
function createSessionToken() {
  const exp = Date.now() + SESSION_TTL_MS;
  const payload = String(exp);
  const sig = crypto.createHmac("sha256", sessionSecret()).update(payload).digest("hex");
  return `${payload}.${sig}`;
}
function verifySessionToken(token) {
  if (!token || typeof token !== "string") return false;
  const dot = token.lastIndexOf(".");
  if (dot < 1) return false;
  const payload = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const exp = Number(payload);
  if (!Number.isFinite(exp) || exp < Date.now()) return false;
  const want = crypto.createHmac("sha256", sessionSecret()).update(payload).digest("hex");
  // Use a constant-time compare so a timing attack can't probe partial sigs.
  if (sig.length !== want.length) return false;
  try { return crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want)); }
  catch { return false; }
}

// Build the Set-Cookie header value. `secure` should be true when the request
// came in over HTTPS (the manager itself can't tell - the reverse proxy
// terminates TLS - so callers pass it based on x-forwarded-proto or a config
// flag). Without Secure, the cookie would also be sent over plain HTTP, which
// leaks it to a network MITM.
function cookieValue(token, { secure } = {}) {
  const parts = [
    `${COOKIE_NAME}=${token}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Strict",
    `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
  ];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}
function clearedCookieValue({ secure } = {}) {
  const parts = [`${COOKIE_NAME}=`, "Path=/", "HttpOnly", "SameSite=Strict", "Max-Age=0"];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

function parseCookie(header) {
  const out = {};
  if (!header || typeof header !== "string") return out;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (k) out[k] = v;
  }
  return out;
}

// Read & verify the session cookie from a request's cookie header.
function isAuthenticated(cookieHeader) {
  if (!isPasswordSet()) return false; // no password set -> nothing to auth against
  const c = parseCookie(cookieHeader);
  return verifySessionToken(c[COOKIE_NAME]);
}

module.exports = {
  COOKIE_NAME,
  hashPassword, verifyPassword,
  setPassword, isPasswordSet, verifyLogin,
  createSessionToken, verifySessionToken,
  cookieValue, clearedCookieValue, parseCookie,
  isAuthenticated,
};
