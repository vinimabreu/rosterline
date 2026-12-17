import { Suspense, type ReactNode } from "react";
import "./globals.css";
import { navState } from "../server/app/pages.ts";
import { appPool } from "../server/app/runtime.ts";
import { LogoutButton } from "./_ui/auth-forms.tsx";
import { Mark } from "./_ui/icons.tsx";
import { SideNav, SideNavFallback, type NavKey } from "./_ui/shell-nav.tsx";
import { currentToken } from "./_server/session.ts";

export const metadata = { title: "Rosterline", description: "Shift scheduling for a restaurant group, with the house rules checked before anyone sees the week." };

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");

const PLAN_NAME: Record<string, string> = { starter: "Starter plan", pro: "Pro plan" };

export default async function RootLayout({ children }: { children: ReactNode }) {
  const token = await currentToken();
  const nav = token ? await navState(appPool(), token) : null;
  if (!nav) {
    return (
      <html lang="en">
        <body className="public">{children}</body>
      </html>
    );
  }
  // "My shifts" only for an account linked to a person on the schedule; a manager who is not on it has none.
  const items: NavKey[] = nav.role === "staff" ? ["my-shifts"] : ["schedule", "team", ...(nav.linked ? (["my-shifts"] as const) : []), "billing"];
  const planLine = nav.role === "staff" ? "Staff" : nav.plan ? (PLAN_NAME[nav.plan] ?? nav.plan) : "No plan";
  return (
    <html lang="en">
      <body>
        <div className="shell">
          <aside className="sidebar">
            <div className="sidebar-inner">
              <a className="workspace" href="/">
                <Mark size={30} />
                <span className="workspace-name">
                  <b>{nav.orgName}</b>
                  <small>{planLine}</small>
                </span>
              </a>
              <Suspense fallback={<SideNavFallback items={items} />}>
                <SideNav items={items} locations={nav.locations} />
              </Suspense>
              <div className="me" data-testid="who">
                <span className="avatar" aria-hidden="true">
                  {initials(nav.name)}
                </span>
                <span className="me-name">
                  <b>{nav.name}</b>
                  <small>{nav.role}</small>
                </span>
                <LogoutButton compact />
              </div>
            </div>
          </aside>
          <div className="content">{children}</div>
        </div>
      </body>
    </html>
  );
}
