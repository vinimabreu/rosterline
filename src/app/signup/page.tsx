import { redirect } from "next/navigation.js";
import { sessionSummary } from "../../server/app/pages.ts";
import { appPool } from "../../server/app/runtime.ts";
import { SignupForm } from "../_ui/auth-forms.tsx";
import { Mark } from "../_ui/icons.tsx";
import { currentToken } from "../_server/session.ts";

export const dynamic = "force-dynamic";

export default async function SignupPage() {
  const token = await currentToken();
  if (token && (await sessionSummary(appPool(), token))) redirect("/");
  return (
    <main className="auth-single">
      <a className="brand" href="/">
        <Mark size={30} />
        Rosterline
      </a>
      <h1>Create a restaurant group</h1>
      <p className="lede">You become its owner. Add locations and people next, then invite your managers and staff.</p>
      <div className="card">
        <SignupForm />
      </div>
      <p className="below">
        Already have an account? <a href="/login">Sign in</a>.
      </p>
    </main>
  );
}
