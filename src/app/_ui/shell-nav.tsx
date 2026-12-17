"use client";

import { usePathname, useSearchParams } from "next/navigation.js";
import type { ReactNode } from "react";
import { CalendarIcon, CardIcon, ClockIcon, TeamIcon } from "./icons.tsx";

export type NavKey = "schedule" | "team" | "my-shifts" | "billing";

const ITEMS: Record<NavKey, { href: string; label: string; icon: ReactNode }> = {
  schedule: { href: "/schedule", label: "Schedule", icon: <CalendarIcon /> },
  team: { href: "/team", label: "Team", icon: <TeamIcon /> },
  "my-shifts": { href: "/my-shifts", label: "My shifts", icon: <ClockIcon /> },
  billing: { href: "/billing", label: "Billing", icon: <CardIcon /> },
};

const isAt = (pathname: string, href: string) => pathname === href || pathname.startsWith(`${href}/`);

/**
 * The sidebar's links: the sections, then each location's schedule. The schedule page
 * opens the first location when none is named, so that one is current then.
 */
export function SideNav({ items, locations }: { items: NavKey[]; locations: Array<{ id: string; name: string }> }) {
  const pathname = usePathname() ?? "";
  const params = useSearchParams();
  const named = params?.get("location") ?? null;
  const known = locations.some((l) => l.id === named);
  return (
    <>
      <nav aria-label="Main" className="side-nav">
        {items.map((key) => {
          const item = ITEMS[key];
          return (
            <a key={key} className="nav-item" href={item.href} title={item.label} aria-current={isAt(pathname, item.href) ? "page" : undefined}>
              {item.icon}
              <span className="nav-label">{item.label}</span>
            </a>
          );
        })}
      </nav>
      {locations.length > 0 ? (
        <nav aria-label="Locations" className="side-section">
          <p className="side-label">Locations</p>
          {locations.map((l, i) => {
            const current = isAt(pathname, "/schedule") && (named && known ? named === l.id : i === 0);
            return (
              <a key={l.id} className="nav-item sub" href={`/schedule?${new URLSearchParams({ location: l.id })}`} aria-current={current ? "page" : undefined}>
                <span className="loc-dot" aria-hidden="true" />
                <span className="nav-label">{l.name}</span>
              </a>
            );
          })}
        </nav>
      ) : null}
    </>
  );
}

/** Same links without the location query, for the first render before the URL is read. */
export function SideNavFallback({ items }: { items: NavKey[] }) {
  return (
    <nav aria-label="Main" className="side-nav">
      {items.map((key) => (
        <a key={key} className="nav-item" href={ITEMS[key].href}>
          {ITEMS[key].icon}
          <span className="nav-label">{ITEMS[key].label}</span>
        </a>
      ))}
    </nav>
  );
}
