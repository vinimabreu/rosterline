import { redirect } from "next/navigation.js";
import { sessionSummary } from "../../server/app/pages.ts";
import { appPool } from "../../server/app/runtime.ts";
import { LoginForm } from "../_ui/auth-forms.tsx";
import { currentToken } from "../_server/session.ts";

export const dynamic = "force-dynamic";

export default async function LoginPage() {
  const token = await currentToken();
  if (token && (await sessionSummary(appPool(), token))) redirect("/");
  return (
    <main className="narrow card">
      <h1>Sign in</h1>
      <LoginForm />
      <p className="muted">
        New restaurant group? <a href="/signup">Create one</a>.
      </p>
    </main>
  );
}
