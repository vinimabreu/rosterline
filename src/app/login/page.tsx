import { redirect } from "next/navigation.js";
import { sessionSummary } from "../../server/app/pages.ts";
import { appPool } from "../../server/app/runtime.ts";
import { LoginForm } from "../_ui/auth-forms.tsx";
import { AlertIcon, CircleCheckIcon, EyeIcon, LockIcon, Mark, ShieldIcon, SparkIcon } from "../_ui/icons.tsx";
import { currentToken } from "../_server/session.ts";

export const dynamic = "force-dynamic";

/** Five rows of the demo's Pier 9 week, drawn the way the schedule draws them (06:00 to 24:00 a day). */
const WEEK = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const PREVIEW: Array<{ name: string; station: string; shifts: Array<[day: number, start: number, end: number, flagged?: boolean]> }> = [
  { name: "Avery C.", station: "line", shifts: [[0, 15, 23, true], [1, 7, 15, true], [2, 7, 15], [3, 7, 15], [4, 7, 15]] },
  { name: "Casey P.", station: "line", shifts: [[2, 15, 23], [3, 15, 23], [4, 15, 23], [5, 15, 23], [6, 15, 23]] },
  { name: "Dakota R.", station: "dish", shifts: [[1, 16, 23.5], [2, 16, 23.5], [3, 16, 23.5], [4, 16, 23.5], [5, 16, 23.5]] },
  { name: "Emery C.", station: "server", shifts: [[0, 16, 23], [1, 16, 23], [2, 16, 23], [3, 16, 23], [4, 16, 23]] },
  { name: "Parker L.", station: "host", shifts: [[0, 16.5, 22.5], [1, 16.5, 22.5], [4, 16.5, 22.5], [5, 16.5, 22.5], [6, 16.5, 22.5]] },
];
const x = (day: number, hour: number) => ((day + (hour - 6) / 18) / 7) * 100;

export default async function LoginPage() {
  const token = await currentToken();
  if (token && (await sessionSummary(appPool(), token))) redirect("/");
  return (
    <main className="auth-split">
      <div className="auth-side">
        <a className="brand" href="/">
          <Mark size={30} />
          Rosterline
        </a>
        <div className="auth-form">
          <h1>Sign in</h1>
          <p className="lede">Shift schedules for a restaurant group, checked against the house rules before anyone sees them.</p>
          <div className="card">
            <LoginForm />
          </div>
          <p className="below">
            New restaurant group? <a href="/signup">Create one</a>.
          </p>
        </div>
        <p className="auth-legal">Plans run in Stripe test mode; no real card is charged.</p>
      </div>
      <section className="showcase" aria-label="What Rosterline does">
        <div className="preview" aria-hidden="true">
          <div className="preview-head">
            <b>Pier 9</b>
            <span>Week of Dec 21</span>
            <span className="badge red">1 red</span>
          </div>
          <div className="preview-row preview-days">
            <span />
            <span className="preview-track">
              {WEEK.map((d) => (
                <em key={d}>{d}</em>
              ))}
            </span>
          </div>
          {PREVIEW.map((row) => (
            <div className="preview-row" key={row.name}>
              <span>{row.name}</span>
              <span className="preview-track">
                {row.shifts.map(([day, start, end, flagged]) => (
                  <i key={day} className={flagged ? "flagged" : row.station} style={{ left: `${x(day, start)}%`, width: `${x(day, end) - x(day, start)}%` }} />
                ))}
                {row.name === "Avery C." ? <b className="preview-rest" style={{ left: `${x(0, 23)}%`, width: `${x(1, 7) - x(0, 23)}%` }} /> : null}
              </span>
            </div>
          ))}
          <span className="float alert">
            <AlertIcon size={15} />
            Short rest: 8 h before Tuesday 07:00
          </span>
          <span className="float check">
            <CircleCheckIcon size={15} />
            Checked against the house rules
          </span>
        </div>
        <h2>Every week is checked before it goes out.</h2>
        <ul>
          <li>
            <ShieldIcon />
            <span>Rest between shifts, weekly hours and coverage are measured against your own house rules.</span>
          </li>
          <li>
            <LockIcon />
            <span>A week with a red finding publishes only with a manager&apos;s written reason, kept in an insert-only log.</span>
          </li>
          <li>
            <EyeIcon />
            <span>Staff see their own shifts once they are published, never a draft.</span>
          </li>
          <li>
            <SparkIcon />
            <span>Ask about the week. Each answer is checked against the schedule before you see it, and one that fails the check is withheld.</span>
          </li>
        </ul>
      </section>
    </main>
  );
}
