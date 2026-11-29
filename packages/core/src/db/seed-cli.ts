import { closeDb } from "./client";
import { seedAll } from "./seed";

await seedAll();
console.log("Seeded presets, credit packs and admin roles.");
await closeDb();
