// lib/upload.js
// Handles multipart file uploads from the browser (replaces Electron's native
// pickZip() dialog in the web deployment). Browser clients POST a zip via
// FormData to /api/upload, which calls saveUpload() here to write it into the
// staging directory with a random UUID filename, then returns the absolute path.
// That path is then passed as `zipPath` to the existing backend endpoints that
// already know how to process a local zip (mods/import, ue4ss, palschema, etc.).
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { P } = require("./paths");

const MAX_BYTES = 500 * 1024 * 1024; // 500 MB - covers large mod archives

// Write an uploaded File (from Next's request.formData()) into the staging dir.
// Returns the absolute path of the saved file. Caller is responsible for cleanup
// when the downstream operation is done.
async function saveUpload(file) {
  // file is a Next.js File (Web File API) - .arrayBuffer() gives the bytes.
  const bytes = await file.arrayBuffer();
  if (bytes.byteLength > MAX_BYTES) {
    throw new Error(`File too large (${(bytes.byteLength / 1e6).toFixed(1)} MB, max ${MAX_BYTES / 1e6} MB)`);
  }
  const ext = path.extname(file.name || ".zip").toLowerCase();
  const name = `${crypto.randomUUID()}${ext}`;
  const dir = P.staging();
  const dest = path.join(dir, name);
  fs.writeFileSync(dest, Buffer.from(bytes));
  return dest;
}

module.exports = { saveUpload, MAX_BYTES };
