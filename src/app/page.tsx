import { redirect } from "next/navigation.js";
import { homeTarget } from "../server/app/pages.ts";
import { appPool } from "../server/app/runtime.ts";
import { currentToken } from "./_server/session.ts";

export const dynamic = "force-dynamic";

export default async function Home() {
  const token = await currentToken();
  redirect(token ? await homeTarget(appPool(), token) : "/login");
}
