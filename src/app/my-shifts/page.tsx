import { redirect } from "next/navigation.js";
import { dayLabel, myShiftsPageState } from "../../server/app/pages.ts";
import { appPool, demoNow, demoWeekStart } from "../../server/app/runtime.ts";
import { CalendarIcon, PinIcon } from "../_ui/icons.tsx";
import { currentToken } from "../_server/session.ts";

export const dynamic = "force-dynamic";

const STATION: Record<string, string> = { line: "Line", server: "Server", host: "Host", dish: "Dish" };

const minutesOf = (time: string) => {
  const [h = 0, m = 0] = time.split(":").map(Number);
  return h * 60 + m;
};
const length = (s: { start: string; end: string; endsNextDay: boolean }) => minutesOf(s.end) - minutesOf(s.start) + (s.endsNextDay ? 24 * 60 : 0);
const hours = (minutes: number) => `${Math.round((minutes / 60) * 10) / 10} h`;
const zoneName = (timeZone: string) => (timeZone.split("/").pop() ?? timeZone).replaceAll("_", " ");

export default async function MyShiftsPage() {
  const fromDemoWeek = demoWeekStart();
  const page = await myShiftsPageState(appPool(), await currentToken(), demoNow());
  if (page.kind === "signed_out") redirect("/login");
  if (page.kind === "forbidden") redirect("/");
  return (
    <main className="narrow">
      <header className="page-head">
        <div>
          <p className="eyebrow">My shifts</p>
          <h1>Your published shifts</h1>
          <p className="sub">
            From {fromDemoWeek ? `the week of ${dayLabel(fromDemoWeek)}` : "this week"} on, in {zoneName(page.timeZone)} time. Drafts your manager has not published do not show here.
          </p>
        </div>
      </header>
      {!page.linked ? (
        <div className="card empty-state" data-testid="not-linked">
          <span className="e-icon" aria-hidden="true">
            <CalendarIcon />
          </span>
          <h2>Not linked to the schedule yet</h2>
          <p className="muted">Your account is not linked to a person on the schedule. A manager can send you a linked invite.</p>
        </div>
      ) : page.weeks.length === 0 ? (
        <div className="card empty-state" data-testid="no-shifts">
          <span className="e-icon" aria-hidden="true">
            <CalendarIcon />
          </span>
          <h2>Nothing published for you yet</h2>
          <p className="muted">Your shifts appear here once your manager publishes the week.</p>
        </div>
      ) : (
        page.weeks.map((w) => {
          const total = w.shifts.reduce((sum, s) => sum + length(s), 0);
          return (
            <section className="card week-card" key={`${w.weekStart}-${w.location}`} data-testid="my-week" aria-label={`${w.location}, week of ${dayLabel(w.weekStart)}`}>
              <div className="card-head">
                <PinIcon size={16} />
                <h2>{w.location}</h2>
                <span className="badge">Week of {dayLabel(w.weekStart)}</span>
                <span className="total">
                  {w.shifts.length} shift{w.shifts.length === 1 ? "" : "s"} · {hours(total)}
                </span>
              </div>
              <ul className="shift-list">
                {w.shifts.map((s) => (
                  <li key={s.id} className={s.station} data-testid="my-shift">
                    <span className="day">{s.day}</span>
                    <span className="time">
                      {s.start} to {s.end}
                      {s.endsNextDay ? " (next day)" : ""}
                    </span>
                    <span className="st">
                      {STATION[s.station]} · {hours(length(s))}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          );
        })
      )}
    </main>
  );
}
