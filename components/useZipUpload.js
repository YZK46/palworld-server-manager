"use client";
// components/useZipUpload.js
// A shared hook that replaces Electron's native pickZip() dialog in the browser.
// Instead of opening a system file picker and returning a local path, it:
//   1. Opens an HTML <input type="file" accept=".zip">
//   2. Uploads the selected file to /api/upload via FormData
//   3. Returns the server-side staging path (the same `zipPath` format every
//      existing backend endpoint expects)
//
// Usage:
//   const { inputRef, pickZip, uploading } = useZipUpload();
//   <input ref={inputRef} style={{ display: "none" }} ... />
//   const path = await pickZip();  // null if user cancelled, string path if uploaded
import { useRef, useState, useCallback } from "react";

export function useZipUpload() {
  const inputRef = useRef(null);
  const [uploading, setUploading] = useState(false);

  const pickZip = useCallback(() => {
    return new Promise((resolve) => {
      const input = inputRef.current;
      if (!input) return resolve(null);

      // Wire up a one-shot change handler.
      const onChange = async (e) => {
        input.removeEventListener("change", onChange);
        const file = e.target.files?.[0];
        // Reset the input so selecting the same file again triggers change.
        e.target.value = "";
        if (!file) return resolve(null);

        setUploading(true);
        try {
          const form = new FormData();
          form.append("file", file);
          const res = await fetch("/api/upload", { method: "POST", body: form });
          const data = await res.json().catch(() => ({}));
          if (!res.ok || data.ok === false) throw new Error(data.error || `Upload failed (${res.status})`);
          resolve(data.path);
        } catch (err) {
          resolve(null);
          // Re-throw so the caller's catch block can display the error toast.
          throw err;
        } finally {
          setUploading(false);
        }
      };

      input.addEventListener("change", onChange);
      input.click();
    });
  }, []);

  return { inputRef, pickZip, uploading };
}
