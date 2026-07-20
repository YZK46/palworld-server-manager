// middleware.js
// Gates every route behind the single-admin session cookie. Two reasons this
// exists only for the web deployment and not the desktop app:
//   1. The desktop app binds 127.0.0.1 only - if you can reach it, you're
//      already on the machine, so there was nothing to gate.
//   2. On a VPS the port is reachable from the internet; without this, anyone
//      who can hit the URL can start/stop the server, read saves, etc.
//
// Runs in the Edge runtime (Next.js middleware constraint: it can't run in
// Node.js runtime in Next 14). That means NO node:crypto, NO SQLite - only
// WebCrypto (async) and process.env. So this file:
//   - reads the HMAC secret from process.env.PSM_SESSION_SECRET (set by
//     scripts/start-web.js at boot, sourced from the DB)
//   - verifies the signed-cookie session token with crypto.subtle (async)
//   - does NOT check whether a password is set (that needs the DB). Instead,
//     "no valid session" always redirects to /login, and /login itself asks
//     /api/setup/status (a Node-runtime route) which form to render.
//
// Public routes that bypass auth entirely:
//   /login, /api/login, /api/logout, /api/setup, /api/setup/status, static.
// The /api/setup route enforces "only when no password is set" itself, in the
// Node runtime where it CAN read the DB - defence in depth, never trust the
// middleware alone to gate first-run setup.

const COOKIE_NAME = "psm_session";
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export const config = {
  // Default Edge runtime - explicitly noted. matcher skips static assets and
  // the locales/map asset folders under public/.
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|icon.png|icon.ico|locales|map).*)",
  ],
};

const PUBLIC_PAGES = new Set(["/login"]);
const PUBLIC_APIS = new Set([
  "/api/login",
  "/api/logout",
  "/api/setup",
  "/api/setup/status",
]);

function isPublic(pathname) {
  if (PUBLIC_PAGES.has(pathname)) return true;
  if (PUBLIC_APIS.has(pathname)) return true;
  if (pathname.startsWith("/api/setup/")) return true;
  return false;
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

// Verify the signed session token using WebCrypto (Edge-compatible). Token
// format: `<expEpochMs>.<hexSig>` where hexSig is HMAC-SHA256(secret, expStr).
// Returns true if the signature matches AND the token hasn't expired.
async function verifyToken(token, secretHex) {
  if (!token || typeof token !== "string") return false;
  if (!secretHex || secretHex.length < 32) return false;
  const dot = token.lastIndexOf(".");
  if (dot < 1) return false;
  const payload = token.slice(0, dot);
  const sigHex = token.slice(dot + 1);
  const exp = Number(payload);
  if (!Number.isFinite(exp) || exp < Date.now()) return false;

  // Import the secret as an HMAC key. The signing side (lib/auth.js) uses
  // node:crypto's createHmac("sha256", secret) where `secret` is the hex
  // STRING - Node treats that string's UTF-8 bytes as the key material. So
  // here we must feed TextEncoder(secret) to importKey, NOT hex-decode it.
  // Decoding would give 48 bytes; the string's UTF-8 is 96 bytes - different
  // key material, different signature, verify would always fail.
  const keyBytes = new TextEncoder().encode(secretHex);
  const cryptoKey = await crypto.subtle.importKey(
    "raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["verify"]
  );
  // Compute the expected signature over the payload (the exp string).
  const data = new TextEncoder().encode(payload);
  // Convert the hex signature from the cookie to bytes for comparison.
  let sigBytes;
  try {
    sigBytes = new Uint8Array(sigHex.match(/.{1,2}/g).map((b) => parseInt(b, 16)));
  } catch {
    return false;
  }
  if (sigBytes.length !== 32) return false; // SHA-256 HMAC is 32 bytes
  return crypto.subtle.verify("HMAC", cryptoKey, sigBytes, data);
}

export async function middleware(req) {
  const { pathname } = req.nextUrl;

  if (isPublic(pathname)) return null;

  const cookieHeader = req.headers.get("cookie") || "";
  const cookies = parseCookie(cookieHeader);
  const token = cookies[COOKIE_NAME];
  const secret = process.env.PSM_SESSION_SECRET;

  // If there's a valid (signed + unexpired) session cookie, let it through.
  if (await verifyToken(token, secret)) return null;

  // Not authenticated. APIs get a 401 JSON; pages get redirected to /login
  // with a `next` param so login can return to the originally requested page.
  if (pathname.startsWith("/api/")) {
    return new Response(JSON.stringify({ ok: false, error: "Unauthorized" }), {
      status: 401,
      headers: { "Content-Type": "application/json" },
    });
  }
  const loginUrl = req.nextUrl.clone();
  loginUrl.pathname = "/login";
  // Only keep pathname + search to avoid carrying a full URL (which could be
  // used for open-redirect tricks if it were host-qualified).
  loginUrl.search = `?next=${encodeURIComponent(pathname)}${req.nextUrl.search || ""}`;
  return Response.redirect(loginUrl, 302);
}
