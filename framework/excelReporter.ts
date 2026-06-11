// ============================================================
// excelReporter.ts — Excel health report
//
// Sheets:
//   SUMMARY       — pass/fail/nodata counts per module
//   PASSED_APIS   — green APIs: Module, Dashboard, Tab, ApiKey, Count
//   FAILED_APIS   — HTTP errors + ORA- body errors
//   NO_DATA_APIS  — APIs returning 0 results / empty
//   ERROR_DETAIL  — full error preview for every failure
//
// After writing the report, the dashboard HTML (scraii_dashboard.html)
// is opened in Google Chrome automatically. Set OPEN_DASHBOARD=false
// to skip this (useful for CI environments).
// ============================================================

import XLSX from "xlsx";
import path from "path";
import fs from "fs";
import { exec } from "child_process";
import { ApiResult } from "./types";

const CELL_LIMIT = 32_000;

function safe(v: unknown): string | number {
  if (v === null || v === undefined) return "";
  if (typeof v === "number") return v;
  let s = String(v).replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, "");
  if (s.length > CELL_LIMIT) s = s.substring(0, CELL_LIMIT) + "…";
  return s;
}

function safeRow(obj: Record<string, unknown>): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  for (const k of Object.keys(obj)) out[k] = safe(obj[k]);
  return out;
}

/** Write screenshot base64 to companion JS — avoids Excel 32k cell truncation. */
function writeScreenshotCompanion(results: ApiResult[]): void {
  const shots: Record<string, string> = {};
  for (const r of results) {
    if (!r.screenshotPath || !fs.existsSync(r.screenshotPath)) continue;
    const id = r.screenshotId ?? path.basename(r.screenshotPath, path.extname(r.screenshotPath));
    r.screenshotId = id;
    try {
      shots[id] = fs.readFileSync(r.screenshotPath).toString("base64");
    } catch { /* skip unreadable */ }
  }
  const companionPath = path.join(process.cwd(), "scraii_screenshots.js");
  fs.writeFileSync(companionPath, `window.SCRAII_SCREENSHOTS = ${JSON.stringify(shots)};\n`, "utf8");
  const count = Object.keys(shots).length;
  if (count > 0) {
    const dir = path.join(process.cwd(), "reports", "screenshots");
    console.log(`   📷 ${count} PNG screenshot(s) → ${dir}`);
    console.log(`   📷 Dashboard companion → scraii_screenshots.js`);
  }
}

function addSheet(
  wb: XLSX.WorkBook,
  name: string,
  rows: Record<string, unknown>[]
): void {
  const data = rows.length > 0 ? rows.map(safeRow) : [{ Info: "No data" }];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(data), name);
}

export function generateExcel(results: ApiResult[]): void {
  const outputDir = path.join(process.cwd(), "reports");
  if (!fs.existsSync(outputDir)) fs.mkdirSync(outputDir, { recursive: true });

  const passed  = results.filter(r => r.category === "PASSED");
  const failed  = results.filter(r => r.category === "FAILED");
  const noData  = results.filter(r => r.category === "NO_DATA");

  // ── SUMMARY per module ────────────────────────────────────
  const moduleNames = [...new Set(results.map(r => r.module))];
  const summaryRows = moduleNames.map(mod => {
    const mr = results.filter(r => r.module === mod);
    return {
      Module:   mod,
      Total:    mr.length,
      Passed:   mr.filter(r => r.category === "PASSED").length,
      Failed:   mr.filter(r => r.category === "FAILED").length,
      No_Data:  mr.filter(r => r.category === "NO_DATA").length,
    };
  });
  summaryRows.push({
    Module: "TOTAL",
    Total:   results.length,
    Passed:  passed.length,
    Failed:  failed.length,
    No_Data: noData.length,
  });

  // ── PASSED ────────────────────────────────────────────────
  const passedRows = passed.map(r => ({
    Module:    r.module,
    Dashboard: r.dashboard,
    Tab:       r.tab,
    Endpoint:  r.endpoint,
    Method:    r.method,
    Status:    r.status,
    ApiKey:    r.apiKey ?? "",
    Count:     r.count ?? "",
  }));

  // ── FAILED ────────────────────────────────────────────────
  const failedRows = failed.map(r => ({
    Module:          r.module,
    Dashboard:       r.dashboard,
    Tab:             r.tab,
    Location:        r.navigationPath ?? "",
    Endpoint:        r.endpoint,
    Method:          r.method,
    Status:          r.status,
    ApiKey:          r.apiKey ?? "",
    FailureType:     r.failureType ?? "",
    FailureReason:   r.failureReason ?? "",
    ErrorDetail:     r.errorMessage ?? "",
    RequestBody:     r.requestBody ?? "",
    ReproSteps:      r.reproSteps ?? "",
    ScreenshotId:    r.screenshotId ?? "",
    Preview:         r.preview ?? "",
  }));

  // ── NO DATA ───────────────────────────────────────────────
  const noDataRows = noData.map(r => ({
    Module:    r.module,
    Dashboard: r.dashboard,
    Tab:       r.tab,
    Endpoint:  r.endpoint,
    Method:    r.method,
    Status:    r.status,
    ApiKey:    r.apiKey ?? "",
    Preview:   (r.preview ?? "").substring(0, 500),
  }));

  // ── ERROR DETAIL (full preview) ───────────────────────────
  const errorRows = failed.map(r => ({
    Module:        r.module,
    Dashboard:     r.dashboard,
    Tab:           r.tab,
    Location:      r.navigationPath ?? "N/A",
    Endpoint:      r.endpoint,
    Status:        r.status,
    ApiKey:        r.apiKey ?? "",
    FailureType:   r.failureType ?? "",
    FailureReason: r.failureReason ?? "N/A",
    ErrorDetail:   r.errorMessage ?? "N/A",
    RequestBody:   r.requestBody ?? "",
    ReproSteps:    r.reproSteps ?? "N/A",
    ScreenshotId:  r.screenshotId ?? "",
    FullPreview:   r.preview ?? "",
  }));

  // ── Write workbook ────────────────────────────────────────
  const wb = XLSX.utils.book_new();
  addSheet(wb, "SUMMARY",      summaryRows);
  addSheet(wb, "PASSED_APIS",  passedRows);
  addSheet(wb, "FAILED_APIS",  failedRows);
  addSheet(wb, "NO_DATA_APIS", noDataRows);
  addSheet(wb, "ERROR_DETAIL", errorRows);

  const fileName = path.join(outputDir, `SCRAII_Stage_Health_${Date.now()}.xlsx`);
  XLSX.writeFile(wb, fileName);
  writeScreenshotCompanion(results);

  console.log("\n📊 Excel report written:", fileName);
  console.log(`   ✅ Passed  : ${passed.length}`);
  console.log(`   ❌ Failed  : ${failed.length}`);
  console.log(`   ⚠  No data : ${noData.length}`);
  console.log(`   📦 Total   : ${results.length}`);

  // ── Auto-open dashboard in Chrome ─────────────────────────
  // Skip if OPEN_DASHBOARD=false (useful for CI / headless runs).
  if (process.env.OPEN_DASHBOARD !== "false") {
    openDashboardInChrome(fileName);
  }
}

/**
 * Open scraii_dashboard.html in Google Chrome with the report pre-loaded.
 *
 * HOW IT WORKS (no folder-linking, no command-line length issues):
 *   1. Read the just-written .xlsx as base64
 *   2. Write it into scraii_latest.js in the project root:
 *        window.SCRAII_AUTOLOAD = "<base64>";
 *   3. The dashboard's <script src="scraii_latest.js"> loads this on startup
 *      and auto-parses the report — zero clicks needed, works on file:// every time.
 *
 * Why NOT pass base64 in the URL/hash:
 *   Windows exec() has an 8191-char command-line limit. A 46KB xlsx becomes
 *   ~62KB of base64 — way over the limit → ENAMETOOLONG crash.
 *   Writing a companion JS file sidesteps this entirely.
 */
function openDashboardInChrome(xlsxFilePath: string): void {
  const dashboardPath = path.join(process.cwd(), "scraii_dashboard.html");
  if (!fs.existsSync(dashboardPath)) {
    console.log(`   ℹ Dashboard not found at ${dashboardPath} — skipping auto-open`);
    console.log(`     (place scraii_dashboard.html in the project root to enable)`);
    return;
  }

  // Step 1: Write companion JS file with ALL reports as base64 array.
  // Includes the just-written file + all existing SCRAII_Stage_Health_*.xlsx in
  // the reports/ folder. The dashboard loads all of them, enabling the
  // historical dropdown and trend chart without any folder-linking.
  const companionPath = path.join(process.cwd(), "scraii_latest.js");
  try {
    const reportsDir = path.join(process.cwd(), "reports");
    const allReports: Array<{ name: string; data: string }> = [];

    // Collect all existing report files from the reports/ folder
    if (fs.existsSync(reportsDir)) {
      const files = fs.readdirSync(reportsDir)
        .filter(f => /^SCRAII_Stage_Health_.*\.xlsx$/i.test(f))
        .sort()  // oldest first — dashboard will sort by timestamp from filename
        .reverse(); // newest first so index 0 = latest

      for (const file of files) {
        try {
          const filePath = path.join(reportsDir, file);
          const base64 = fs.readFileSync(filePath).toString("base64");
          allReports.push({ name: file, data: base64 });
        } catch {
          // Skip unreadable files silently
        }
      }
    }

    // Fallback: if the reports dir scan somehow missed the current file, add it
    if (!allReports.some(r => r.name === path.basename(xlsxFilePath))) {
      try {
        const base64 = fs.readFileSync(xlsxFilePath).toString("base64");
        allReports.unshift({ name: path.basename(xlsxFilePath), data: base64 });
      } catch { /* ignore */ }
    }

    const jsContent = `window.SCRAII_ALL_REPORTS = ${JSON.stringify(allReports)};\n`;
    fs.writeFileSync(companionPath, jsContent, "utf8");
    console.log(`   📄 ${allReports.length} report(s) written to scraii_latest.js`);
  } catch (writeErr) {
    console.warn(`   ⚠ Could not write scraii_latest.js: ${(writeErr as Error).message}`);
    // Continue — Chrome will open the dashboard without auto-load
  }

  // Step 2: Open Chrome with a plain file:// URL (no base64 in command line).
  const fileUrl = `file:///${dashboardPath.replace(/\\/g, "/")}`;
  const platform = process.platform;
  let cmd: string;

  if (platform === "win32") {
    const chromeCandidates = [
      `${process.env["ProgramFiles"]      || "C:\\Program Files"}\\Google\\Chrome\\Application\\chrome.exe`,
      `${process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)"}\\Google\\Chrome\\Application\\chrome.exe`,
      `${process.env["LocalAppData"]      || ""}\\Google\\Chrome\\Application\\chrome.exe`,
    ].filter(Boolean);
    const foundChrome = chromeCandidates.find(p => fs.existsSync(p));
    cmd = foundChrome
      ? `"${foundChrome}" "${fileUrl}"`
      : `start "" chrome "${fileUrl}"`;
  } else if (platform === "darwin") {
    cmd = `open -a "Google Chrome" "${fileUrl}" || open "${fileUrl}"`;
  } else {
    cmd = `google-chrome "${fileUrl}" || google-chrome-stable "${fileUrl}" || chromium "${fileUrl}" || xdg-open "${fileUrl}"`;
  }

  // Step 3: Launch Chrome — wrapped so it NEVER throws into the test.
  try {
    exec(cmd, (err) => {
      if (err) {
        console.warn(`   ⚠ Could not auto-open dashboard: ${err.message}`);
        console.warn(`     Open manually: ${dashboardPath}`);
      } else {
        console.log(`   🌐 Dashboard opened in Chrome`);
      }
    });
  } catch (execErr) {
    // exec() itself threw synchronously (shouldn't happen, but guard anyway)
    console.warn(`   ⚠ Dashboard launch skipped: ${(execErr as Error).message}`);
    console.warn(`     Open manually: ${dashboardPath}`);
  }
}