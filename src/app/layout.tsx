import type { ReactNode } from "react";
import "./globals.css";
import { sessionSummary } from "../server/app/pages.ts";
import { appPool } from "../server/app/runtime.ts";
import { LogoutButton } from "./_ui/auth-forms.tsx";
import { currentToken } from "./_server/session.ts";

export const metadata = { title: "Rosterline" };

export default async function RootLayout({ children }: { children: ReactNode }) {
  const token = await currentToken();
  const session = token ? await sessionSummary(appPool(), token) : null;
  return (
    <html lang="en">
      <body>
        <header className="topbar">
          <a className="brand" href="/">
            Rosterline
          </a>
          <nav>
            {session && session.role !== "staff" ? (
              <>
                <a href="/schedule">Schedule</a>
                <a href="/team">Team</a>
              </>
            ) : null}
            {session ? <a href="/my-shifts">My shifts</a> : null}
            {session && session.role !== "staff" ? <a href="/billing">Billing</a> : null}
          </nav>
          {session ? (
            <>
              <span className="who" data-testid="who">
                {session.name} · {session.orgName} · {session.role}
              </span>
              <LogoutButton />
            </>
          ) : (
            <>
              <a href="/login">Sign in</a>
              <a href="/signup">Create a group</a>
            </>
          )}
        </header>
        {children}
      </body>
    </html>
  );
}
