import { test } from "@playwright/test";
import { loginWithMFA }       from "../framework/auth";
import { attachApiListener }  from "../framework/apiListener";
import { generateExcel }      from "../framework/excelReporter";
import { generateDashboardScenarios } from "../framework/aiEngine";
import { ApiResult }          from "../framework/types";
import { exploreOperations }  from "../framework/modules/operations";
import { exploreInventory }   from "../framework/modules/inventory";
import { exploreDataQuality } from "../framework/modules/dataQuality";
import { exploreFRM }         from "../framework/modules/frm";

test("Glaukos Stage — All Modules API Health Scan", async ({ page }) => {
  const results: ApiResult[] = [];

  attachApiListener(page, results);

  await loginWithMFA(page);

  await exploreOperations(page);
  await exploreInventory(page);
  await exploreDataQuality(page);
  await exploreFRM(page);

  const passed  = results.filter(r => r.category === "PASSED").length;
  const failed  = results.filter(r => r.category === "FAILED").length;
  const noData  = results.filter(r => r.category === "NO_DATA").length;
  console.log(`\n${"=".repeat(60)}`);
  console.log(`📦 Total: ${results.length}  ✅ ${passed}  ❌ ${failed}  ⚠  ${noData}`);
  console.log(`${"=".repeat(60)}\n`);

  const modules = [...new Set(results.map(r => r.module))];
  for (const mod of modules) {
    const modResults = results.filter(r => r.module === mod);
    const p = modResults.filter(r => r.category === "PASSED").length;
    const f = modResults.filter(r => r.category === "FAILED").length;
    const n = modResults.filter(r => r.category === "NO_DATA").length;
    console.log(`  📂 ${mod}: ${modResults.length} APIs  ✅ ${p}  ❌ ${f}  ⚠ ${n}`);
  }
  console.log("");

  const dashboards = [...new Set(results.map(r => r.dashboard))].filter(
    d => d !== "—" && d !== "UNKNOWN"
  );
  const scenarios = await generateDashboardScenarios(dashboards);
  if (scenarios.length > 0) {
    console.log("🤖 AI suggested scenarios:");
    scenarios.forEach(s => console.log("   ", s));
  }

  generateExcel(results);
  console.log("✅ Done. Check /reports for the Excel file.");
});
