import { InviteAccept } from "../_ui/auth-forms.tsx";

export const dynamic = "force-dynamic";

export default function InvitePage() {
  return (
    <main className="narrow card">
      <h1>Join your team on Rosterline</h1>
      <InviteAccept />
    </main>
  );
}
