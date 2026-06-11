import { test } from "@playwright/test";
import { loginWithMFA }       from "../framework/auth";
import { attachApiListener }  from "../framework/apiListener";
import { generateExcel }      from "../framework/excelReporter";
import { ApiResult }          from "../framework/types";
import { exploreFRM }         from "../framework/modules/frm";

test("Glaukos Stage — FRM API Health Scan", async ({ page }) => {
  const results: ApiResult[] = [];

  attachApiListener(page, results);

  await loginWithMFA(page);

  await exploreFRM(page);

  const passed  = results.filter(r => r.category === "PASSED").length;
  const failed  = results.filter(r => r.category === "FAILED").length;
  const noData  = results.filter(r => r.category === "NO_DATA").length;
  console.log(`\n${"=".repeat(60)}`);
  console.log(`📦 Total: ${results.length}  ✅ ${passed}  ❌ ${failed}  ⚠  ${noData}`);
  console.log(`${"=".repeat(60)}\n`);

  generateExcel(results);
  console.log("✅ Done. Check /reports for the Excel file.");
});
