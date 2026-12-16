import type pg from "pg";
import { withSession } from "../app/context.ts";
import { createLocation, createPerson, setCoverage } from "../app/directory.ts";
import { AppError } from "../app/errors.ts";
import { acceptInvite, createInvite, signUp } from "../app/identity.ts";
import { createShift } from "../app/schedule.ts";
import { addDays, isoWeekday, type LocalDate, type LocalTime } from "../rules/time.ts";
import type { Station } from "../rules/types.ts";

/**
 * A fictional restaurant group with one week of shifts. Every name and address is made
 * up; the emails use the reserved .example domain. The week is clean except for four
 * planted findings, one kind per location, so each publish path can be shown:
 *   Pier 9      a clopening (8 h between a close and the next open)        red
 *   Juniper Ave a server scheduled 42 h                                     yellow
 *   Old Mill    a dish washer scheduled 52.5 h, and no host on Monday night red x2
 */
export const DEMO_ORG = { name: "Harbor Street Kitchens", timeZone: "America/New_York" } as const;

export const DEMO_ACCOUNTS = {
  owner: { name: "Morgan Ellis", email: "owner@harbor-street.example" },
  manager: { name: "Riley Brooks", email: "manager@harbor-street.example" },
  /** Staff account linked to the Pier 9 cook with the clopening, so "my shifts" shows it. */
  staff: { name: "Avery Chen", email: "avery@harbor-street.example" },
} as const;

type Hours = readonly [LocalTime, LocalTime];
interface CrewMember {
  name: string;
  station: Station;
  hours: Hours;
  /** Days off, 0 = Monday. */
  off: readonly number[];
  /** Different hours on some days, 0 = Monday. */
  except?: Readonly<Record<number, Hours>>;
}

const LINE: Hours = ["15:00", "23:00"];
const SERVER: Hours = ["16:00", "23:00"];
const HOST: Hours = ["16:30", "22:30"];
const DISH: Hours = ["16:00", "23:30"];
const OPEN: Hours = ["07:00", "15:00"];

/** Days off rotate so every dinner keeps two cooks, two servers and one host. */
const crew = (names: readonly string[], overrides: Partial<Record<string, Partial<CrewMember>>> = {}): CrewMember[] => {
  const [l1, l2, l3, s1, s2, s3, h1, h2, d1] = names as [string, string, string, string, string, string, string, string, string];
  const base: CrewMember[] = [
    { name: l1, station: "line", hours: LINE, off: [0, 1] },
    { name: l2, station: "line", hours: LINE, off: [2, 3] },
    { name: l3, station: "line", hours: LINE, off: [4, 5] },
    { name: s1, station: "server", hours: SERVER, off: [1, 2] },
    { name: s2, station: "server", hours: SERVER, off: [3, 4] },
    { name: s3, station: "server", hours: SERVER, off: [5, 6] },
    { name: h1, station: "host", hours: HOST, off: [0, 1] },
    { name: h2, station: "host", hours: HOST, off: [2, 3] },
    { name: d1, station: "dish", hours: DISH, off: [0, 6] },
  ];
  return base.map((m) => ({ ...m, ...overrides[m.name] }));
};

export const DEMO_LOCATIONS: ReadonlyArray<{ name: string; crew: CrewMember[] }> = [
  {
    name: "Pier 9",
    crew: [
      // Closes Monday, opens Tuesday: 8 h of rest against a 10 h policy.
      { name: DEMO_ACCOUNTS.staff.name, station: "line", hours: OPEN, off: [5, 6], except: { 0: LINE } },
      ...crew(["Casey Patel", "Taylor Nguyen", "Drew Okafor", "Quinn Foster", "Rowan Shah", "Emery Cole", "Sage Rivera", "Parker Lin", "Dakota Reyes"]),
    ],
  },
  {
    name: "Juniper Ave",
    // Six dinners instead of five: 42 h, over the 40 h yellow line.
    crew: crew(["Harper Kim", "Milo Ortiz", "Blake Morgan", "Reese Alvarez", "Skyler Grant", "Cameron Wu", "Finley Hart", "Hayden Ruiz", "Jules Bennett"], {
      "Reese Alvarez": { off: [1] },
    }),
  },
  {
    name: "Old Mill",
    // Seven nights at 7.5 h: 52.5 h, over the 50 h red line. Both hosts off on Monday.
    crew: crew(["Kai Thompson", "Marlow Singh", "Remy Okafor", "Sawyer Lopez", "Ellis Park", "Noa Fischer", "Tatum Reid", "Arden Silva", "Lane Murphy"], {
      "Lane Murphy": { off: [] },
      "Arden Silva": { off: [0, 2] },
    }),
  },
];

/** Dinner needs two cooks, two servers and a host every day, at every location. */
const COVERAGE: ReadonlyArray<{ station: Station; minStaff: number }> = [
  { station: "line", minStaff: 2 },
  { station: "server", minStaff: 2 },
  { station: "host", minStaff: 1 },
];

export interface DemoSummary {
  orgId: string;
  weekStart: LocalDate;
  accounts: Array<{ email: string; role: "owner" | "manager" | "staff" }>;
  locations: Array<{ id: string; name: string; people: number; shifts: number }>;
}

/**
 * Builds the demo through the same service functions the API uses, as the application
 * role, so every row passes the row-level security policies. It refuses to run twice:
 * the owner's email is taken after the first run.
 */
export async function seedDemo(pool: pg.Pool, options: { weekStart: LocalDate; password: string }): Promise<DemoSummary> {
  if (isoWeekday(options.weekStart) !== 1) throw new RangeError(`the demo week must start on a Monday: ${options.weekStart}`);
  const owner = await signUp(pool, { orgName: DEMO_ORG.name, timeZone: DEMO_ORG.timeZone, ...DEMO_ACCOUNTS.owner, password: options.password }).catch((error: unknown) => {
    if (error instanceof AppError && error.code === "email_taken") throw new AppError("conflict", "the demo is already in this database");
    throw error;
  });

  const built = await withSession(pool, owner.token, async (ctx, client) => {
    const locations: DemoSummary["locations"] = [];
    let staffPerson = "";
    for (const spec of DEMO_LOCATIONS) {
      const location = await createLocation(ctx, client, { name: spec.name });
      for (const rule of COVERAGE) {
        await setCoverage(ctx, client, { locationId: location.id, station: rule.station, daypart: "dinner", minStaff: rule.minStaff });
      }
      let shifts = 0;
      for (const member of spec.crew) {
        const person = await createPerson(ctx, client, { name: member.name });
        if (member.name === DEMO_ACCOUNTS.staff.name) staffPerson = person.id;
        for (let day = 0; day < 7; day++) {
          if (member.off.includes(day)) continue;
          const [start, end] = member.except?.[day] ?? member.hours;
          await createShift(ctx, client, { locationId: location.id, personId: person.id, station: member.station, date: addDays(options.weekStart, day), start, end });
          shifts++;
        }
      }
      locations.push({ id: location.id, name: spec.name, people: spec.crew.length, shifts });
    }
    const managerLink = await createInvite(ctx, client, { role: "manager" });
    const staffLink = await createInvite(ctx, client, { role: "staff", personId: staffPerson });
    return { locations, managerLink, staffLink };
  });

  await acceptInvite(pool, { token: built.managerLink, ...DEMO_ACCOUNTS.manager, password: options.password });
  await acceptInvite(pool, { token: built.staffLink, ...DEMO_ACCOUNTS.staff, password: options.password });
  return {
    orgId: owner.orgId,
    weekStart: options.weekStart,
    accounts: [
      { email: DEMO_ACCOUNTS.owner.email, role: "owner" },
      { email: DEMO_ACCOUNTS.manager.email, role: "manager" },
      { email: DEMO_ACCOUNTS.staff.email, role: "staff" },
    ],
    locations: built.locations,
  };
}
