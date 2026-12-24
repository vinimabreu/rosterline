import { tool } from "ai";
import { z } from "zod";
import { DAYPARTS, STATIONS, type Daypart, type Station } from "../rules/types.ts";
import type { FactPerson, WeekFacts } from "./facts.ts";

/**
 * The assistant's tools. They only read the facts of the one week the manager has open,
 * loaded before the model was called: there is no input for an organization, a location
 * or another week, so a question cannot reach anything else.
 */

const fold = (s: string) =>
  s
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();

/** A full name, or a first or last name that only one person in the week has. */
export function findPerson(people: readonly FactPerson[], query: string): FactPerson | null {
  const q = fold(query);
  if (!q) return null;
  const exact = people.find((p) => fold(p.name) === q);
  if (exact) return exact;
  const partial = people.filter((p) => fold(p.name).split(" ").includes(q));
  return partial.length === 1 ? (partial[0] ?? null) : null;
}

interface NoMinimum {
  daypart: Daypart;
  stations: Station[];
  /** Only when the station has a minimum on some of the days and none on these. */
  dates?: string[];
}

/**
 * The third state, said out loud: the stations nobody set a minimum for. The rows leave the
 * daypart's hours out on purpose. The checker takes tool results as evidence, so a time given
 * here would let through a draft that proposes a shift at that time; a short finding already
 * says when it is short.
 */
function coverageFor(facts: WeekFacts, dates: readonly string[]) {
  if (!facts.coverage) return {};
  const minimums = facts.coverage.filter((c) => dates.includes(c.date));
  const noMinimum: NoMinimum[] = DAYPARTS.flatMap((daypart) => {
    const without = STATIONS.map((station) => ({ station, dates: dates.filter((date) => !minimums.some((c) => c.date === date && c.daypart === daypart && c.station === station)) }));
    const always = without.filter((w) => w.dates.length === dates.length).map((w) => w.station);
    const sometimes = without.filter((w) => w.dates.length > 0 && w.dates.length < dates.length);
    return [...(always.length > 0 ? [{ daypart, stations: always }] : []), ...sometimes.map((w) => ({ daypart, stations: [w.station], dates: w.dates }))];
  });
  return { coverage: { minimums, noMinimum } };
}

export function weekOverview(facts: WeekFacts) {
  return {
    location: facts.location,
    weekStart: facts.weekStart,
    timeZone: facts.timeZone,
    days: facts.days,
    totals: facts.totals,
    publication: facts.publication,
    toPublish: facts.toPublish,
    findings: facts.findings,
    ...coverageFor(facts, facts.days.map((d) => d.date)),
    people: facts.people.map((p) => ({ name: p.name, hours: p.hours, shifts: p.shifts.length })),
  };
}

export function personShifts(facts: WeekFacts, name: string) {
  const person = findPerson(facts.people, name);
  if (!person) {
    // The note never repeats what the model asked for: tool results are the checker's
    // evidence, and an echoed name or date would count as found in the schedule.
    return { found: false as const, note: `No one by that name works at ${facts.location} this week.`, people: facts.people.map((p) => p.name) };
  }
  return {
    found: true as const,
    name: person.name,
    hours: person.hours,
    shifts: person.shifts,
    findings: facts.findings.filter((f) => f.person === person.name),
  };
}

export function daySchedule(facts: WeekFacts, date: string) {
  const day = facts.days.find((d) => d.date === date);
  if (!day) return { found: false as const, note: `That date is not in the week of ${facts.weekStart}.`, days: facts.days };
  const shifts = facts.people
    .flatMap((p) => p.shifts.filter((s) => s.date === date).map((s) => ({ name: p.name, station: s.station, start: s.start, end: s.end, endsNextDay: s.endsNextDay, hours: s.hours })))
    .sort((a, b) => a.start.localeCompare(b.start) || a.station.localeCompare(b.station) || a.name.localeCompare(b.name));
  return { found: true as const, date, day: day.day, shifts, findings: facts.findings.filter((f) => f.date === date), ...coverageFor(facts, [date]) };
}

export const TOOL_NAMES = ["week_overview", "person_shifts", "day_schedule"] as const;

export function assistantTools(facts: WeekFacts) {
  return {
    week_overview: tool({
      description:
        "The open week at this location: totals, every finding (invalid, red, yellow) with its message, what publishing still needs, and each person's weekly hours. Call this first for any question about problems, hours or publishing.",
      inputSchema: z.object({}),
      execute: async () => weekOverview(facts),
    }),
    person_shifts: tool({
      description: "One person's shifts this week at this location (local times), weekly hours, and the findings about them.",
      inputSchema: z.object({ name: z.string().min(1).max(80).describe("Full name, or a first or last name") }),
      execute: async ({ name }) => personShifts(facts, name),
    }),
    day_schedule: tool({
      description: "Everyone working on one day of this week at this location, by start time and station, with that day's findings.",
      inputSchema: z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe("A date in this week, YYYY-MM-DD") }),
      execute: async ({ date }) => daySchedule(facts, date),
    }),
  };
}
