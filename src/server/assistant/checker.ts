/**
 * Checks a drafted answer against what the tools returned, with no model involved.
 *
 * - Every date, time, number and person's name in the answer must appear in the tool
 *   results, or in the location, week start and time zone the instructions state (the
 *   caller passes those in with the tool results). "7 am" and "07:00" are the same time;
 *   "Dec 21" is a date of the week.
 * - Every red or invalid finding the model was shown must be cited: by the person's full
 *   or first name or, for a finding about a day, by that day. That is a name check only;
 *   a draft that names the person while calling the week fine still passes it.
 *
 * Limits, on purpose: numbers written as words ("three"), weekday names, a lone first
 * name nobody has, and times in other forms ("21h00", "9 in the morning"), whose digits
 * are checked only as numbers, are not caught. The checker does not judge whether a
 * sentence reads the schedule correctly. Anything that fails is withheld, never shown
 * with a warning.
 */

export interface Unsupported {
  kind: "date" | "time" | "number" | "name";
  text: string;
}

export interface Check {
  grounded: boolean;
  unsupported: Unsupported[];
  /** Messages of red or invalid findings the model saw but did not cite. */
  missingRed: string[];
  /** The answer was empty, so there is nothing to show. */
  empty: boolean;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"] as const;
const WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"] as const;

// Capitalized words that start a two-word phrase without being a name.
const NOT_NAMES = new Set(
  (
    "a an and also after all as at before both but by each every for from given he her here his how i if in it its no not note now of on or our " +
    "please she so that the their then there these they this those to we what when where which who why with without yes you your " +
    "monday tuesday wednesday thursday friday saturday sunday mon tue wed thu fri sat sun " +
    "january february march april may june july august september october november december jan feb mar apr jun jul aug sep sept oct nov dec " +
    "red yellow invalid line server host dish lunch dinner publish publishing published override rest week weekly hours hour shift shifts " +
    "coverage finding findings schedule staff manager managers owner billing team new york america time eastern pacific central today tomorrow " +
    "monday's tuesday's wednesday's thursday's friday's saturday's sunday's ok okay " +
    "chef sous cook cooks washer dishwasher bartender busser runner prep kitchen front back house"
  ).split(" "),
);

const fold = (s: string) => s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const num = (s: string) => String(Number.parseFloat(s));
const pad = (n: number) => String(n).padStart(2, "0");

function strings(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") out.push(value);
  else if (typeof value === "number" || typeof value === "boolean") out.push(String(value));
  else if (Array.isArray(value)) for (const v of value) strings(v, out);
  else if (value && typeof value === "object") for (const v of Object.values(value)) strings(v, out);
  return out;
}

interface RedFinding {
  person: string | null;
  date: string;
  message: string;
}

function redFindings(value: unknown, out: RedFinding[] = []): RedFinding[] {
  if (Array.isArray(value)) for (const v of value) redFindings(v, out);
  else if (value && typeof value === "object") {
    const o = value as Record<string, unknown>;
    if ((o.severity === "red" || o.severity === "invalid") && typeof o.message === "string" && typeof o.date === "string") {
      out.push({ person: typeof o.person === "string" ? o.person : null, date: o.date, message: o.message });
    }
    for (const v of Object.values(o)) redFindings(v, out);
  }
  return out;
}

/** What the tool results contain, in the forms an answer may use. */
function corpus(outputs: readonly unknown[]) {
  const text = strings(outputs).join("\n");
  const times = new Set(text.match(/\b(?:[01]\d|2[0-3]):[0-5]\d\b/g) ?? []);
  const dates = new Set(text.match(/\b\d{4}-\d{2}-\d{2}\b/g) ?? []);
  const numbers = new Set<string>();
  const rest = text.replace(/\b\d{4}-\d{2}-\d{2}\b/g, " ").replace(/\b\d{1,2}:\d{2}\b/g, " ");
  for (const n of rest.match(/\d+(?:\.\d+)?/g) ?? []) numbers.add(num(n));
  const monthDays = new Set<string>();
  const weekdays = new Map<string, string>();
  for (const d of dates) {
    const [y, m, day] = d.split("-").map(Number) as [number, number, number];
    monthDays.add(`${MONTHS[m - 1]} ${day}`);
    numbers.add(String(y));
    numbers.add(String(day));
    const weekday = WEEKDAYS[(new Date(Date.UTC(y, m - 1, day)).getUTCDay() + 6) % 7] as string;
    weekdays.set(d, weekday);
  }
  for (const t of times) for (const part of t.split(":")) numbers.add(num(part));
  // A duration may be written either way: "37.5 h" and "37 h 30 min" are the same.
  for (const m of text.matchAll(/(\d+(?:\.\d+)?) h(?: (\d+) min)?\b/g)) {
    const minutes = Math.round(Number.parseFloat(m[1] as string) * 60) + Number(m[2] ?? 0);
    numbers.add(num(String(minutes / 60)));
    numbers.add(String(Math.floor(minutes / 60)));
    if (minutes % 60) numbers.add(String(minutes % 60));
  }
  return { folded: fold(text), times, dates, numbers, monthDays, weekdays };
}

/** "7 am", "7:30pm" and "19:30" as HH:MM, or null when it is not a time. */
function clock(hours: number, minutes: number, meridiem: string | undefined): string | null {
  if (minutes > 59) return null;
  if (!meridiem) return hours <= 23 ? `${pad(hours)}:${pad(minutes)}` : null;
  if (hours < 1 || hours > 12) return null;
  const pm = meridiem.toLowerCase().startsWith("p");
  return `${pad((hours % 12) + (pm ? 12 : 0))}:${pad(minutes)}`;
}

export function checkAnswer(answer: string, toolOutputs: readonly unknown[], knownNames: readonly string[] = []): Check {
  const facts = corpus(toolOutputs);
  const unsupported: Unsupported[] = [];
  const flag = (kind: Unsupported["kind"], text: string) => {
    if (!unsupported.some((u) => u.kind === kind && u.text === text)) unsupported.push({ kind, text });
  };
  // Each pass blanks what it read, so "2026-12-21" is not read again as numbers.
  let work = answer;
  const take = (re: RegExp, fn: (m: RegExpExecArray) => void) => {
    work = work.replace(re, (...args) => {
      fn(args.slice(0, -2) as unknown as RegExpExecArray);
      return " ".repeat(String(args[0]).length);
    });
  };

  take(/\b\d{4}-\d{2}-\d{2}\b/g, (m) => {
    if (!facts.dates.has(m[0])) flag("date", m[0]);
  });
  take(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b(?:,?\s+(\d{4})\b)?/gi, (m) => {
    const key = `${(m[1] as string).toLowerCase()} ${Number(m[2])}`;
    if (!facts.monthDays.has(key) || (m[3] && !facts.numbers.has(m[3]))) flag("date", m[0].trim());
  });
  take(/\b(\d{1,2}):(\d{2})\s*([ap]\.?m\.?)?(?![\w:])/gi, (m) => {
    const t = clock(Number(m[1]), Number(m[2]), m[3]);
    if (!t || !facts.times.has(t)) flag("time", m[0].trim());
  });
  take(/\b(\d{1,2})\s*([ap]\.?m\.?)(?!\w)/gi, (m) => {
    const t = clock(Number(m[1]), 0, m[2]);
    if (!t || !facts.times.has(t)) flag("time", m[0].trim());
  });
  take(/\d+(?:\.\d+)?/g, (m) => {
    if (!facts.numbers.has(num(m[0]))) flag("number", m[0]);
  });

  // Names: anyone in the organization the tools did not return, and any two-word
  // capitalized phrase that is neither a known name nor in the tool results.
  const foldedAnswer = fold(answer);
  const known = knownNames.map((n) => ({ name: n, folded: fold(n) }));
  for (const k of known) {
    if (new RegExp(`\\b${escape(k.folded)}\\b`).test(foldedAnswer) && !facts.folded.includes(k.folded)) flag("name", k.name);
  }
  // A run of capitalized words is read word by word: a word is accounted for when it is
  // a common word or appears in the tool results ("Avery", "Pier"). Two or more
  // unaccounted words in a row read as a name nobody returned ("Robin Vale").
  const corpusWords = new Set(facts.folded.split(/[^a-z0-9]+/).filter(Boolean));
  const accounted = (w: string) => {
    const f = fold(w).replace(/['’]s$/, "");
    return NOT_NAMES.has(f) || corpusWords.has(f);
  };
  for (const m of answer.matchAll(/[A-Z][a-z'’-]+(?:\s+[A-Z][a-z'’-]+)+/g)) {
    const words = m[0].split(/\s+/);
    const sentenceStart = m.index === 0 || /[.!?:]\s*$|\n\s*$/.test(answer.slice(0, m.index));
    let run: string[] = [];
    const close = (atStart: boolean) => {
      // "Ask Robin Vale" at the start of a sentence: the first word is the verb.
      const name = atStart && run.length >= 3 ? run.slice(1) : run;
      if (name.length >= 2) flag("name", name.join(" ").replace(/['’]s$/, ""));
      run = [];
    };
    let runStartsSentence = sentenceStart;
    words.forEach((w, k) => {
      if (accounted(w)) {
        close(runStartsSentence);
        runStartsSentence = false;
      } else {
        if (run.length === 0) runStartsSentence = sentenceStart && k === 0;
        run.push(w);
      }
    });
    close(runStartsSentence);
  }

  const missingRed: string[] = [];
  const seen = new Set<string>();
  const says = (words: string) => new RegExp(`(?<![\\w-])${escape(fold(words))}(?![\\w-])`).test(foldedAnswer);
  for (const r of redFindings(toolOutputs)) {
    if (seen.has(r.message)) continue;
    seen.add(r.message);
    // A person's finding is cited by the full or first name; a day's finding by that day.
    const cited = r.person ? says(r.person) || says(r.person.split(" ")[0] ?? r.person) : [r.date, ...dayNames(r.date, facts.weekdays)].some(says);
    if (!cited) missingRed.push(r.message);
  }
  const empty = answer.trim().length === 0;
  return { grounded: !empty && unsupported.length === 0 && missingRed.length === 0, unsupported, missingRed, empty };
}

function dayNames(date: string, weekdays: Map<string, string>): string[] {
  const [, m, d] = date.split("-").map(Number) as [number, number, number];
  const weekday = weekdays.get(date);
  return [`${MONTHS[m - 1]} ${d}`, ...(weekday ? [weekday, weekday.slice(0, 3)] : [])];
}
