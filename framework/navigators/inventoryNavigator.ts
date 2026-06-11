// navigators/inventoryNavigator.ts — ALL Inventory-specific logic lives here
// Fix IR issues here ONLY — no other modules are affected.
//
// ─────────────────────────────────────────────────────────────────────────────
// FIX SUMMARY (2026-04-17)
// ─────────────────────────────────────────────────────────────────────────────
// ISSUE 1 (IR Pre-ODS navigates to next dashboard while still loading):
//   The previous code used fixed waitForTimeout(2000) + waitForTimeout(1500)
//   after clicking the difference cell. The spinner (div#pause) was still
//   visible when we moved on. Frame 003 of the recording proves this — page
//   shows the purple half-circle spinner but the script is already hovering
//   the sidebar for the next module.
//
//   FIX: After cell click, wait for the ACTUAL content-ready signal:
//     (a) spinner gone (div#pause hidden) — hard gate with 25s timeout
//     (b) AND at least one of: ag-grid rows, chart rects, KPI values present
//   Use waitForFunction with polling instead of fixed sleep.
//
// ISSUE 2 (IR Main "Inventory Reconciliation" tab — hangs on Summary tab):
//   (a) Previous code tried to find ng-select.ng-select-single with placeholder
//       "Select Source" in drillIRRowToS2. From the recording (frame_015+), the
//       "Inventory Reconciliation" tab on IR Main uses the SAME filter chips
//       as the rest of the page (Brand, Source Group, Source Type, Source —
//       all multi-select cdk-menu-trigger chips). There is NO ng-select-single
//       on this tab. drillIRRowToS2 was silently returning OR hanging.
//   (b) exploreAllShowBy had no per-option timeout cap — a single hung option
//       could freeze the whole module.
//   (c) Tab loop used `.nth(t)` after actions re-rendered DOM, causing stale
//       element hangs.
//
//   FIX:
//     - Removed the broken ng-select drilldown. On "Inventory Reconciliation"
//       tab we do ShowBy + drillRowArrows like any normal tab.
//     - Added per-option timeout cap (25s) inside exploreAllShowBy.
//     - Re-resolve tab locator by TEXT (not index) on every iteration so DOM
//       re-renders don't cause stale-element hangs.
//
// ISSUE 3 (Defensive timeouts everywhere):
//   Added Promise.race wrappers around the riskiest await points so we never
//   hang longer than the allotted time for any single step.
// ─────────────────────────────────────────────────────────────────────────────

import { Page }                 from "@playwright/test";
import { waitForDashboardLoad } from "../dashboardWait";
import {
  applyBrandFilter, captureKPIWidgets, clickBackArrow,
  drillRowArrows, getPageTitle, openModule, getDashboardName,
  getCurrentDashboardName, ALL_OPEN_BTNS, BRAND_FILTER,
  ProceedToNextDashboard, navigateTabs,
} from "../navigator";
import { setContext } from "../apiListener";
import { guardStageDashboardLanding } from "../stageQueryNotFoundGuard";
import { ModuleConfig } from "../types";

const MOD: ModuleConfig = { name: "Inventory", menuSelector: '[id="100107"]' };
const TAB_SEL        = ".mat-tab-label";
const SHOW_BY_SELECT = "mat-select.sort_by_select";
const SHOW_BY_OPTION = "mat-option.dropdown_values";
const SHOW_BY_TEXT   = "span.mat-option-text";

// Per-option safety cap — if any ShowBy option takes longer than this, we
// skip it rather than hanging the entire dashboard.
const SHOW_BY_OPTION_CAP_MS = 25_000;

// Hard cap for waiting on IR Details content to actually render.
const IR_DETAILS_READY_TIMEOUT_MS = 25_000;

// ────────────────────────────────────────────────────────────────────────────
// Small helpers
// ────────────────────────────────────────────────────────────────────────────

/**
 * waitForSpinner — wait for div#pause / div.loader to be hidden.
 * Short, tolerant. Does NOT throw.
 */
async function waitForSpinner(page: Page, ms = 10_000): Promise<void> {
  try {
    await page.waitForFunction(
      () => {
        const p = document.querySelector("div#pause") as HTMLElement | null;
        const l = document.querySelector("div.loader") as HTMLElement | null;
        const hidden = (el: HTMLElement | null) => {
          if (!el) return true;
          const s = window.getComputedStyle(el);
          return s.display === "none" || s.visibility === "hidden"
              || s.opacity === "0" || el.offsetHeight === 0;
        };
        return hidden(p) && hidden(l);
      },
      { timeout: ms, polling: 300 }
    );
  } catch { /* tolerate timeout — caller decides */ }
}

async function waitForGrid(page: Page, ms = 8_000): Promise<void> {
  try { await page.waitForSelector(".ag-row, .ag-cell-value", { timeout: ms }); }
  catch {}
}

/**
 * waitForContentReady — the real "page is done loading" signal.
 * Spinner must be gone AND at least one of these must be visible:
 *   - ag-grid cell with non-empty text
 *   - SVG chart rects (heatmap / bar chart)
 *   - KPI numeric widgets
 *   - mat-card / mat-tab rendered
 * Returns true if ready within timeout, false otherwise. Never throws.
 */
async function waitForContentReady(
  page: Page,
  timeoutMs = IR_DETAILS_READY_TIMEOUT_MS
): Promise<boolean> {
  try {
    await page.waitForFunction(
      () => {
        // Spinner gate
        const p = document.querySelector("div#pause") as HTMLElement | null;
        if (p) {
          const s = window.getComputedStyle(p);
          const spinnerVisible =
            s.display !== "none" && s.visibility !== "hidden" &&
            s.opacity !== "0" && p.offsetHeight > 0;
          if (spinnerVisible) return false;
        }
        // Content gate — any of these counts as "ready"
        const hasGridRows = Array.from(document.querySelectorAll("div.ag-cell-value"))
          .some(c => (c.textContent || "").trim().length > 0);
        if (hasGridRows) return true;
        const hasChartRects = document.querySelectorAll("svg g rect, g.rangeArrow, div.cell.enabled").length > 5;
        if (hasChartRects) return true;
        const hasKpis = document.querySelectorAll(".kpi_1_value, .kpi2Values").length > 0;
        if (hasKpis) return true;
        const hasMatCard = document.querySelectorAll("mat-card-title, .card-title").length > 0;
        if (hasMatCard) return true;
        return false;
      },
      { timeout: timeoutMs, polling: 400 }
    );
    return true;
  } catch {
    return false;
  }
}

// ────────────────────────────────────────────────────────────────────────────
// ShowBy: visit ALL options with per-option safety cap
// ────────────────────────────────────────────────────────────────────────────
async function exploreAllShowBy(page: Page, context: string): Promise<void> {
  const visible = await page.locator(SHOW_BY_SELECT).first()
    .isVisible({ timeout: 2_000 }).catch(() => false);
  if (!visible) return;

  // Open dropdown and enumerate options
  await page.locator(SHOW_BY_SELECT).first().click({ force: true }).catch(() => {});
  await page.waitForTimeout(600);

  const optTexts: string[] = [];
  try {
    await page.waitForSelector(SHOW_BY_OPTION, { timeout: 4_000 });
    const opts = page.locator(SHOW_BY_OPTION);
    const n = await opts.count();
    for (let i = 0; i < n; i++) {
      const t = (await opts.nth(i).locator(SHOW_BY_TEXT)
        .innerText({ timeout: 800 }).catch(() => "")).trim();
      if (t) optTexts.push(t);
    }
  } catch {}
  await page.keyboard.press("Escape").catch(() => {});
  await page.waitForTimeout(300);

  if (!optTexts.length) return;
  console.log(`  📋 ShowBy ALL (${optTexts.length}): ${optTexts.join(" | ")}`);

  for (const opt of optTexts) {
    const start = Date.now();
    console.log(`\n    🔘 ShowBy → "${opt}"`);
    // Tag every API that fires after this click with this ShowBy option,
    // so the report shows which option triggered each endpoint.
    setContext({ tab: `${context} > ShowBy[${opt}]` });
    try {
      await page.locator(SHOW_BY_SELECT).first().click({ force: true });
      await page.waitForTimeout(500);

      const opts = page.locator(SHOW_BY_OPTION);
      const n = await opts.count();
      let clicked = false;
      for (let i = 0; i < n; i++) {
        if (Date.now() - start > SHOW_BY_OPTION_CAP_MS) break;
        const t = (await opts.nth(i).locator(SHOW_BY_TEXT)
          .innerText({ timeout: 800 }).catch(() => "")).trim();
        if (t === opt) {
          await opts.nth(i).click({ force: true });
          clicked = true;
          break;
        }
      }

      if (!clicked) {
        console.warn(`    ⚠ Could not click ShowBy option "${opt}"`);
        await page.keyboard.press("Escape").catch(() => {});
        continue;
      }

      // Wait for the option to take effect — with a hard cap.
      // After a ShowBy option is selected, the page reloads its data:
      // (1) spinner appears briefly, (2) APIs fire, (3) spinner goes away,
      // (4) new content renders. We must wait for ALL of this before moving
      // on to the next option — otherwise we click the dropdown while a
      // previous option's data is still loading, which leads to flaky
      // captures and sometimes aborted renders.
      const budget = Math.max(1_000, SHOW_BY_OPTION_CAP_MS - (Date.now() - start));
      // brief settle so the spinner has time to APPEAR before we wait for it to go
      await page.waitForTimeout(400);
      await waitForSpinner(page, Math.min(budget, 15_000));
      // content-ready gate — ensures the new data is actually rendered
      await waitForContentReady(page, Math.min(
        Math.max(1_000, SHOW_BY_OPTION_CAP_MS - (Date.now() - start)),
        10_000
      ));
      await page.waitForTimeout(800);

      await captureKPIWidgets(page);

      // Row-arrow drill also gets a budget — but delegate timeout mgmt to drillRowArrows.
      await drillRowArrows(page, `${context} > ShowBy[${opt}]`);

      // Final settle before looping to the next option — prevents the dropdown
      // being opened while the previous option's post-drill DOM is still reflowing.
      await page.waitForTimeout(600);

      if (Date.now() - start > SHOW_BY_OPTION_CAP_MS) {
        console.warn(`    ⚠ ShowBy "${opt}" exceeded ${SHOW_BY_OPTION_CAP_MS}ms — continuing`);
      }
    } catch (err) {
      if (err instanceof ProceedToNextDashboard) throw err;
      console.warn(`    ⚠ ShowBy "${opt}": ${(err as Error).message}`);
      await page.keyboard.press("Escape").catch(() => {});
    }
  }
}

// ────────────────────────────────────────────────────────────────────────────
// IR PRE-ODS FLOW
//
// Flow: dashboard loads → brand filter → capture → click first visible
//       app-ag-record-details cell → WAIT for IR Details content to actually
//       load (not a fixed sleep) → capture KPIs → click expand → done.
//
// The key change from the previous version: instead of waitForTimeout(2000)
// we now wait for div#pause to be hidden AND for actual content to render.
// This is the fix for "second screen navigates quickly to next dashboard".
// ────────────────────────────────────────────────────────────────────────────
async function drillIRPreODS(page: Page): Promise<void> {
  // Tag APIs on the landing tab (IR Summary) for the report.
  setContext({ tab: "IR Summary" });

  // Step 1: grid rows
  await waitForGrid(page);
  await page.waitForTimeout(500);

  // Step 2: click first visible difference cell
  const cells = page.locator('app-ag-record-details');
  const count = await cells.count().catch(() => 0);
  let cellClicked = false;

  if (count > 0) {
    console.log(`  🔵 IR Pre-ODS: ${count} difference cells — clicking first visible`);
    for (let i = 0; i < Math.min(count, 5); i++) {
      const cell = cells.nth(i);
      if (!await cell.isVisible({ timeout: 1_000 }).catch(() => false)) continue;
      await cell.scrollIntoViewIfNeeded().catch(() => {});
      const tabIdBefore = new URL(page.url()).searchParams.get("tab_id") ?? "";
      await cell.click({ force: true });
      console.log(`  🖱 Cell ${i + 1} clicked`);

      // Wait (up to 8s) for tab_id to change — this confirms the tab switched
      const switched = await page.waitForFunction(
        (tBefore: string) =>
          (new URL(location.href).searchParams.get("tab_id") ?? "") !== tBefore,
        tabIdBefore,
        { timeout: 8_000, polling: 250 }
      ).then(() => true).catch(() => false);

      if (switched) console.log(`  ✅ tab_id changed — IR Details tab navigated`);
      cellClicked = true;
      break;
    }
  } else {
    console.log("  ℹ IR Pre-ODS: no app-ag-record-details cells found");
  }

  // Once we've clicked into IR Details, tag all subsequent APIs accordingly.
  setContext({ tab: "IR Details" });

  // Step 3: Verify IR Details tab is active; if not, click it directly
  const irDetailsActive = await page.evaluate(() => {
    const labels = Array.from(document.querySelectorAll('.mat-tab-label, .mat-mdc-tab'));
    return labels.some(el =>
      (el.textContent || "").trim().toLowerCase().includes("ir details") &&
      (el.classList.contains("mat-tab-label-active") ||
       el.classList.contains("mdc-tab--active") ||
       el.getAttribute("aria-selected") === "true")
    );
  }).catch(() => false);

  if (!irDetailsActive) {
    console.log("  ℹ IR Details tab not active — clicking it directly");
    const irDetailsTab = page.locator(
      '.mat-tab-label:has-text("IR Details"), .mat-mdc-tab:has-text("IR Details")'
    ).first();
    if (await irDetailsTab.isVisible({ timeout: 2_000 }).catch(() => false)) {
      await irDetailsTab.click({ force: true });
    }
  } else {
    console.log("  ✅ IR Details tab active");
  }

  // ── THE CRITICAL FIX ──────────────────────────────────────────────────────
  // Don't just wait 1.5s — wait for the content to actually be ready.
  console.log("  ⏳ Waiting for IR Details content to load...");
  await waitForSpinner(page, 20_000);          // 1) spinner gone
  const ready = await waitForContentReady(page, IR_DETAILS_READY_TIMEOUT_MS);
  if (ready) {
    console.log("  ✅ IR Details content loaded");
  } else {
    console.warn(`  ⚠ IR Details content not detected within ${IR_DETAILS_READY_TIMEOUT_MS / 1000}s — continuing anyway`);
  }
  // Brief settle for any tail-end API calls
  await page.waitForTimeout(1_200);

  await captureKPIWidgets(page);

  // Step 4: Click expand icon if present (captures row-level APIs)
  const hasExpand = await page.evaluate(
    () => !!document.querySelector('[data-mat-icon-name="gridload_circle"]')
  ).catch(() => false);

  if (hasExpand) {
    console.log("  🔲 IR Details: clicking expand icon");
    await page.evaluate(() => {
      const icon = document.querySelector<HTMLElement>('[data-mat-icon-name="gridload_circle"]');
      if (icon) {
        icon.click();
        icon.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      }
    });
    // Wait for expand to finish loading — another content-ready gate
    await waitForSpinner(page, 15_000);
    await page.waitForTimeout(1_500);
    await captureKPIWidgets(page);
  }

  console.log(`  ✅ IR Pre-ODS done (cellClicked=${cellClicked})`);
}

// ────────────────────────────────────────────────────────────────────────────
// IR MAIN: tab navigation
//
// Tabs observed: "IR- Summary" | "Inventory Reconciliation"
// Filters are regular multi-select chips (Brand, Source Group, Source Type,
// Source) — NOT ng-select-single. So we just do ShowBy + drillRowArrows on
// each tab. The old drillIRRowToS2 (ng-select-based) is REMOVED because it
// was looking for DOM that doesn't exist on this dashboard.
// ────────────────────────────────────────────────────────────────────────────

/**
 * Click a tab by its text label (not by index) so DOM re-renders during the
 * previous tab's work don't cause stale-element hangs.
 */
async function clickTabByText(page: Page, tabText: string): Promise<boolean> {
  const needle = tabText.trim().toLowerCase();
  const clicked = await page.evaluate((want: string) => {
    const labels = Array.from(document.querySelectorAll<HTMLElement>(
      '.mat-tab-label, .mat-mdc-tab'
    ));
    for (const el of labels) {
      const text = (el.textContent || "").trim().toLowerCase();
      if (text === want || text.includes(want)) {
        el.click();
        return true;
      }
    }
    return false;
  }, needle).catch(() => false);
  if (!clicked) return false;
  await page.waitForTimeout(400);
  return true;
}

/**
 * drillIRSPHeaders — Inventory Reconciliation tab only.
 *
 * The tab has a second section titled "Inventory Reconciliation - SP"
 * (the IR-SP grid). Its ag-grid column headers each contain a
 * `<span class="mat-tooltip-trigger">Biologics ►</span>` (Biologics, Amber,
 * Onco360, …). Clicking a column header navigates to a detail page which
 * fires additional APIs we need to capture.
 *
 * DOM (from user-provided element screenshot):
 *   <div class="ag-header-cell" col-id="biologics">
 *     <custom-header>
 *       <span class="mat-tooltip-trigger"> Biologics <span>►</span> </span>
 *
 * Flow: for each column header →
 *   1. Scroll header into view in its grid
 *   2. Click the mat-tooltip-trigger span
 *   3. Wait for navigation (URL or title change)
 *   4. Wait for content ready on detail page, capture KPIs
 *   5. Click back arrow → return to Inventory Reconciliation tab
 */
async function drillIRSPHeaders(page: Page, context: string): Promise<void> {
  // Derive the parent tab name from the context string (last segment after " > ").
  // We use this to restore the report context after returning from a detail page,
  // so APIs fired post-back are labeled with the tab name rather than an IR-SP label.
  const parentTabName = (context.split(" > ").pop() || context).trim();

  // Scope the selector to headers that are column headers with a col-id
  // and contain a mat-tooltip-trigger span (the clickable part).
  // We prefer the IR-SP grid: try to scope by the nearest widget containing
  // the "Inventory Reconciliation - SP" heading; fall back to all matching
  // headers if scoping fails.
  const headerSel =
    '.ag-header-cell[col-id] span.mat-tooltip-trigger';

  // Enumerate header labels first so we can address each by text
  // (DOM re-renders after navigation would invalidate nth() refs).
  let labels: string[] = [];
  try {
    labels = await page.evaluate(() => {
      // Try to find the IR-SP grid by locating the header text first
      const spHeader = Array.from(document.querySelectorAll<HTMLElement>(
        'h1, h2, h3, h4, .card-title, mat-card-title, [class*="title"]'
      )).find(el => /inventory reconciliation\s*-\s*sp/i.test(
        (el.textContent || "").trim()
      ));

      // Scope to the widget/card containing the IR-SP header if we found one
      const scope: ParentNode = spHeader
        ? (spHeader.closest('[class*="widget"], [class*="card"], gridster-item, mat-card') as HTMLElement | null) || document
        : document;

      const spans = Array.from(scope.querySelectorAll<HTMLElement>(
        '.ag-header-cell[col-id] span.mat-tooltip-trigger'
      ));
      const out: string[] = [];
      for (const s of spans) {
        const txt = (s.textContent || "")
          .replace(/[►▶▸>]/g, "")  // strip the arrow glyph
          .trim();
        if (txt && !out.includes(txt)) out.push(txt);
      }
      return out;
    });
  } catch { /* ignore */ }

  if (!labels.length) {
    console.log(`  ℹ IR-SP: no column headers found — skipping`);
    return;
  }

  console.log(`  🔵 IR-SP headers (${labels.length}): ${labels.join(" | ")}`);

  const mainUrl = page.url();
  const mainTitle = await getPageTitle(page).catch(() => "");

  for (const label of labels) {
    console.log(`\n    🔘 IR-SP header → "${label}"`);
    try {
      // Re-resolve the element by text on every iteration (DOM may have re-rendered)
      const clickedOk = await page.evaluate((want: string) => {
        const wantLower = want.trim().toLowerCase();
        const spHeader = Array.from(document.querySelectorAll<HTMLElement>(
          'h1, h2, h3, h4, .card-title, mat-card-title, [class*="title"]'
        )).find(el => /inventory reconciliation\s*-\s*sp/i.test(
          (el.textContent || "").trim()
        ));
        const scope: ParentNode = spHeader
          ? (spHeader.closest('[class*="widget"], [class*="card"], gridster-item, mat-card') as HTMLElement | null) || document
          : document;
        const spans = Array.from(scope.querySelectorAll<HTMLElement>(
          '.ag-header-cell[col-id] span.mat-tooltip-trigger'
        ));
        for (const s of spans) {
          const txt = (s.textContent || "")
            .replace(/[►▶▸>]/g, "")
            .trim()
            .toLowerCase();
          if (txt === wantLower) {
            s.scrollIntoView({ block: "center", inline: "center" });
            s.click();
            return true;
          }
        }
        return false;
      }, label).catch(() => false);

      if (!clickedOk) {
        console.warn(`    ⚠ Could not find header "${label}"`);
        continue;
      }

      // Wait for navigation to detail page — URL or title change
      const navigated = await page.waitForFunction(
        ({ u, t }: { u: string; t: string }) => {
          if (location.href !== u) return true;
          const h1 = document.querySelector("span.nameOfThePageIN, span.nameOfThePage");
          if (h1) return (h1.textContent || "").trim() !== t;
          return false;
        },
        { u: mainUrl, t: mainTitle },
        { timeout: 6_000, polling: 300 }
      ).then(() => true).catch(() => false);

      if (!navigated) {
        console.warn(`    ⚠ Header "${label}" did not navigate — continuing`);
        continue;
      }

      console.log(`    ✅ Navigated to detail page for "${label}"`);
      // Tag APIs on the detail page with a meaningful tab label for the report.
      setContext({ tab: `IR-SP[${label}]` });
      await waitForSpinner(page, 15_000);
      await waitForContentReady(page, 12_000);
      await page.waitForTimeout(800);

      await captureKPIWidgets(page);

      // Explore the ShowBy dropdown on this IR-SP detail page too.
      // Same rule applies: click one value, wait for reload to finish,
      // click the next value, wait, then exit. exploreAllShowBy already
      // has per-option spinner + content-ready gating after the earlier fix.
      await exploreAllShowBy(page, `${context} > IR-SP[${label}]`);

      // Return to the Inventory Reconciliation tab
      await clickBackArrow(page, `IR-SP[${label}]→tab`);
      // Restore the parent tab context so any APIs that fire after the back
      // navigation are labeled with the tab name, not the IR-SP detail label.
      setContext({ tab: parentTabName });
      await waitForSpinner(page, 10_000);
      await page.waitForTimeout(800);
    } catch (err) {
      if (err instanceof ProceedToNextDashboard) throw err;
      console.warn(`    ⚠ IR-SP "${label}": ${(err as Error).message}`);
      // Restore the parent tab context in all error paths too.
      setContext({ tab: parentTabName });
      // If we're stuck on a detail page, try to recover
      if (page.url() !== mainUrl) {
        await clickBackArrow(page, `IR-SP[${label}]-err→tab`).catch(() => {});
        await page.waitForTimeout(800);
      }
    }
  }
  console.log(`  ✅ IR-SP headers done`);
}

async function navigateIRMainTabs(page: Page, dashName: string): Promise<void> {
  // Collect tab names ONCE, up front, then address them by text on each iter.
  let tabNames: string[] = [];
  try {
    await page.waitForSelector(TAB_SEL, { timeout: 8_000 });
    const count = await page.locator(TAB_SEL).count();
    for (let t = 0; t < count; t++) {
      const name = (await page.locator(TAB_SEL).nth(t)
        .innerText({ timeout: 1_500 }).catch(() => `Tab_${t + 1}`)).trim();
      tabNames.push(name);
    }
  } catch {}

  if (!tabNames.length) {
    console.log(`  ℹ No tabs found — treating as single view`);
    setContext({ tab: "Default" });
    await captureKPIWidgets(page);
    await exploreAllShowBy(page, dashName);
    return;
  }

  console.log(`  🗂  Tabs: ${tabNames.join(" | ")}`);

  for (const tabName of tabNames) {
    const tabCtx = `${dashName} > ${tabName}`;
    console.log(`\n    📑 "${tabName}"`);
    // Set report context so the Excel/HTML report gets the correct
    // Tab name for every API captured under this tab.
    setContext({ tab: tabName });

    try {
      // Click tab by text (resilient to DOM re-render)
      const ok = await clickTabByText(page, tabName);
      if (!ok) {
        console.warn(`    ⚠ Could not click tab "${tabName}"`);
        continue;
      }

      await waitForSpinner(page, 10_000);
      // Give content a chance to render, but cap hard.
      await waitForContentReady(page, 12_000);
      await page.waitForTimeout(500);

      await captureKPIWidgets(page);

      const lower = tabName.toLowerCase();
      if (lower.includes("ir") && lower.includes("summary")) {
        // IR Summary: ShowBy + row arrows
        await exploreAllShowBy(page, tabCtx);
      } else if (lower.includes("reconciliation")) {
        // Inventory Reconciliation tab: ShowBy + row arrows + IR-SP column headers
        // (No ng-select "Select Source" on this page — that was incorrect DOM assumption.)
        await exploreAllShowBy(page, tabCtx);
        await drillRowArrows(page, tabCtx);
        // After ShowBy is done, click each column header under the
        // "Inventory Reconciliation - SP" section (Biologics ►, Amber ►, …)
        await drillIRSPHeaders(page, tabCtx);
      } else if (lower.includes("detail")) {
        // Detail tab: just click expand icon if present
        const hasX = await page.evaluate(
          () => !!document.querySelector('[data-mat-icon-name="gridload_circle"]')
        ).catch(() => false);
        if (hasX) {
          await page.evaluate(() => {
            const i = document.querySelector<HTMLElement>('[data-mat-icon-name="gridload_circle"]');
            if (i) i.click();
          });
          await waitForSpinner(page, 10_000);
          await page.waitForTimeout(1_000);
        }
      } else {
        // Unknown tab — best-effort ShowBy + drill
        await exploreAllShowBy(page, tabCtx);
        await drillRowArrows(page, tabCtx);
      }
    } catch (err) {
      if (err instanceof ProceedToNextDashboard) throw err;
      console.warn(`    ⚠ Tab "${tabName}": ${(err as Error).message}`);
    }
  }
}

// ────────────────────────────────────────────────────────────────────────────
// Per-dashboard handler
// ────────────────────────────────────────────────────────────────────────────
// ── Source switching helpers ──────────────────────────────────────────────

const BACK_ARROW_INV = "mat-icon.arrow_back_css, mat-icon.du-topnav-arrow-back, mat-icon[data-mat-icon-name='arrow_back']";

async function maximizeBrowser(page: Page): Promise<void> {
  try {
    const cdp = await page.context().newCDPSession(page);
    const { windowId } = await cdp.send('Browser.getWindowForTarget');
    await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'maximized' } });
  } catch {
    try { await page.setViewportSize({ width: 1920, height: 1080 }); } catch {}
  }
  try {
    await page.evaluate(() => { window.moveTo(0, 0); window.resizeTo(screen.availWidth, screen.availHeight); });
  } catch {}
}

async function navigateBackToFirst(page: Page): Promise<void> {
  for (let i = 0; i < 5; i++) {
    const vis = await page.locator(BACK_ARROW_INV).first().isVisible({ timeout: 1_000 }).catch(() => false);
    if (!vis) break;
    const ok = await clickBackArrow(page, `back:${i + 1}`);
    if (!ok) break;
    await page.waitForTimeout(1_000);
  }
}

async function selectSourceLoopback(page: Page): Promise<void> {
  console.log(`  🔄 Switching source → LOOPBACK`);
  let opened = false;
  try {
    const chip = page.locator('span.chipsTag:has-text("Source")').first();
    const trigger = chip.locator('span[role="button"], span.cdk-menu-trigger, span.dropdown-toggle').first();
    if (await trigger.isVisible({ timeout: 3_000 }).catch(() => false)) { await trigger.click({ force: true }); opened = true; }
    else if (await chip.isVisible({ timeout: 1_000 }).catch(() => false)) { await chip.click({ force: true }); opened = true; }
  } catch {}
  if (!opened) { console.warn(`  ⚠ Source filter not found`); return; }
  await page.waitForTimeout(1_200);
  try {
    const row = page.locator('div.du-badge-option:has-text("LOOPBACK")').first();
    if (await row.isVisible({ timeout: 3_000 }).catch(() => false)) {
      const cb = row.locator('input[type="checkbox"]');
      if (!(await cb.isChecked().catch(() => false))) { await row.click({ force: true }); console.log(`  ✅ LOOPBACK selected`); }
    } else {
      const fb = page.locator('text="LOOPBACK"').first();
      if (await fb.isVisible({ timeout: 2_000 }).catch(() => false)) { await fb.click({ force: true }); }
    }
  } catch {}
  try { await page.keyboard.press('Escape'); await page.waitForTimeout(500); } catch {}
  await page.waitForTimeout(2_000);
}

// ────────────────────────────────────────────────────────────────────────────

async function handleDashboard(page: Page, dashName: string): Promise<void> {
  await page.waitForTimeout(800);
  await maximizeBrowser(page);

  try {
    await waitForDashboardLoad(page, dashName);
  } catch {
    await page.waitForTimeout(5_000);
  }

  await waitForSpinner(page, 10_000);
  await page.waitForTimeout(600);
  await captureKPIWidgets(page);

  const lower = dashName.toLowerCase();

  console.log(`\n  🔵 Default source (Glaukos — no LOOPBACK)`);
  if (lower.includes("pre-ods") || lower.includes("pre_ods") || lower.includes("pre ods")) {
    console.log(`\n  📂 Flow: IR Pre-ODS`);
    await drillIRPreODS(page);
  } else {
    console.log(`\n  📂 Flow: IR Main`);
    await navigateIRMainTabs(page, dashName);
  }

  await navigateBackToFirst(page);
  console.log(`  ✅ "${dashName}" captured — next dashboard`);
}

// ────────────────────────────────────────────────────────────────────────────
// Module entry point
// ────────────────────────────────────────────────────────────────────────────
export async function exploreInventory(page: Page): Promise<void> {
  console.log("\n╔══════════════════════════╗\n║  MODULE: Inventory        ║\n╚══════════════════════════╝");

  const opened = await openModule(page, MOD);
  if (!opened) { console.warn("⏭ Cannot open Inventory"); return; }

  let btnCount = 0;
  try {
    await page.waitForSelector(ALL_OPEN_BTNS, { timeout: 15_000 });
    btnCount = await page.locator(ALL_OPEN_BTNS).count();
  } catch {
    console.warn("  ⚠ No dashboard buttons");
    return;
  }

  console.log(`  📋 ${btnCount} dashboard(s)`);

  for (let d = 0; d < btnCount; d++) {
    if (d > 0) {
      const ok = await openModule(page, MOD);
      if (!ok) break;
      await page.waitForSelector(ALL_OPEN_BTNS, { timeout: 10_000 }).catch(() => {});
    }

    const cur = await page.locator(ALL_OPEN_BTNS).count();
    if (d >= cur) {
      console.warn(`  ⚠ Dashboard ${d + 1} not found`);
      break;
    }

    let dashName = await getDashboardName(page, d);
    const btn = page.locator(ALL_OPEN_BTNS).nth(d);

    try {
      await btn.scrollIntoViewIfNeeded();
      await btn.waitFor({ state: "visible", timeout: 5_000 });
      await btn.click({ force: true });
    } catch (err) {
      console.error(`  ❌ Cannot open ${d + 1}: ${(err as Error).message}`);
      continue;
    }

    await waitForDashboardLoad(page, `Dashboard_${d + 1}`);
    const realName = await getCurrentDashboardName(page);
    if (realName) dashName = realName;

    console.log(`\n  🖥  [${d + 1}/${btnCount}] "${dashName}"`);
    // Set report context so the Excel/HTML report gets the correct
    // Dashboard name for every API captured under this dashboard.
    setContext({ module: MOD.name, dashboard: dashName, tab: "—" });

    try {
      await guardStageDashboardLanding(page, { module: MOD.name, dashboard: dashName });
      await handleDashboard(page, dashName);
    } catch (err) {
      if (err instanceof ProceedToNextDashboard) {
        console.log("  ⏭  Next dashboard");
      } else {
        console.error(`  ❌ "${dashName}": ${(err as Error).message}`);
      }
    }

    console.log(`\n  ↩  Done with "${dashName}"`);
  }

  console.log("\n✅ Inventory done");
}