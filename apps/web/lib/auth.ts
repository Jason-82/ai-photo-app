import "server-only";
import { getDb } from "@app/core/db/client";
import { authAccounts, authSessions, authVerifications, users } from "@app/core/db/schema";
import { getEmail, templates } from "@app/core/email";
import { env } from "@app/core/env";
import { rateLimit } from "@app/core/rate-limit";
import { isAdminEmail, mayUseApp, PRIVATE_TEST_MESSAGE } from "@app/core/users";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError } from "better-auth/api";
import { nextCookies } from "better-auth/next-js";
import { magicLink } from "better-auth/plugins";
import { eq } from "drizzle-orm";

const e = env();

const socialProviders: Record<string, unknown> = {};
if (e.GOOGLE_CLIENT_ID && e.GOOGLE_CLIENT_SECRET) {
  socialProviders.google = { clientId: e.GOOGLE_CLIENT_ID, clientSecret: e.GOOGLE_CLIENT_SECRET };
}
if (e.APPLE_CLIENT_ID && e.APPLE_CLIENT_SECRET) {
  socialProviders.apple = {
    clientId: e.APPLE_CLIENT_ID,
    clientSecret: e.APPLE_CLIENT_SECRET,
    appBundleIdentifier: e.APPLE_APP_BUNDLE_IDENTIFIER,
  };
}

export const enabledProviders = { google: Boolean(socialProviders.google), apple: Boolean(socialProviders.apple) };

// On Vercel the same deployment answers on several hosts (its own URL, the
// branch URL, the production domain); accept sign-in requests from each.
const vercelOrigins = [process.env.VERCEL_URL, process.env.VERCEL_BRANCH_URL, process.env.VERCEL_PROJECT_PRODUCTION_URL]
  .filter((h): h is string => Boolean(h))
  .map((h) => `https://${h}`);

/** example.com and www.example.com, whichever one APP_URL names (custom domains often redirect one to the other). */
function wwwSibling(appUrl: string): string[] {
  const u = new URL(appUrl);
  if (u.hostname === "localhost" || /^[\d.]+$/.test(u.hostname) || u.hostname.endsWith(".vercel.app") || !u.hostname.includes("."))
    return [];
  const host = u.hostname.startsWith("www.") ? u.hostname.slice(4) : `www.${u.hostname}`;
  return [`${u.protocol}//${host}${u.port ? `:${u.port}` : ""}`];
}

/**
 * Sign-in: email magic link, Google and Apple (spec: Signup step 1). Age,
 * consent and the selfie check follow in /onboarding before the account is
 * active.
 */
export const auth = betterAuth({
  appName: e.APP_NAME,
  baseURL: e.APP_URL,
  secret: e.BETTER_AUTH_SECRET,
  database: drizzleAdapter(getDb(), {
    provider: "pg",
    schema: { user: users, session: authSessions, account: authAccounts, verification: authVerifications },
  }),
  advanced: { database: { generateId: "uuid" }, useSecureCookies: e.APP_URL.startsWith("https://") },
  emailAndPassword: { enabled: false },
  socialProviders,
  trustedOrigins: [e.APP_URL, ...wwwSibling(e.APP_URL), ...vercelOrigins, ...(socialProviders.apple ? ["https://appleid.apple.com"] : [])],
  session: { expiresIn: 60 * 60 * 24 * 30, updateAge: 60 * 60 * 24 },
  plugins: [
    magicLink({
      expiresIn: 15 * 60,
      sendMagicLink: async ({ email, url }) => {
        if (!mayUseApp(email)) throw new APIError("FORBIDDEN", { message: PRIVATE_TEST_MESSAGE });
        if (!(await rateLimit(`magic:${email.toLowerCase()}`, 5, 3600)))
          throw new APIError("TOO_MANY_REQUESTS", { message: "Too many sign-in emails. Try again later." });
        await getEmail().send({ to: email, ...templates.magicLink(url) });
      },
    }),
    nextCookies(),
  ],
  databaseHooks: {
    user: {
      create: {
        // Private test mode: nobody outside ADMIN_EMAILS gets an account, whichever way they sign in.
        before: async (user) => (mayUseApp(user.email) ? undefined : false),
        after: async (user) => {
          if (isAdminEmail(user.email)) await getDb().update(users).set({ role: "admin" }).where(eq(users.id, user.id));
        },
      },
    },
    account: {
      create: {
        after: async (account) => {
          await getDb().update(users).set({ authProvider: account.providerId }).where(eq(users.id, account.userId));
        },
      },
    },
  },
});
