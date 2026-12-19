import {getMigrations} from "better-auth/db/migration";
import {migrateAccountDeletion} from "./account-deletion.mjs";
import {migrateSandboxCredits} from "./sandbox-credit-ledger.mjs";
import {migratePurchases} from "./purchase-schema.mjs";
import {migrateWaitlist} from "./waitlist.mjs";
import {migrateEmailSuppressions} from "./email-suppression.mjs";
import {auth,pool,migrateIdentitySubjects} from "./auth.mjs";
try {
  const {runMigrations} = await getMigrations(auth.options);
  await runMigrations();
  await migratePurchases(pool);
  await migrateSandboxCredits(pool);
  await migrateAccountDeletion(pool);
  await migrateWaitlist(pool);
  await migrateEmailSuppressions(pool);
  await migrateIdentitySubjects(pool);
  console.log("Better Auth migrations complete");
} catch {
  console.error("Better Auth migration failed");
  process.exitCode = 1;
} finally { await pool.end(); }
