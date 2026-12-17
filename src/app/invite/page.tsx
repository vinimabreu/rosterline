import { InviteAccept } from "../_ui/auth-forms.tsx";
import { Mark } from "../_ui/icons.tsx";

export const dynamic = "force-dynamic";

export default function InvitePage() {
  return (
    <main className="auth-single">
      <a className="brand" href="/">
        <Mark size={30} />
        Rosterline
      </a>
      <h1>Join your team</h1>
      <p className="lede">You were invited to a restaurant group on Rosterline. Choose how you sign in.</p>
      <div className="card">
        <InviteAccept />
      </div>
    </main>
  );
}
