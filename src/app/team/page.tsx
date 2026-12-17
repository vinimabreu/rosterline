import { redirect } from "next/navigation.js";
import { teamPageState } from "../../server/app/pages.ts";
import { appPool } from "../../server/app/runtime.ts";
import { PinIcon } from "../_ui/icons.tsx";
import { CoverageForm, InviteForm, LocationForm, PersonForm } from "../_ui/team-forms.tsx";
import { currentToken } from "../_server/session.ts";

export const dynamic = "force-dynamic";

const DAY = ["", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const STATION: Record<string, string> = { line: "line", server: "server", host: "host", dish: "dish" };
const DAYPART: Record<string, string> = { lunch: "Lunch", dinner: "Dinner" };

/** What each role is allowed, as the server checks it. */
const ROLES = [
  { name: "owner", label: "Owner", can: "Everything a manager can, plus locations, billing and inviting managers." },
  { name: "manager", label: "Manager", can: "People, coverage, shifts, publishing, exports and the assistant. Invites staff." },
  { name: "staff", label: "Staff", can: "Their own published shifts. No drafts, edits, exports or assistant." },
];

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");

export default async function TeamPage() {
  const page = await teamPageState(appPool(), await currentToken());
  if (page.kind === "signed_out") redirect("/login");
  if (page.kind === "forbidden") redirect("/my-shifts");
  const withAccount = page.people.filter((p) => p.hasAccount).length;
  return (
    <main>
      <header className="page-head">
        <div>
          <p className="eyebrow">Team</p>
          <h1>People and locations</h1>
          <p className="sub">
            {page.locations.length} location{page.locations.length === 1 ? "" : "s"} · {page.people.length} people, {withAccount} with an account
          </p>
        </div>
      </header>
      {!page.canWrite ? (
        <p className="notice stop">
          No active plan: changes are paused. See <a href="/billing">Billing</a>.
        </p>
      ) : null}
      <section className="card" aria-labelledby="locations-title">
        <div className="card-head">
          <h2 id="locations-title">Locations and coverage</h2>
          <span className="muted small end">Coverage is the fewest people each station needs during lunch or dinner.</span>
        </div>
        {page.locations.length === 0 ? <p className="muted">No locations yet.</p> : null}
        <div className="locations">
          {page.locations.map((l) => (
            <div key={l.id} className="location" data-testid="team-location">
              <h3>
                <PinIcon size={16} />
                {l.name}
              </h3>
              {l.coverage.length === 0 ? (
                <p className="muted small">No coverage rules.</p>
              ) : (
                <ul className="rules">
                  {l.coverage.map((c, i) => (
                    <li key={i}>
                      <i className={`swatch ${c.station}`} aria-hidden="true" />
                      <span>
                        {DAYPART[c.daypart] ?? c.daypart}: at least {c.minStaff} {STATION[c.station] ?? c.station}
                        {c.weekdays ? ` on ${c.weekdays.map((d) => DAY[d]).join(", ")}` : ", every day"}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              {page.canWrite ? <CoverageForm locationId={l.id} /> : null}
            </div>
          ))}
        </div>
        {page.canWrite && page.role === "owner" ? <LocationForm /> : null}
      </section>
      <div className="split">
        <section className="card" aria-labelledby="people-title">
          <div className="card-head">
            <h2 id="people-title">People</h2>
            <span className="badge">{page.people.length}</span>
          </div>
          {page.canWrite ? <PersonForm /> : null}
          <table className="list" data-testid="people">
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">Account</th>
              </tr>
            </thead>
            <tbody>
              {page.people.map((p) => (
                <tr key={p.id}>
                  <td>
                    <span className="person-cell">
                      <span className="avatar" aria-hidden="true">
                        {initials(p.name)}
                      </span>
                      {p.name}
                    </span>
                  </td>
                  <td>{p.hasAccount ? <span className="badge ok">Has an account</span> : <span className="muted small">No account yet</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
        <section className="card" aria-labelledby="invite-title">
          <h2 id="invite-title">Invite</h2>
          <p className="muted small">An invite link works once. Staff linked to a person see that person&apos;s published shifts.</p>
          <InviteForm people={page.people} canInviteManager={page.role === "owner"} />
          <h3 className="roles-title">Who can do what</h3>
          <ul className="roles">
            {ROLES.map((r) => (
              <li key={r.name}>
                <span className={`badge${r.name === page.role ? " ok" : ""}`}>{r.label}</span>
                <span>{r.can}</span>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </main>
  );
}
