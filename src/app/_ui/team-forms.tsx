"use client";

import { useRouter } from "next/navigation.js";
import { useState, type FormEvent } from "react";
import { api, describeFailure } from "./api.ts";

const STATIONS = ["line", "server", "host", "dish"] as const;

function useAction() {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function run(call: () => ReturnType<typeof api>, after?: (data: unknown) => void) {
    setBusy(true);
    setError(null);
    const r = await call();
    setBusy(false);
    if (!r.ok) return setError(describeFailure(r));
    after?.(r.data);
    router.refresh();
  }
  return { error, busy, run };
}

const text = (form: HTMLFormElement, name: string) => String(new FormData(form).get(name) ?? "");

export function LocationForm() {
  const { error, busy, run } = useAction();
  return (
    <form
      className="row"
      data-testid="location-form"
      onSubmit={(e: FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        const form = e.currentTarget;
        void run(() => api("/api/locations", "POST", { name: text(form, "name") }), () => form.reset());
      }}
    >
      <label>
        New location
        <input name="name" required maxLength={120} />
      </label>
      <button type="submit" disabled={busy}>Add location</button>
      {error ? <p className="error" role="alert">{error}</p> : null}
    </form>
  );
}

export function PersonForm() {
  const { error, busy, run } = useAction();
  return (
    <form
      className="row"
      data-testid="person-form"
      onSubmit={(e: FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        const form = e.currentTarget;
        void run(() => api("/api/people", "POST", { name: text(form, "name") }), () => form.reset());
      }}
    >
      <label>
        New person
        <input name="name" required maxLength={120} />
      </label>
      <button type="submit" disabled={busy}>Add person</button>
      {error ? <p className="error" role="alert">{error}</p> : null}
    </form>
  );
}

export function CoverageForm({ locationId }: { locationId: string }) {
  const { error, busy, run } = useAction();
  return (
    <form
      className="row"
      data-testid="coverage-form"
      onSubmit={(e: FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        const form = e.currentTarget;
        void run(() =>
          api("/api/coverage", "PUT", { locationId, station: text(form, "station"), daypart: text(form, "daypart"), minStaff: Number(text(form, "minStaff")) }),
        );
      }}
    >
      <label>
        Station
        <select name="station">
          {STATIONS.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
      </label>
      <label>
        Daypart
        <select name="daypart">
          <option value="dinner">dinner</option>
          <option value="lunch">lunch</option>
        </select>
      </label>
      <label>
        At least
        <input name="minStaff" type="number" min={0} max={50} defaultValue={1} required />
      </label>
      <button type="submit" className="secondary" disabled={busy}>
        Save rule
      </button>
      {error ? <p className="error" role="alert">{error}</p> : null}
    </form>
  );
}

/** Creates a one-time link. It is shown once here; only its hash is kept. */
export function InviteForm({ people, canInviteManager }: { people: Array<{ id: string; name: string; hasAccount: boolean }>; canInviteManager: boolean }) {
  const { error, busy, run } = useAction();
  const [link, setLink] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  return (
    <div>
      <form
        className="row"
        data-testid="invite-create"
        onSubmit={(e: FormEvent<HTMLFormElement>) => {
          e.preventDefault();
          const form = e.currentTarget;
          const personId = text(form, "personId");
          setCopied(false);
          void run(
            () => api<{ link: string }>("/api/invites", "POST", { role: text(form, "role"), ...(personId ? { personId } : {}) }),
            (data) => setLink((data as { link: string }).link),
          );
        }}
      >
        <label>
          Role
          <select name="role">
            <option value="staff">staff</option>
            {canInviteManager ? <option value="manager">manager</option> : null}
          </select>
        </label>
        <label>
          Staff member it is for
          <select name="personId" defaultValue="">
            <option value="">Not linked</option>
            {people
              .filter((p) => !p.hasAccount)
              .map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
          </select>
        </label>
        <button type="submit" disabled={busy}>Create invite link</button>
      </form>
      {error ? <p className="error" role="alert">{error}</p> : null}
      {link ? (
        <div className="notice info" data-testid="invite-link">
          <p>Send this link to the person. It works once and expires in 7 days. It is not shown again.</p>
          <code className="link">{link}</code>
          <button
            type="button"
            className="secondary"
            onClick={async () => {
              await navigator.clipboard.writeText(link);
              setCopied(true);
            }}
          >
            {copied ? "Copied" : "Copy link"}
          </button>
        </div>
      ) : null}
    </div>
  );
}
