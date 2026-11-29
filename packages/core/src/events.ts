import { type DbOrTx, getDb } from "./db/client";
import { auditLog, events } from "./db/schema";

/** Product events behind the gate metrics (downloads, refinements, purchases, feedback). */
export async function recordEvent(
  userId: string | null,
  name: string,
  props?: Record<string, unknown>,
  db: DbOrTx = getDb(),
): Promise<void> {
  try {
    await db.insert(events).values({ userId, name, props });
  } catch (err) {
    console.error("[events] failed", name, err);
  }
}

/** Every staff view of a user image and every staff action (spec: audit_log). */
export async function audit(
  actor: string,
  action: string,
  object: { type: string; id: string } | null,
  meta?: Record<string, unknown>,
  ip?: string | null,
  db: DbOrTx = getDb(),
): Promise<void> {
  await db.insert(auditLog).values({ actor, action, objectType: object?.type, objectId: object?.id, meta, ip: ip ?? null });
}
