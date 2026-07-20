"use client";
// app/login/page.jsx
// The login / first-run-setup page. Renders one of two forms based on whether
// an admin password has been set yet:
//   - no password -> "Set admin password" (calls /api/setup, then auto-logs-in)
//   - password set -> "Log in" (calls /api/login)
//
// On success, redirect to ?next= (the page the user originally tried to reach)
// or to "/" if there's no next param. The page is rendered WITHOUT the sidebar
// Shell - see components/Shell.jsx, which short-circuits on /login - so an
// unauthenticated browser never triggers the /api/* calls the Shell makes.
//
// Inner component split: useSearchParams() must sit inside a Suspense boundary
// or Next.js refuses to statically prerender the page. The outer default export
// wraps the inner in <Suspense> to satisfy that.
import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useTranslation } from "react-i18next";
import { Icon } from "@/components/ui";

function LoginForm() {
  const { t } = useTranslation();
  const router = useRouter();
  const params = useSearchParams();
  const next = params.get("next") || "/";

  const [status, setStatus] = useState("loading"); // loading | setup | login
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    fetch("/api/setup/status")
      .then((r) => r.json())
      .then((r) => setStatus(r.passwordSet ? "login" : "setup"))
      .catch(() => setStatus("login"));
  }, []);

  const submit = async (e) => {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      if (status === "setup") {
        if (password.length < 8) throw new Error(t("auth.setupTooShort"));
        if (password !== confirm) throw new Error(t("auth.setupMismatch"));
        const r = await fetch("/api/setup", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ password }),
        }).then((x) => x.json());
        if (!r.ok) throw new Error(r.error || "Setup failed");
      } else {
        const r = await fetch("/api/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ password }),
        }).then((x) => x.json());
        if (!r.ok) throw new Error(r.error || "Login failed");
      }
      // Cookie is set by the server; just navigate. Use a full location replace
      // so the browser doesn't keep the /login history entry.
      window.location.replace(next);
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };

  if (status === "loading") {
    return (
      <div style={{ minHeight: "100vh", display: "grid", placeItems: "center", background: "var(--bg)" }}>
        <div className="subtle" style={{ fontWeight: 700 }}>{t("common.loading")}</div>
      </div>
    );
  }

  const isSetup = status === "setup";

  return (
    <div style={{ minHeight: "100vh", display: "grid", placeItems: "center", background: "var(--bg)", padding: "1.5rem" }}>
      <form onSubmit={submit} className="panel" style={{ padding: "2rem", width: "100%", maxWidth: 380 }}>
        <div style={{ display: "flex", alignItems: "center", gap: "0.6rem", marginBottom: "1.2rem", justifyContent: "center" }}>
          <div style={{ width: 40, height: 40, borderRadius: 12, overflow: "hidden" }}>
            <img src="/icon.png" alt="PSM" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
          </div>
          <div>
            <div style={{ fontFamily: "var(--font-display)", fontWeight: 800, fontSize: "1.1rem" }}>
              {t("app.name")}
            </div>
          </div>
        </div>

        <h1 className="heading" style={{ fontSize: "1.15rem", margin: "0 0 0.4rem", textAlign: "center" }}>
          {isSetup ? t("auth.setupTitle") : t("auth.loginTitle")}
        </h1>
        <p className="subtle" style={{ fontWeight: 600, fontSize: "0.8rem", margin: "0 0 1.2rem", textAlign: "center" }}>
          {isSetup ? t("auth.setupSubtitle") : t("auth.loginSubtitle")}
        </p>

        <label className="label">{t("auth.password")}</label>
        <input
          className="input"
          type="password"
          autoComplete={isSetup ? "new-password" : "current-password"}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoFocus
          style={{ width: "100%", marginBottom: isSetup ? "0.7rem" : "1.1rem" }}
        />

        {isSetup && (
          <>
            <label className="label">{t("auth.confirmPassword")}</label>
            <input
              className="input"
              type="password"
              autoComplete="new-password"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              style={{ width: "100%", marginBottom: "1.1rem" }}
            />
          </>
        )}

        {error && (
          <div className="panel-inset" style={{ padding: "0.6rem 0.8rem", marginBottom: "0.9rem", borderLeft: "3px solid var(--red)" }}>
            <span className="s-crashed" style={{ fontWeight: 700, fontSize: "0.82rem" }}>{error}</span>
          </div>
        )}

        <button className="btn btn-primary" type="submit" disabled={busy} style={{ width: "100%", justifyContent: "center" }}>
          <Icon name={isSetup ? "shield" : "check"} size={16} /> {isSetup ? t("auth.setupBtn") : t("auth.loginBtn")}
        </button>

        {isSetup && (
          <p className="subtle" style={{ fontWeight: 600, fontSize: "0.72rem", margin: "1rem 0 0", textAlign: "center" }}>
            {t("auth.setupHelp")}
          </p>
        )}
      </form>
    </div>
  );
}

export default function LoginPage() {
  const { t } = useTranslation();
  return (
    <Suspense fallback={
      <div style={{ minHeight: "100vh", display: "grid", placeItems: "center", background: "var(--bg)" }}>
        <div className="subtle" style={{ fontWeight: 700 }}>{t("common.loading")}</div>
      </div>
    }>
      <LoginForm />
    </Suspense>
  );
}
