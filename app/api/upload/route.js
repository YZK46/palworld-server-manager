// app/api/upload/route.js
// Browser-only file upload endpoint. Replaces Electron's native pickZip() dialog
// in the web deployment. Clients POST a file as multipart FormData; the file is
// written to the staging directory and its absolute path is returned so the
// caller can pass it as `zipPath` to existing backend endpoints.
import { NextResponse } from "next/server";
const { saveUpload } = require("@/lib/upload");

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(req) {
  try {
    const formData = await req.formData();
    const file = formData.get("file");
    if (!file || typeof file === "string") {
      return NextResponse.json({ ok: false, error: "No file provided. Send a 'file' field in multipart FormData." }, { status: 400 });
    }
    // Basic validation: check that the file looks like a zip (by extension).
    const name = file.name || "";
    if (!/\.zip$/i.test(name)) {
      return NextResponse.json({ ok: false, error: "Only .zip files are accepted." }, { status: 400 });
    }
    const savedPath = await saveUpload(file);
    return NextResponse.json({ ok: true, path: savedPath });
  } catch (e) {
    return NextResponse.json({ ok: false, error: e.message }, { status: 400 });
  }
}
