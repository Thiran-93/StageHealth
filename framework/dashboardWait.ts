// ============================================================
// dashboardWait.ts
// ============================================================

import { Page } from "@playwright/test";

const SPINNER_TIMEOUT_MS = 15_000;  // Reduced from 120s — DPM page spinner clears within 10s
const MIN_WAIT_MS        = 1_500;  // Reduced: fast dashboards ready in <1s
const SPINNER_WAIT_MS    = 2_000;  // Reduced: second-check for spinner
const SPINNER_SETTLE_MS  = 800;   // Reduced: brief settle
const POLL_MS            = 250;

// Content-ready guard: at least ONE of these must appear before we
// consider the page truly loaded (prevents blank-page early exit).
// NOTE: div.cell.enabled is intentionally excluded — on DPM/DEM it
// appears empty while data is still loading, causing false early exits,
// AND disappears briefly during brand filter reloads causing hangs.
// DPM/DEM readiness is handled exclusively by waitForHeatmapLoad.
const CONTENT_READY_SEL = [
  "mat-card",
  "mat-card-title",
  ".card-title",
  "span.nameOfThePageIN",
  "span.nameOfThePage",
  ".du-header-font-size",
  "div.ag-cell-value",
  "g.rangeArrow",
  ".kpi_1_value",
  ".mat-tab-label",
  "button:has-text('Live')",
  "button:has-text('History')",
  "button:has-text('View')",
].join(", ");

async function isSpinnerVisible(page: Page): Promise<boolean> {
  try {
    return await page.evaluate(() => {
      const pause  = document.querySelector("div#pause")  as HTMLElement | null;
      const loader = document.querySelector("div.loader") as HTMLElement | null;
      if (!pause && !loader) return false;
      if (pause) {
        const ps = window.getComputedStyle(pause);
        if (ps.display !== "none" && ps.visibility !== "hidden"
            && ps.opacity !== "0" && pause.offsetHeight > 0) return true;
      }
      if (loader) {
        const ls = window.getComputedStyle(loader);
        if (ls.display !== "none" && ls.opacity !== "0"
            && loader.offsetHeight > 0) return true;
      }
      return false;
    });
  } catch { return false; }
}

async function waitForSpinnerGone(page: Page, label = ""): Promise<void> {
  const tag = label ? `[${label}] ` : "";
  try {
    await page.waitForFunction(
      () => {
        const pause  = document.querySelector("div#pause")  as HTMLElement | null;
        const loader = document.querySelector("div.loader") as HTMLElement | null;
        if (!pause && !loader) return true;
        if (!pause) return true;
        const ps = window.getComputedStyle(pause);
        if (ps.display === "none")     return true;
        if (ps.visibility === "hidden") return true;
        if (ps.opacity === "0")        return true;
        if (pause.offsetHeight === 0)  return true;
        if (loader) {
          const ls = window.getComputedStyle(loader);
          if (ls.display === "none")    return true;
          if (ls.opacity === "0")       return true;
          if (loader.offsetHeight === 0) return true;
        }
        return false;
      },
      { timeout: SPINNER_TIMEOUT_MS, polling: POLL_MS }
    );
    console.log(`  ✅ ${tag}Spinner gone`);
  } catch {
    console.warn(`  ⚠ ${tag}Spinner timeout — continuing`);
  }
}

export async function waitForDashboardLoad(
  page: Page,
  label = ""
): Promise<void> {
  const tag = label ? `[${label}] ` : "";

  await page.waitForTimeout(MIN_WAIT_MS);

  let spinnerNow = await isSpinnerVisible(page);
  if (!spinnerNow) {
    await page.waitForTimeout(SPINNER_WAIT_MS);
    spinnerNow = await isSpinnerVisible(page);
  }

  if (spinnerNow) {
    console.log(`  ⏳ ${tag}Spinner visible — waiting...`);
    await waitForSpinnerGone(page, label);
  } else {
    console.log(`  ✅ ${tag}No spinner detected`);
  }

  await page.waitForTimeout(800);
  const secondSpinner = await isSpinnerVisible(page);
  if (secondSpinner) {
    console.log(`  ⏳ ${tag}Second spinner — waiting...`);
    await waitForSpinnerGone(page, `${label}:2`);
  }

  try {
    await page.waitForSelector(CONTENT_READY_SEL, { timeout: 25_000 });
    console.log(`  ✅ ${tag}Content visible`);
  } catch {
    console.warn(`  ⚠ ${tag}Content not detected within 25s — continuing`);
  }

  await page.waitForTimeout(SPINNER_SETTLE_MS);
  console.log(`  ✅ ${tag}Load complete`);
}

export async function waitForWidgetData(
  page: Page,
  label = ""
): Promise<void> {
  await waitForSpinnerGone(page, label);
  try {
    await page.waitForFunction(
      () => {
        const pause = document.querySelector("div#pause") as HTMLElement | null;
        if (pause) {
          const ps = window.getComputedStyle(pause);
          if (ps.display !== "none" && ps.opacity !== "0"
              && pause.offsetHeight > 0) return false;
        }
        const cells = document.querySelectorAll("div.ag-cell-value");
        for (const c of Array.from(cells)) {
          const t = (c.textContent || "").trim();
          if (t && t !== "" && t !== "-") return true;
        }
        return false;
      },
      { timeout: 20_000, polling: 400 }
    );
    console.log(`  ✅ [${label}] Widget data ready`);
  } catch {
    console.warn(`  ⚠ [${label}] Widget data timeout — proceeding anyway`);
  }
  await page.waitForTimeout(500);
}

export async function waitForAgGridRows(
  page: Page,
  label = ""
): Promise<void> {
  await waitForSpinnerGone(page, label);
  try {
    await page.waitForSelector(
      ".ag-row, .ag-cell-value",
      { timeout: 10_000 }
    );
    console.log(`  ✅ [${label}] ag-grid rows loaded`);
  } catch {
    console.warn(`  ⚠ [${label}] ag-grid rows timeout — continuing`);
  }
  await page.waitForTimeout(600);
}

/**
 * waitForHeatmapLoad — ONLY for DPM Live, DPM iCare, DEM Internal Only.
 *
 * Does NOT call waitForDashboardLoad — that function's CONTENT_READY_SEL
 * and 25s content timeout cause hangs on DPM/DEM because:
 *   - div.cell.enabled is temporarily absent during brand filter reloads
 *   - other CONTENT_READY_SEL elements may not be present on DPM/DEM pages
 *
 * Instead: quick global spinner check → poll directly for cells with data.
 * The cell-content poll (120s) IS the definitive readiness signal for DPM/DEM.
 */
export async function waitForHeatmapLoad(
  page: Page,
  label = ""
): Promise<void> {
  const tag = label ? `[${label}] ` : "";

  // Step 1: wait for the global div#pause spinner to clear (fast — usually already gone)
  // Uses a SHORT timeout since DPM brand filter doesn't show a global spinner.
  try {
    await page.waitForFunction(
      () => {
        const pause = document.querySelector("div#pause") as HTMLElement | null;
        if (!pause) return true;
        const ps = window.getComputedStyle(pause);
        return ps.display === "none" || ps.visibility === "hidden" ||
               ps.opacity === "0" || pause.offsetHeight === 0;
      },
      { timeout: 30_000, polling: 250 }
    );
  } catch {
    // No spinner or already gone — fine to proceed
  }

  // Step 2: wait for heatmap cells to be visible.
  //
  // We wait for div.cell.enabled to exist with visible bounding boxes.
  // These appear in the COLLAPSED state as soon as API data arrives — they
  // do NOT require the expand icon to be clicked first.
  //
  // cursor:pointer cells (the inner interactive div) only exist AFTER expand,
  // so we cannot use them as a pre-expand readiness signal (deadlock).
  console.log(`  ⏳ ${tag}Waiting for heatmap cells...`);
  try {
    await page.waitForFunction(
      () => {
        const cells = Array.from(document.querySelectorAll<HTMLElement>('div.cell.enabled'));
        const visible = cells.filter(el => {
          const b = el.getBoundingClientRect();
          return b.width > 0 && b.height > 0;
        });
        return visible.length >= 5;
      },
      { timeout: 60_000, polling: 500 }
    );
    console.log(`  ✅ ${tag}Heatmap cells populated`);
  } catch {
    console.warn(`  ⚠ ${tag}Heatmap cells timeout — continuing anyway`);
  }

  // Glaukos DPM: cells render before APIs finish — wait after spinner is gone
  await page.waitForTimeout(5_000);
}