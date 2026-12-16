import { redirect } from "next/navigation.js";
import { teamPageState } from "../../server/app/pages.ts";
import { appPool } from "../../server/app/runtime.ts";
import { CoverageForm, InviteForm, LocationForm, PersonForm } from "../_ui/team-forms.tsx";
import { currentToken } from "../_server/session.ts";

export const dynamic = "force-dynamic";

const DAY = ["", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export default async function TeamPage() {
  const page = await teamPageState(appPool(), await currentToken());
  if (page.kind === "signed_out") redirect("/login");
  if (page.kind === "forbidden") redirect("/my-shifts");
  return (
    <main>
      <h1>Team</h1>
      {!page.canWrite ? <p className="notice stop">No active plan: changes are paused. See Billing.</p> : null}
      <div className="card">
        <h2>Locations and coverage</h2>
        {page.locations.length === 0 ? <p className="muted">No locations yet.</p> : null}
        {page.locations.map((l) => (
          <div key={l.id} data-testid="team-location">
            <h3>{l.name}</h3>
            {l.coverage.length === 0 ? (
              <p className="muted">No coverage rules.</p>
            ) : (
              <ul>
                {l.coverage.map((c, i) => (
                  <li key={i}>
                    {c.daypart}: at least {c.minStaff} {c.station}
                    {c.weekdays ? ` on ${c.weekdays.map((d) => DAY[d]).join(", ")}` : ", every day"}
                  </li>
                ))}
              </ul>
            )}
            {page.canWrite ? <CoverageForm locationId={l.id} /> : null}
          </div>
        ))}
        {page.canWrite && page.role === "owner" ? <LocationForm /> : null}
      </div>
      <div className="card">
        <h2>People ({page.people.length})</h2>
        {page.canWrite ? <PersonForm /> : null}
        <table className="list" data-testid="people">
          <tbody>
            {page.people.map((p) => (
              <tr key={p.id}>
                <td>{p.name}</td>
                <td className="muted">{p.hasAccount ? "has an account" : "no account yet"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="card">
        <h2>Invite</h2>
        <InviteForm people={page.people} canInviteManager={page.role === "owner"} />
      </div>
    </main>
  );
}
