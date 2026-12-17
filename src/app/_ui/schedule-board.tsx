"use client";

import { useRouter } from "next/navigation.js";
import { useState, type FormEvent } from "react";
import type { GridShift, SchedulePage } from "../../server/app/pages.ts";
import { api, describeFailure } from "./api.ts";

const STATIONS = ["line", "server", "host", "dish"] as const;
const STATION_LABEL: Record<string, string> = { line: "Line", server: "Server", host: "Host", dish: "Dish" };

type Page = SchedulePage & { location: NonNullable<SchedulePage["location"]> };

/** The week grid with its shift editor and the publish panel. All times are the restaurant's. */
export function ScheduleBoard({ page }: { page: Page }) {
  const router = useRouter();
  const [editing, setEditing] = useState<GridShift | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function saveShift(form: HTMLFormElement) {
    const data = new FormData(form);
    const body = {
      locationId: page.location.id,
      personId: String(data.get("personId")),
      station: String(data.get("station")),
      date: String(data.get("date")),
      start: String(data.get("start")),
      end: String(data.get("end")),
    };
    setBusy(true);
    setError(null);
    const r = editing ? await api(`/api/shifts/${editing.id}`, "PATCH", body) : await api("/api/shifts", "POST", body);
    setBusy(false);
    if (!r.ok) return setError(r.error === "overlap" ? "That person already has a shift at that time." : describeFailure(r));
    setEditing(null);
    form.reset();
    router.refresh();
  }

  async function removeShift() {
    if (!editing) return;
    setBusy(true);
    setError(null);
    const r = await api(`/api/shifts/${editing.id}`, "DELETE");
    setBusy(false);
    if (!r.ok) return setError(describeFailure(r));
    setEditing(null);
    router.refresh();
  }

  return (
    <div className="columns">
      <div>
        <div className="grid-wrap card">
          {page.rows.length === 0 ? (
            <p className="muted" data-testid="grid-empty">No shifts at {page.location.name} this week yet.</p>
          ) : (
            <table className="grid" data-testid="week-grid">
              <thead>
                <tr>
                  <th scope="col">Person</th>
                  {page.days.map((d) => (
                    <th scope="col" key={d.date}>
                      {d.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {page.rows.map((row) => (
                  <tr key={row.personId}>
                    <td className="person">
                      {row.personName}
                      <span>{row.hours}</span>
                    </td>
                    {row.cells.map((cell, i) => (
                      <td key={page.days[i]?.date}>
                        {cell.map((s) => (
                          <button
                            key={s.id}
                            type="button"
                            className={`chip ${s.station}${s.flagged ? " flagged" : ""}`}
                            data-testid="shift"
                            data-start={s.start}
                            disabled={!page.access.canWrite}
                            onClick={() => {
                              setError(null);
                              setEditing(s);
                            }}
                          >
                            {s.start}-{s.end}
                            {s.endsNextDay ? " +1" : ""} · {STATION_LABEL[s.station]}
                          </button>
                        ))}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
      <div>
        <PublishPanel page={page} />
        {page.access.canWrite ? (
          <div className="card">
            <h2>{editing ? "Edit shift" : "Add a shift"}</h2>
            <form
              key={editing?.id ?? "new"}
              className="stack"
              data-testid="shift-form"
              onSubmit={(e: FormEvent<HTMLFormElement>) => {
                e.preventDefault();
                void saveShift(e.currentTarget);
              }}
            >
              <label>
                Person
                <select name="personId" defaultValue={editing?.personId ?? ""} required>
                  <option value="" disabled>
                    Choose…
                  </option>
                  {page.people.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Station
                <select name="station" defaultValue={editing?.station ?? "line"}>
                  {STATIONS.map((s) => (
                    <option key={s} value={s}>
                      {STATION_LABEL[s]}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Day
                <select name="date" defaultValue={editing?.date ?? page.days[0]?.date}>
                  {page.days.map((d) => (
                    <option key={d.date} value={d.date}>
                      {d.label}
                    </option>
                  ))}
                </select>
              </label>
              <div className="row">
                <label>
                  Starts
                  <input name="start" type="time" required defaultValue={editing?.start ?? "16:00"} />
                </label>
                <label>
                  Ends
                  <input name="end" type="time" required defaultValue={editing?.end ?? "23:00"} />
                </label>
              </div>
              <p className="muted">An end at or before the start means the next day.</p>
              {error ? <p className="error" role="alert">{error}</p> : null}
              <div className="row">
                <button type="submit" disabled={busy}>
                  {editing ? "Save" : "Add shift"}
                </button>
                {editing ? (
                  <>
                    <button type="button" className="danger" disabled={busy} onClick={() => void removeShift()}>
                      Delete
                    </button>
                    <button type="button" className="secondary" onClick={() => setEditing(null)}>
                      Cancel
                    </button>
                  </>
                ) : null}
              </div>
            </form>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function PublishPanel({ page }: { page: Page }) {
  const router = useRouter();
  const [reason, setReason] = useState("");
  const [acknowledged, setAcknowledged] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function publish() {
    setBusy(true);
    setError(null);
    setDone(null);
    const r = await api<{ shifts: number }>("/api/schedule/publish", "POST", {
      locationId: page.location.id,
      weekStart: page.weekStart,
      ...(reason.trim() ? { overrideReason: reason } : {}),
      ...(page.yellow > 0 ? { acknowledgedYellow: acknowledged } : {}),
    });
    setBusy(false);
    if (!r.ok) return setError(describeFailure(r));
    setDone(`Published ${r.data.shifts} shifts. Staff see them now.`);
    setReason("");
    setAcknowledged(false);
    router.refresh();
  }

  const status = page.publication
    ? page.publication.changedSince
      ? `Published ${page.publication.publishedAt}. There are changes since then that staff do not see yet.`
      : `Published ${page.publication.publishedAt}. Staff see this version.`
    : "Not published yet. Staff see nothing for this week.";

  return (
    <div className="card" data-testid="publish-panel">
      <h2>Publish</h2>
      <p data-testid="publish-status" className={page.publication?.changedSince ? "notice warn" : "muted"}>
        {status}
      </p>
      {page.red > 0 ? (
        <label>
          Why publish with {page.red} red finding{page.red === 1 ? "" : "s"}?
          <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} maxLength={500} placeholder="For example: Avery asked to swap and agreed to the short rest." />
        </label>
      ) : null}
      {page.yellow > 0 ? (
        <label className="check">
          <input type="checkbox" checked={acknowledged} onChange={(e) => setAcknowledged(e.target.checked)} />
          I saw the {page.yellow} yellow finding{page.yellow === 1 ? "" : "s"}.
        </label>
      ) : null}
      {!page.access.canPublish ? (
        <p className="muted">{page.access.canWrite ? "Publishing needs a plan. Drafts are saved as you go." : "Editing and publishing need an active plan."}</p>
      ) : null}
      {error ? <p className="error" role="alert">{error}</p> : null}
      {done ? <p className="notice info">{done}</p> : null}
      <button type="button" disabled={busy || !page.access.canPublish} onClick={() => void publish()} data-testid="publish-button">
        Publish week
      </button>
    </div>
  );
}
