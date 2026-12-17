"use client";

import { useEffect, useState, type FormEvent } from "react";
import { api, describeFailure } from "./api.ts";
import { LogoutIcon } from "./icons.tsx";

const field = (form: HTMLFormElement, name: string) => String(new FormData(form).get(name) ?? "");

/** Full navigation, so the header and every server component read the new session. */
const go = (path: string) => window.location.assign(path);

export function LoginForm() {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [choice, setChoice] = useState<{ email: string; password: string; orgs: Array<{ orgId: string; name: string; role: string }> } | null>(null);

  async function signIn(email: string, password: string, orgId?: string) {
    setBusy(true);
    setError(null);
    const r = await api<{ orgId: string; orgs: Array<{ orgId: string; name: string; role: string }> }>("/api/auth/login", "POST", { email, password, ...(orgId ? { orgId } : {}) });
    setBusy(false);
    if (!r.ok) return setError(describeFailure(r));
    if (!orgId && r.data.orgs.length > 1) return setChoice({ email, password, orgs: r.data.orgs });
    go("/");
  }

  if (choice) {
    return (
      <div className="stack" data-testid="org-choice">
        <p>You belong to more than one restaurant group. Open:</p>
        {choice.orgs.map((o) => (
          <button key={o.orgId} type="button" className="secondary" disabled={busy} onClick={() => signIn(choice.email, choice.password, o.orgId)}>
            {o.name} ({o.role})
          </button>
        ))}
        {error ? <p className="error" role="alert">{error}</p> : null}
      </div>
    );
  }
  return (
    <form
      className="stack"
      data-testid="login-form"
      onSubmit={(e: FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        void signIn(field(e.currentTarget, "email"), field(e.currentTarget, "password"));
      }}
    >
      <label>
        Email
        <input name="email" type="email" autoComplete="username" required />
      </label>
      <label>
        Password
        <input name="password" type="password" autoComplete="current-password" required />
      </label>
      {error ? <p className="error" role="alert">{error}</p> : null}
      <button type="submit" disabled={busy}>Sign in</button>
    </form>
  );
}

export function SignupForm() {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [zones, setZones] = useState<string[]>(["America/New_York"]);
  const [zone, setZone] = useState("America/New_York");

  useEffect(() => {
    const all = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone").filter((z) => z.includes("/")) : [];
    const mine = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (all.length) setZones(all);
    if (mine && mine.includes("/")) setZone(mine);
  }, []);

  async function submit(form: HTMLFormElement) {
    setBusy(true);
    setError(null);
    const r = await api("/api/auth/signup", "POST", {
      orgName: field(form, "orgName"),
      timeZone: field(form, "timeZone"),
      name: field(form, "name"),
      email: field(form, "email"),
      password: field(form, "password"),
    });
    setBusy(false);
    if (!r.ok) return setError(describeFailure(r));
    go("/team");
  }

  return (
    <form
      className="stack"
      data-testid="signup-form"
      onSubmit={(e: FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        void submit(e.currentTarget);
      }}
    >
      <label>
        Restaurant group
        <input name="orgName" required maxLength={120} />
      </label>
      <label>
        Time zone of the restaurants
        <select name="timeZone" value={zone} onChange={(e) => setZone(e.target.value)}>
          {zones.map((z) => (
            <option key={z} value={z}>
              {z}
            </option>
          ))}
        </select>
      </label>
      <label>
        Your name
        <input name="name" required maxLength={120} autoComplete="name" />
      </label>
      <label>
        Email
        <input name="email" type="email" required autoComplete="username" />
      </label>
      <label>
        Password (at least 12 characters)
        <input name="password" type="password" required minLength={12} autoComplete="new-password" />
      </label>
      {error ? <p className="error" role="alert">{error}</p> : null}
      <button type="submit" disabled={busy}>Create the group</button>
    </form>
  );
}

export function LogoutButton({ compact = false }: { compact?: boolean }) {
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      className={compact ? "ghost icon-only" : "secondary"}
      aria-label={compact ? "Sign out" : undefined}
      title={compact ? "Sign out" : undefined}
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        await api("/api/auth/logout", "POST");
        go("/login");
      }}
    >
      {compact ? <LogoutIcon /> : "Sign out"}
    </button>
  );
}

/**
 * The invite secret travels in the #fragment, which browsers never send to a server,
 * so it is read here and removed from the address bar right away.
 */
export function InviteAccept() {
  const [token, setToken] = useState<string | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const value = decodeURIComponent(window.location.hash.slice(1));
    setToken(value || null);
    if (value) window.history.replaceState(null, "", window.location.pathname);
  }, []);

  if (token === undefined) return <p className="muted">Reading the invite link…</p>;
  if (token === null) return <p className="error" data-testid="invite-missing">This page needs the full invite link, including the part after #.</p>;

  async function submit(form: HTMLFormElement) {
    setBusy(true);
    setError(null);
    const r = await api("/api/invites/accept", "POST", { token, name: field(form, "name"), email: field(form, "email"), password: field(form, "password") });
    setBusy(false);
    if (!r.ok) {
      if (r.error === "invite_invalid") return setError("This invite link was already used or has expired. Ask for a new one.");
      if (r.error === "unauthenticated") return setError("That email already has an account. Use its password to join.");
      return setError(describeFailure(r));
    }
    go("/");
  }

  return (
    <form
      className="stack"
      data-testid="invite-form"
      onSubmit={(e: FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        void submit(e.currentTarget);
      }}
    >
      <p className="muted">New here? Choose a password. Already have an account? Use the same email and password.</p>
      <label>
        Your name
        <input name="name" required maxLength={120} autoComplete="name" />
      </label>
      <label>
        Email
        <input name="email" type="email" required autoComplete="username" />
      </label>
      <label>
        Password (at least 12 characters)
        <input name="password" type="password" required minLength={12} autoComplete="new-password" />
      </label>
      {error ? <p className="error" role="alert">{error}</p> : null}
      <button type="submit" disabled={busy}>Join</button>
    </form>
  );
}
