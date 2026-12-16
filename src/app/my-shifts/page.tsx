import { redirect } from "next/navigation.js";
import { dayLabel, myShiftsPageState } from "../../server/app/pages.ts";
import { appPool } from "../../server/app/runtime.ts";
import { currentToken } from "../_server/session.ts";

export const dynamic = "force-dynamic";

const STATION: Record<string, string> = { line: "Line", server: "Server", host: "Host", dish: "Dish" };

export default async function MyShiftsPage() {
  const page = await myShiftsPageState(appPool(), await currentToken());
  if (page.kind === "signed_out") redirect("/login");
  if (page.kind === "forbidden") redirect("/");
  return (
    <main>
      <h1>My shifts</h1>
      <p className="muted">Published shifts from this week on, in {page.timeZone} time.</p>
      {!page.linked ? (
        <p className="card" data-testid="not-linked">
          Your account is not linked to a person on the schedule. A manager can send you a linked invite.
        </p>
      ) : page.weeks.length === 0 ? (
        <p className="card" data-testid="no-shifts">
          Nothing published for you yet.
        </p>
      ) : (
        page.weeks.map((w) => (
          <div className="card" key={`${w.weekStart}-${w.location}`} data-testid="my-week">
            <h2>
              {w.location} · week of {dayLabel(w.weekStart)}
            </h2>
            <table className="list">
              <tbody>
                {w.shifts.map((s) => (
                  <tr key={s.id} data-testid="my-shift">
                    <td>{s.day}</td>
                    <td>
                      {s.start}-{s.end}
                      {s.endsNextDay ? " (next day)" : ""}
                    </td>
                    <td>{STATION[s.station]}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))
      )}
    </main>
  );
}
