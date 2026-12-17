"use client";

import { useState } from "react";
import { api, describeFailure } from "./api.ts";

type Answer = { status: "answered" | "withheld"; answer: string; note: string | null; toolsUsed: string[] };

const SUGGESTIONS = ["Why can't I publish this week?", "Who is close to 40 hours?", "Who works Saturday?"];

const TOOL_LABEL: Record<string, string> = { week_overview: "week overview", person_shifts: "a person's shifts", day_schedule: "a day's schedule" };

/**
 * Questions about the week on screen. The answer is shown only after the server has
 * checked every name, date, time and number in it against the schedule.
 */
export function AssistantPanel({
  locationId,
  weekStart,
  canAsk,
  configured,
  replay,
  suggestions,
}: {
  locationId: string;
  weekStart: string;
  canAsk: boolean;
  configured: boolean;
  replay: boolean;
  suggestions: string[] | null;
}) {
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Answer | null>(null);

  if (!canAsk) {
    return (
      <div className="card" data-testid="assistant-locked">
        <h2>Ask about this week</h2>
        <p className="muted">Questions about the schedule are part of the Pro plan. See Billing.</p>
      </div>
    );
  }
  if (!configured) {
    return (
      <div className="card" data-testid="assistant-off">
        <h2>Ask about this week</h2>
        <p className="muted">The assistant is not set up on this server.</p>
      </div>
    );
  }

  async function ask(text: string) {
    const q = text.trim();
    if (q.length < 3) return setError("Type a question first.");
    setBusy(true);
    setError(null);
    setResult(null);
    const r = await api<Answer>("/api/assistant", "POST", { locationId, weekStart, question: q });
    setBusy(false);
    if (!r.ok) return setError(describeFailure(r));
    setResult(r.data);
  }

  return (
    <div className="card" data-testid="assistant">
      <h2>Ask about this week</h2>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          void ask(question);
        }}
      >
        <div className="row">
          <input aria-label="Question about this week" value={question} maxLength={500} placeholder="Who is over 40 hours?" onChange={(e) => setQuestion(e.target.value)} disabled={busy} />
          <button type="submit" disabled={busy} data-testid="assistant-ask">
            {busy ? "Reading the schedule..." : "Ask"}
          </button>
        </div>
        <div className="row">
          {(suggestions ?? SUGGESTIONS).map((s) => (
            <button key={s} type="button" className="pill" disabled={busy} onClick={() => (setQuestion(s), void ask(s))}>
              {s}
            </button>
          ))}
        </div>
      </form>
      {replay ? (
        <p className="muted small" data-testid="assistant-replay">
          {suggestions && suggestions.length === 0
            ? "Answers on this server are replayed from a recorded evaluation round, and none were recorded for this location and week."
            : "Answers on this server are replayed from a recorded evaluation round, so only recorded questions have an answer."}
        </p>
      ) : null}
      {error ? (
        <p className="error" role="alert">
          {error}
        </p>
      ) : null}
      {result ? (
        <div className="stack assistant-result" data-testid="assistant-result" data-status={result.status}>
          {result.note ? <p className="notice warn">{result.note}</p> : null}
          <p className="answer">{result.answer}</p>
          <p className="muted">
            {result.status === "answered" ? "Every name, date, time and number above was checked against this week's schedule." : "Built from the schedule itself, without the assistant's wording."}
            {result.toolsUsed.length > 0 ? ` Read: ${result.toolsUsed.map((t) => TOOL_LABEL[t] ?? t).join(", ")}.` : ""}
          </p>
        </div>
      ) : null}
      <p className="muted">The assistant only reads this week. It cannot change shifts or publish.</p>
    </div>
  );
}
