import type { Database } from "@accadio/database";
import type { AssetStore } from "./asset-store.js";
import { pruneUnusedProofs } from "./proofs.js";

export async function maintenance(db: Database, assets?: AssetStore) {
  await db.query(
    "DELETE FROM rider_positions WHERE received_at<now()-interval '7 days'",
  );
  await db.query(
    "DELETE FROM local_sms_inbox WHERE code_id IN(SELECT id FROM delivery_codes WHERE expires_at<=now() OR invalidated_at IS NOT NULL OR consumed_at IS NOT NULL)",
  );
  let storageFailed = false;
  if (assets)
    await pruneUnusedProofs(db, assets, () => {
      storageFailed = true;
    });
  if (storageFailed) throw new Error("Private asset retention failed.");
}
