import { redirect } from "next/navigation.js";
import { sessionSummary } from "../../server/app/pages.ts";
import { appPool } from "../../server/app/runtime.ts";
import { SignupForm } from "../_ui/auth-forms.tsx";
import { currentToken } from "../_server/session.ts";

export const dynamic = "force-dynamic";

export default async function SignupPage() {
  const token = await currentToken();
  if (token && (await sessionSummary(appPool(), token))) redirect("/");
  return (
    <main className="narrow card">
      <h1>Create a restaurant group</h1>
      <p className="muted">You become its owner. Add locations and people next, then invite your managers and staff.</p>
      <SignupForm />
    </main>
  );
}
