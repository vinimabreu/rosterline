// Stylesheets are imported only for their side effect; Next.js bundles them. next build
// writes next-env.d.ts with the same declaration, but that file is not committed, so a
// fresh checkout needs this one to typecheck before its first build.
declare module "*.css";
