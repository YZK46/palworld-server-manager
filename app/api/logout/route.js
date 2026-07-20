// app/api/logout/route.js
// Clears the session cookie. The session token is stateless (signed cookie),
// so "logout" is purely client-side: the token stays cryptographically valid
// until it expires, but the browser no longer sends it. To force-invalidate
// every existing session before natural expiry, rotate the webSessionSecret
// setting in the DB (deleting it makes lib/auth.js regenerate one).
import { NextResponse } from "next/server";
const auth = require("@/lib/auth");

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(req) {
  const secure = req.headers.get("x-forwarded-proto") === "https";
  const res = NextResponse.json({ ok: true });
  res.headers.set("Set-Cookie", auth.clearedCookieValue({ secure }));
  return res;
}
