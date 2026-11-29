import { closeDb } from "./client";
import { runMigrations } from "./migrate";

await runMigrations();
console.log("Migrations applied.");
await closeDb();
