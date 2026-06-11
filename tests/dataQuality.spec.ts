import { test } from "@playwright/test";
import { loginWithMFA }       from "../framework/auth";
import { attachApiListener }  from "../framework/apiListener";
import { generateExcel }      from "../framework/excelReporter";
import { generateDashboardScenarios } from "../framework/aiEngine";
import { ApiResult }          from "../framework/types";
import { exploreDataQuality }              from "../framework/modules/dataQuality";

test("Glaukos Stage — Data Quality API Health Scan", async ({ page }) => {
  const results: ApiResult[] = [];

  // Attach the listener BEFORE any navigation so no response is missed.
  attachApiListener(page, results);

  await loginWithMFA(page);

  await exploreDataQuality(page);

  // ── Summary ──────────────────────────────────────────────
  const passed  = results.filter(r => r.category === "PASSED").length;
  const failed  = results.filter(r => r.category === "FAILED").length;
  const noData  = results.filter(r => r.category === "NO_DATA").length;
  console.log(`\n${"=".repeat(60)}`);
  console.log(`📦 Total: ${results.length}  ✅ ${passed}  ❌ ${failed}  ⚠  ${noData}`);
  console.log(`${"=".repeat(60)}\n`);

  // ── Optional AI scenarios ─────────────────────────────────
  const dashboards = [...new Set(results.map(r => r.dashboard))].filter(
    d => d !== "—" && d !== "UNKNOWN"
  );
  const scenarios = await generateDashboardScenarios(dashboards);
  if (scenarios.length > 0) {
    console.log("🤖 AI suggested scenarios:");
    scenarios.forEach(s => console.log("   ", s));
  }

  // ── Excel report ─────────────────────────────────────────
  generateExcel(results);
  console.log("✅ Done. Check /reports for the Excel file.");
});
