// lib/ensure-secret.js
// Called once at web-server boot (by scripts/start-web.js) to make sure the
// PSM_SESSION_SECRET env var is set before the Next.js process starts. The
// secret is the HMAC key used to sign session cookies; it has to be in env
// (not just the DB) because the Edge-runtime middleware can't open SQLite but
// CAN read process.env.
//
// Reads (or generates + persists) the secret from a standalone file under the
// data dir - NOT from the DB. This matters: opening SQLite in the parent
// process leaves a file descriptor held by the WASM backend even after close(),
// which blocks the spawned Next server from opening the same DB file. A plain
// file read has no such issue.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { P } = require("./paths");

function secretFilePath() { return path.join(P.data(), "session-secret"); }

function ensureSecret() {
  const file = secretFilePath();
  let s = null;
  try { s = fs.readFileSync(file, "utf8").trim(); } catch { /* not there yet */ }
  if (!s || s.length < 32) {
    s = crypto.randomBytes(48).toString("hex");
    // mode 0o600: only the owner can read it. The secret signs every session
    // cookie, so leaking it would let anyone forge a session.
    fs.writeFileSync(file, s + "\n", { mode: 0o600 });
  }
  process.env.PSM_SESSION_SECRET = s;
  return s;
}

module.exports = { ensureSecret, secretFilePath };
