// ============================================================
// framework/index.ts — Glaukos Stage module orchestrator
// ============================================================

import { Page } from "@playwright/test";
import { exploreOperations }  from "./modules/operations";
import { exploreInventory }   from "./modules/inventory";
import { exploreDataQuality } from "./modules/dataQuality";
import { exploreFRM }         from "./modules/frm";

export async function exploreAllModules(page: Page): Promise<void> {
  await exploreOperations(page);
  await exploreInventory(page);
  await exploreDataQuality(page);
  await exploreFRM(page);
  console.log("\n🎉 All Glaukos Stage modules explored!");
}
