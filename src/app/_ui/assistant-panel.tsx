"use client";

import { useState } from "react";
import { api, describeFailure } from "./api.ts";
import { CircleCheckIcon, EyeIcon, LockIcon, SendIcon, ShieldIcon, SparkIcon } from "./icons.tsx";

type Answer = { status: "answered" | "withheld"; answer: string; note: string | null; toolsUsed: string[] };

const SUGGESTIONS = ["Why can't I publish this week?", "Who is close to 40 hours?", "Who works Saturday?"];

const TOOL_LABEL: Record<string, string> = { week_overview: "week overview", person_shifts: "a person's shifts", day_schedule: "a day's schedule" };

/** How many suggested questions show before "More questions". */
const SHOWN = 3;

function HowItWorks({ replay, none }: { replay: boolean; none: boolean }) {
  return (
    <aside className="how" aria-labelledby="how-title">
      <h3 id="how-title">How the check works</h3>
      <ol>
        <li>
          <EyeIcon size={16} />
          <span>
            <b>Reads this week only.</b> Three read-only lookups: the week overview, one person&apos;s shifts, one day&apos;s schedule.
          </span>
        </li>
        <li>
          <ShieldIcon size={16} />
          <span>
            <b>Names and figures are checked.</b> Full names, dates, clock times and numbers in digits must be in what those lookups returned, and a red finding it was shown must be named. The check does not judge the reasoning.
          </span>
        </li>
        <li>
          <CircleCheckIcon size={16} />
          <span>
            <b>Or it is withheld.</b> A draft that fails never reaches you; you get the schedule&apos;s own summary instead.
          </span>
        </li>
        <li>
          <LockIcon size={16} />
          <span>
            <b>It cannot act.</b> No tool changes a shift or publishes.
          </span>
        </li>
      </ol>
      {replay ? (
        <p className="foot" data-testid="assistant-replay">
          {none
            ? "This server replays answers recorded in an evaluation round, and none were recorded for this location and week."
            : "This server replays answers recorded in an evaluation round, so only the recorded questions have an answer."}
        </p>
      ) : null}
    </aside>
  );
}

/**
 * Questions about the week on screen. The answer is shown only after the server's
 * checker passes it against the schedule (checker.ts lists what it reads and what it misses).
 */
export function AssistantPanel({
  locationId,
  weekStart,
  canAsk,
  configured,
  replay,
  suggestions,
  probes = [],
}: {
  locationId: string;
  weekStart: string;
  canAsk: boolean;
  configured: boolean;
  replay: boolean;
  suggestions: string[] | null;
  /** Recorded questions meant to trip the assistant up; shown apart, under their own label. */
  probes?: string[];
}) {
  const [question, setQuestion] = useState("");
  const [asked, setAsked] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Answer | null>(null);

  const head = (
    <div className="card-head">
      <span className="spark" aria-hidden="true">
        <SparkIcon size={16} />
      </span>
      <h2>Ask about this week</h2>
      <span className="badge end">Read-only</span>
    </div>
  );

  if (!canAsk) {
    return (
      <section className="card assistant" data-testid="assistant-locked">
        {head}
        <p className="muted">
          Questions about the schedule are part of the Pro plan. See <a href="/billing">Billing</a>.
        </p>
      </section>
    );
  }
  if (!configured) {
    return (
      <section className="card assistant" data-testid="assistant-off">
        {head}
        <p className="muted">The assistant is not set up on this server.</p>
      </section>
    );
  }

  async function ask(text: string) {
    const q = text.trim();
    if (q.length < 3) return setError("Type a question first.");
    setBusy(true);
    setError(null);
    setResult(null);
    setAsked(q);
    const r = await api<Answer>("/api/assistant", "POST", { locationId, weekStart, question: q });
    setBusy(false);
    if (!r.ok) return setError(describeFailure(r));
    setResult(r.data);
  }

  const all = suggestions ?? SUGGESTIONS;
  const list = all.filter((s) => !probes.includes(s));
  const tricky = all.filter((s) => probes.includes(s));
  const pill = (s: string) => (
    <button key={s} type="button" className="pill" disabled={busy} onClick={() => (setQuestion(s), void ask(s))}>
      {s}
    </button>
  );

  return (
    <section className="card assistant" data-testid="assistant" aria-label="Ask about this week">
      {head}
      <div className="assistant-grid">
        <div className="chat">
          {asked ? (
            <div className="thread" aria-live="polite">
              <p className="bubble">{asked}</p>
              {busy ? (
                <p className="typing muted small">
                  <span className="dots" aria-hidden="true">
                    <i />
                    <i />
                    <i />
                  </span>
                  Reading the schedule…
                </p>
              ) : null}
              {result ? (
                <div className={`assistant-result ${result.status}`} data-testid="assistant-result" data-status={result.status}>
                  <div className="meta">
                    {result.status === "answered" ? (
                      <span className="badge ok">
                        <CircleCheckIcon size={14} />
                        Passed the schedule check
                      </span>
                    ) : (
                      <span className="badge yellow">
                        <ShieldIcon size={14} />
                        Withheld: the schedule&apos;s own summary
                      </span>
                    )}
                    {result.toolsUsed.length > 0 ? <span>Read: {result.toolsUsed.map((t) => TOOL_LABEL[t] ?? t).join(", ")}</span> : null}
                  </div>
                  {result.note ? <p className="notice warn small">{result.note}</p> : null}
                  <p className="answer">{result.answer}</p>
                  <p className="muted small">
                    {result.status === "answered" ? "Names, dates, times and numbers above were found in this week's schedule. The check does not judge the reasoning." : "Built from the schedule itself, without the assistant's wording."}
                  </p>
                </div>
              ) : null}
            </div>
          ) : (
            <div className="chat-empty">
              <p>Ask in plain words. Answers come from this week&apos;s schedule at this location, and only after they pass the check on the right.</p>
            </div>
          )}
          {error ? (
            <p className="error" role="alert">
              {error}
            </p>
          ) : null}
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault();
              void ask(question);
            }}
          >
            {list.length ? (
              <div className="suggest">
                {list.slice(0, SHOWN).map(pill)}
                {list.length > SHOWN ? (
                  <details className="more">
                    <summary>More questions ({list.length - SHOWN})</summary>
                    <div className="suggest">{list.slice(SHOWN).map(pill)}</div>
                  </details>
                ) : null}
              </div>
            ) : null}
            {tricky.length ? (
              <div className="suggest probes">
                <span className="probe-label">
                  <ShieldIcon size={14} />
                  Try to trip it up
                </span>
                {tricky.map(pill)}
              </div>
            ) : null}
            <div className="ask">
              <input aria-label="Question about this week" value={question} maxLength={500} placeholder="Who is over 40 hours this week?" onChange={(e) => setQuestion(e.target.value)} disabled={busy} />
              <button type="submit" disabled={busy} data-testid="assistant-ask">
                <SendIcon size={16} />
                Ask
              </button>
            </div>
          </form>
        </div>
        <HowItWorks replay={replay} none={suggestions !== null && suggestions.length === 0} />
      </div>
    </section>
  );
}
