import "server-only";
import { touchActivity, type User, getUser, onboardingStep } from "@app/core/users";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { auth } from "./auth";

/** The signed-in user's domain row (status, role, credits), or null. Cached per request. */
export const currentUser = cache(async (): Promise<User | null> => {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) return null;
  try {
    const user = await getUser(session.user.id);
    void touchActivity(user.id);
    return user;
  } catch {
    return null;
  }
});

/** For pages: signed in and fully onboarded, or redirect to the right step. */
export async function requireActiveUser(): Promise<User> {
  const user = await currentUser();
  if (!user) redirect("/sign-in");
  if (user.status === "deleting") redirect("/sign-in?deleted=1");
  if (user.status === "suspended" || user.status === "banned") redirect("/suspended");
  const step = await onboardingStep(user);
  if (step !== "done" || user.status !== "active") redirect(`/onboarding/${step === "done" ? "verify" : step}`);
  return user;
}

export async function requireSignedIn(): Promise<User> {
  const user = await currentUser();
  if (!user) redirect("/sign-in");
  return user;
}

export async function requireAdminPage(): Promise<User> {
  const user = await currentUser();
  if (!user) redirect("/sign-in");
  if (user.role !== "admin") redirect("/");
  return user;
}
