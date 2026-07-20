// app/api/setup/status/route.js
// Lets the (unauthenticated) login page know which form to render: "set
// password" (first run, no password yet) or "log in" (password exists).
// Returns only a boolean, never the hash or any session info.
import { NextResponse } from "next/server";
const auth = require("@/lib/auth");

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  return NextResponse.json({ ok: true, passwordSet: auth.isPasswordSet() });
}
