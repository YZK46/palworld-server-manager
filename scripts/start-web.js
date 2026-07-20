// scripts/start-web.js
// Web-only launcher: runs the Next.js standalone server WITHOUT the Electron
// shell, so the manager can be deployed on a remote VPS and driven from a
// browser. This is the counterpart to electron/main.js for the web deployment.
//
//   node scripts/start-web.js
//
// Honors these env vars (all optional):
//   PALWORLD_MANAGER_DATA_DIR  - where the DB / SteamCMD / logs / backups live
//                                 (defaults to <cwd>/.data, same as dev)
//   PORT                       - HTTP port (default 4317, matches Electron)
//   HOSTNAME                   - bind address (default 0.0.0.0 - all interfaces,
//                                 so it's reachable behind a reverse proxy)
//   PALWORLD_SQLITE_BACKEND    - "wasm" | "node" (forced to "wasm" here, same as
//                                 the packaged Electron app, so no native module
//                                 / Node version dependency is introduced)
//   PALWORLD_APP_VERSION       - exposed to the UI for update checks
//
// The standalone build must exist first: run `npm run build:web`.
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");

const ROOT = path.join(__dirname, "..");
const STANDALONE_DIR = path.join(ROOT, "dist-standalone");
const SERVER_JS = path.join(STANDALONE_DIR, "server.js");

// Resolve the data dir here so it's stable regardless of whatever cwd the
// standalone server ends up with. Mirrors lib/paths.js's fallback (.data in
// the project root) when the env var isn't set.
function resolveDataDir() {
  const injected = process.env.PALWORLD_MANAGER_DATA_DIR;
  const base = injected
    ? path.resolve(injected)
    : path.join(ROOT, ".data");
  try { fs.mkdirSync(base, { recursive: true }); } catch {}
  return base;
}

function fail(msg) {
  console.error(`[start-web] ${msg}`);
  process.exit(1);
}

if (!fs.existsSync(SERVER_JS)) {
  fail(
    `server.js not found at ${SERVER_JS}\n` +
    `Run "npm run build:web" first to build the standalone server.`
  );
}

const PORT = process.env.PORT || "4317";
const HOSTNAME = process.env.HOSTNAME || "0.0.0.0";
const DATA_DIR = resolveDataDir();

// Ensure the session-cookie HMAC secret is in env BEFORE spawning the Next
// server. The Edge-runtime middleware reads it from env (it can't open the
// SQLite DB); this loads (or generates + persists) it once here so every
// process in the tree inherits the same value.
try {
  require("../lib/ensure-secret").ensureSecret();
} catch (e) {
  // If the DB can't be opened yet (e.g. first run before the standalone tree
  // is fully ready), fall back to a per-process random secret - sessions
  // won't survive a restart, but the server will boot and the user can set
  // things up. The persisted secret will be created on first /api/setup call
  // via lib/auth.js's sessionSecret() fallback.
  if (!process.env.PSM_SESSION_SECRET) {
    process.env.PSM_SESSION_SECRET = require("crypto").randomBytes(48).toString("hex");
  }
  console.warn(`[start-web] could not load session secret from DB (${e.message}); using an ephemeral one`);
}

// Read the version from package.json so the UI's update check works the same
// as it does under Electron (which sets PALWORLD_APP_VERSION from app.getVersion()).
let appVersion = process.env.PALWORLD_APP_VERSION;
if (!appVersion) {
  try {
    appVersion = require(path.join(ROOT, "package.json")).version;
  } catch { appVersion = "0.0.0"; }
}

const env = {
  ...process.env,
  PORT,
  HOSTNAME,
  NODE_ENV: "production",
  PALWORLD_MANAGER_DATA_DIR: DATA_DIR,
  PALWORLD_APP_VERSION: appVersion,
  // Match the packaged Electron app: pure-WASM SQLite, so the launcher doesn't
  // depend on a specific Node version or experimental flags.
  PALWORLD_SQLITE_BACKEND: "wasm",
  NODE_OPTIONS: `${process.env.NODE_OPTIONS || ""} --no-warnings`.trim(),
};

console.log(`[start-web] data dir : ${DATA_DIR}`);
console.log(`[start-web] listening: http://${HOSTNAME}:${PORT}`);
console.log(`[start-web] version  : ${appVersion}`);

// stdio:"inherit" surfaces Next's own startup logs directly in the console,
// which is what you want on a VPS (no Electron log file to tail).
const child = spawn(process.execPath, [SERVER_JS], {
  env,
  cwd: STANDALONE_DIR,
  stdio: "inherit",
});

child.on("error", (e) => fail(`Failed to spawn server: ${e.message}`));
child.on("exit", (code, signal) => {
  // Preserve the child's exit status so process managers (systemd, pm2) see
  // real failures rather than always-success.
  if (signal) process.kill(process.pid, signal);
  else process.exit(code ?? 0);
});

// Forward shutdown signals so a `systemctl stop` or Ctrl-C reaches the Next
// server (otherwise it lingers until the OS force-kills it). Re-throw once to
// avoid an infinite loop: after we signal the child we detach our handler.
function shutdown(sig) {
  if (!child.killed) {
    try { child.kill(sig); } catch {}
  }
}
["SIGINT", "SIGTERM"].forEach((sig) => {
  process.on(sig, () => shutdown(sig));
});
process.on("SIGHUP", () => shutdown("SIGHUP"));
