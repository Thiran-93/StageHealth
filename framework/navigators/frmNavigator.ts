// navigators/frmNavigator.ts — Glaukos FRM module
//
// Dashboards (View buttons):
//   1. Patient Awaiting Therapy
//   2. Patient List
//   3. SOC List
//   4. Prescriber List
//   5. SOC Patient List
//
// Shared navigation logic lives in frmSalesNavigator.ts
import { Page } from "@playwright/test";
import { exploreFRMSales } from "./frmSalesNavigator";

const FRM_MOD = { name: "FRM", menuSelector: '[id="100110"]' };

export async function exploreFRM(page: Page): Promise<void> {
  await exploreFRMSales(page, FRM_MOD);
}
