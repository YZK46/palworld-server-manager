// app/api/setup/route.js
// First-run password setup. Reachable through the middleware's public list
// only when no password is set yet - but the route ALSO enforces that itself,
// so a direct call after setup is already complete returns 403 regardless of
// middleware. Defence in depth: never trust the middleware alone to gate this.
import { NextResponse } from "next/server";
const auth = require("@/lib/auth");
const dbm = require("@/lib/db");

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(req) {
  // If a password already exists, setup is over - the only way to change it
  // after this is an authenticated "change password" flow (not in scope for
  // the first web release; clear the DB row by hand to re-setup).
  if (auth.isPasswordSet()) {
    return NextResponse.json(
      { ok: false, error: "A password is already set. Use the login page." },
      { status: 403 }
    );
  }
  const body = await req.json().catch(() => ({}));
  const pw = body && body.password ? String(body.password) : "";
  // Enforce a minimum length so the "no password set" open window can't be
  // closed by someone setting a 1-character password. 8 is the usual floor.
  if (pw.length < 8) {
    return NextResponse.json(
      { ok: false, error: "Password must be at least 8 characters." },
      { status: 400 }
    );
  }
  auth.setPassword(pw);
  dbm.logEvent(null, "auth", "Admin password set (first-run setup)");
  // Log the first session in immediately so the user doesn't have to type the
  // password they just chose into the login form right after.
  const token = auth.createSessionToken();
  const secure = req.headers.get("x-forwarded-proto") === "https";
  const res = NextResponse.json({ ok: true });
  res.headers.set("Set-Cookie", auth.cookieValue(token, { secure }));
  return res;
}
