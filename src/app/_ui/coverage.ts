/** Shared by the schedule page and the board: what the coverage rule measures at a location, in words. */

type Rule = { station: string; daypart: "lunch" | "dinner"; minStaff: number; weekdays: number[] | null };
type Dayparts = Record<"lunch" | "dinner", { start: string; end: string }> | null;

const ORDER = ["line", "server", "host", "dish"];
const NAME = { lunch: "Lunch", dinner: "Dinner" } as const;

/** The dayparts that have at least one minimum here, in the order of the day. */
export const measuredDayparts = (coverage: Rule[]) => (["lunch", "dinner"] as const).filter((part) => coverage.some((c) => c.daypart === part));

/** "Dinner 17:00 to 22:00: 2 line, 2 server, 1 host", one clause per measured daypart. */
export function coverageSummary(coverage: Rule[], dayparts: Dayparts): string {
  const parts = measuredDayparts(coverage).map((part) => {
    const rules = coverage.filter((c) => c.daypart === part).sort((a, b) => ORDER.indexOf(a.station) - ORDER.indexOf(b.station));
    const window = dayparts ? ` ${dayparts[part].start} to ${dayparts[part].end}` : "";
    const someDays = rules.some((r) => r.weekdays !== null) ? ", on set days" : "";
    return `${NAME[part]}${window}: ${rules.map((r) => `${r.minStaff} ${r.station}`).join(", ")}${someDays}`;
  });
  return parts.length ? parts.join("; ") : "No minimums set for this location";
}
