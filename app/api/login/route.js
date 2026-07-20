// app/api/login/route.js
// POST { password } -> verifies against the stored hash, sets a signed session
// cookie on success. The cookie is HttpOnly + SameSite=Strict, and Secure when
// the request came in over HTTPS (detected via x-forwarded-proto from the
// reverse proxy).
import { NextResponse } from "next/server";
const auth = require("@/lib/auth");
const dbm = require("@/lib/db");

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(req) {
  const body = await req.json().catch(() => ({}));
  const pw = body && body.password ? String(body.password) : "";

  // If no password is set yet, login is meaningless - point the user at setup.
  // The login page checks /api/setup/status first and won't even show the
  // login form in this state, but this guards direct API calls too.
  if (!auth.isPasswordSet()) {
    return NextResponse.json(
      { ok: false, error: "No password has been set. Open /login to set one." },
      { status: 409 }
    );
  }

  // verifyLogin is constant time (scrypt + timingSafeEqual internally), so a
  // wrong password takes the same time as a right one. No rate limiting here -
  // put the manager behind a reverse proxy with fail2ban if you need that.
  if (!auth.verifyLogin(pw)) {
    return NextResponse.json({ ok: false, error: "Wrong password." }, { status: 401 });
  }

  const token = auth.createSessionToken();
  const secure = req.headers.get("x-forwarded-proto") === "https";
  const res = NextResponse.json({ ok: true });
  res.headers.set("Set-Cookie", auth.cookieValue(token, { secure }));
  dbm.logEvent(null, "auth", "Admin logged in");
  return res;
}
