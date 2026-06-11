// ============================================================
// navigator.ts — REWRITTEN thinking like a user
//
// USER FLOW:
// 1. Click module → see dashboard cards → click Live/History
// 2. Dashboard opens → wait for loader to vanish completely
// 3. Apply brand filter (Rezurock)
// 4. For each tab:
//    a. Click tab → wait for loader to vanish
//    b. Capture APIs/KPIs
//    c. Look for row arrows (g.rangeArrow) — click each one
//       → On detail page: wait for loader → capture APIs
//       → click ← back arrow to return to dashboard
//    d. Look for Expand All → wait for data → expand → dblclick cells
//       → On detail page: wait for loader → capture APIs
//       → click ← back arrow to return
// 5. After all tabs done → click module in sidebar → next dashboard
//
// KEY INSIGHT FROM SCREENSHOT:
//   The back arrow (arrow_back_css) is visible on EVERY inner
//   dashboard page (it goes back to module list).
//   So isOnDrilldownPage() must check URL change OR page title
//   change — NOT just the presence of back arrow.
//
//   SOLUTION: Record the URL before clicking a row arrow.
//   After click, if URL changed OR page title changed → drilldown.
//   Use the back arrow ONLY then.
// ============================================================

import "dotenv/config";       // ensures .env is loaded before BRAND_FILTER constant
import { Page } from "@playwright/test";
import { setContext, attachApiListener } from "./apiListener";
import { ApiResult } from "./types";
import {
  waitForDashboardLoad,
  waitForHeatmapLoad,
  waitForWidgetData,
  waitForAgGridRows,
} from "./dashboardWait";
import { ModuleConfig } from "./types";

// ════════════════════════════════════════════════════════════
// SENTINEL — thrown by pmmDrillS2 when S3 is reached.
// Propagates up through drillPatientMasteringMonitor →
// navigateTabs → exploreAllModules, where it triggers a
// clean "continue" to the next dashboard.
// ════════════════════════════════════════════════════════════
export class ProceedToNextDashboard extends Error {
  constructor() {
    super("PROCEED_TO_NEXT_DASHBOARD");
    this.name = "ProceedToNextDashboard";
  }
}

// ════════════════════════════════════════════════════════════
// SMART WAIT HELPER
// Routes to waitForHeatmapLoad for DPM / DEM dashboards
// (their heatmap cells load after the spinner is already gone)
// and to waitForDashboardLoad for everything else.
// ════════════════════════════════════════════════════════════
export function isDpmOrDem(context: string): boolean {
  const c = context.toLowerCase();
  // "Data Processing Monitor" (DPM Live / History)
  // "Data Processing iCare"  (same heatmap, same expand flow as DPM Live)
  // "Data Extract Monitor"   (DEM Live / History / Internal Only / DEM Summary)
  return (
    c.includes("data processing monitor") ||
    c.includes("data processing icare") ||
    c.includes("data extract monitor")
  );
}

async function waitForLoad(page: Page, label: string): Promise<void> {
  if (isDpmOrDem(label)) {
    // DPM / DEM calendars take variable time to populate after the spinner clears.
    // waitForHeatmapLoad polls until div.cell.enabled cells contain real numeric data.
    await waitForHeatmapLoad(page, label);
  } else {
    await waitForDashboardLoad(page, label);
  }
}

// ════════════════════════════════════════════════════════════
// SELECTORS
// ════════════════════════════════════════════════════════════

const SIDEBAR      = "div.sidebar";
const MODULE_TITLE = "div.sideNavClassHover div.title.b";

const CARD_TITLE_SEL = [
  "mat-card-title", ".card-title", "mat-card h2", "mat-card h3",
].join(", ");

export const ALL_OPEN_BTNS = [
  "button:has-text('Live')",
  "button:has-text('History')",
  "button:has-text('View')",
].join(", ");

const TAB_SEL = ".mat-tab-label";

// Brand filter — override with SC_RAII_BRAND env var at runtime.
// If the brand isn't found in the current dashboard's dropdown the filter
// is silently skipped and the page stays on its default brand.
export const BRAND_FILTER = process.env.SC_RAII_BRAND ?? "Rezurock";

// Show By dropdown
const SHOW_BY_SELECT      = 'mat-select.sort_by_select';
const SHOW_BY_OPTION      = 'mat-option.dropdown_values';
const SHOW_BY_OPTION_TEXT = 'span.mat-option-text';

// No data
const NO_DATA_PHRASES = [
  'There is no data for this time period',
  'No data available',
  'No records found',
];

// Calendar
const CALENDAR_CELL    = 'button.mat-calendar-body-cell:not([aria-disabled="true"])';

// Expand All / ag-grid
// Expand All button — confirmed DOM (Image 2):
//   <mat-icon aria-hidden="true" data-mat-icon-name="gridload_circle" ...>
//     <svg><rect/><g><g><path/></g></g><defs/></svg>
//   </mat-icon>
// mat-icon has aria-hidden="true" so Playwright's .click() returns null bounding box.
// We locate by data-mat-icon-name (most stable) and click via the svg child's coordinates.
const EXPAND_ALL_BTN       = '[data-mat-icon-name="gridload_circle"]';
const EXPAND_ALL_BTN_SVG   = '[data-mat-icon-name="gridload_circle"] svg';
const AG_ROW_CONTRACTED        = '.ag-row-group-contracted';
const AG_GROUP_CONTRACTED_SPAN = 'span.ag-group-contracted';
const AG_CELL_VALUE            = 'div.ag-cell-value';

// duc-table cells (Data Extract Monitor etc.)
// Confirmed DOM structure:
//   div.cell.enabled
//     div.content (outer, border styling)
//       div.content[style*="cursor: pointer;"]  ← this is the clickable element
//         div.status-content ...
// Angular (click) is bound to the inner content div with cursor:pointer style
const DUC_CELL_SEL = 'div.cell.enabled div.content div.content[style*="cursor: pointer"]';

// Row arrows — TWO types confirmed from DevTools:
// 1. SVG chart arrows: Patient Mastering Monitor bar chart
//    DOM structure (Image 3):
//      g.rangeGroupHbarChartDiv
//        text.rangeLabel  ← has cursor="pointer", IS the clickable label (source name)
//        g.rangeArrow     ← the > arrow icon inside the bar
//        g.rangeBarGroup
//          rect.rangeMouseoverRect  ← transparent full-row hover target
//    Clicking text.rangeLabel OR rect.rangeMouseoverRect both navigate.
//    g.rangeArrow alone is often too small and may not receive the event.
// 2. Table row arrows: mat-icon[data-mat-icon-name="greater_than"]
//    inside div.song-action (FRM Patient List, Field Sales Prescriber List etc)
const ROW_ARROW_CHART         = "g.rangeArrow";
const ROW_ARROW_LABEL         = "text.rangeLabel";           // cursor:pointer source name label
const ROW_ARROW_MOUSEOVER     = "rect.rangeMouseoverRect";   // transparent full-row hit target
const ROW_ARROW_TABLE         = 'mat-icon[data-mat-icon-name="greater_than"]';
// Combined selector — label first so it gets priority in count/iteration
const ROW_ARROW = `${ROW_ARROW_LABEL}, ${ROW_ARROW_CHART}, ${ROW_ARROW_TABLE}`;

// Back arrow in page header — used to return from drilldown
const BACK_ARROW = "mat-icon.arrow_back_css, mat-icon.du-topnav-arrow-back";

// ── Excluded dashboards (module-specific) ────────────────────
// Key: module name (lowercase) → list of dashboard name fragments to skip
// Rules:
//   • "Data Extract Monitor - Internal Only" → NEVER excluded (checked first)
//   • All matches are case-insensitive substring checks
const MODULE_EXCLUDED_DASHBOARDS: Record<string, string[]> = {
  "operations": [
    "patient mastering",
    "data extract monitor",
    "dispense trend",         // covers "Dispense Trend" and "Dispense Trend - Ops"
    "outstanding",            // covers "Outstanding Defects - Ops" / "Outstanding Ops"
  ],
  "inventory": [
    "inventory reconciliation - old",
    "inventory reconciliation - pre",  // Pre-ODS variant
  ],
  "data quality": [
    "status code usage",
    "sp validation rules",
    "scorecard",
    "field population",       // covers "Field Population Rate"
    "data quality monitor",   // covers "Data Quality Monitor" and "Data Quality Monitor Ops"
    "extracts",
  ],
  "payment calculator": [
    "payment analysis",
    "payment calculator configuration",
  ],
};

// Max dashboards to visit per module (undefined = no limit)
const MAX_DASHBOARDS_PER_MODULE: Record<string, number> = {};

// Specific dashboard allowlist for Payment Calculator (visit only these two)
const PAYMENT_CALCULATOR_ALLOWED = [
  "payment calculator",
  "sp payment summary",
];

function isDashboardExcluded(dashName: string, moduleName: string): boolean {
  const name = dashName.trim().toLowerCase();
  const mod  = moduleName.trim().toLowerCase();

  // "Data Extract Monitor - Internal Only" must NEVER be excluded
  if (name.includes("internal only")) return false;

  // Module-specific exclusions only
  const modExclusions = MODULE_EXCLUDED_DASHBOARDS[mod] || [];
  if (modExclusions.some(ex => name === ex || name.includes(ex))) return true;

  // Payment Calculator: only allow the two specific dashboards
  if (mod === "payment calculator") {
    return !PAYMENT_CALCULATOR_ALLOWED.some(allowed => name.includes(allowed));
  }

  return false;
}

// ════════════════════════════════════════════════════════════
// MODULES
// ════════════════════════════════════════════════════════════
// All IDs confirmed from live DOM inspection
export const MODULES: ModuleConfig[] = [
  { name: "Operations",         menuSelector: '[id="100101"]' },
  // id="100102" Speciality Pharmacy — EXCLUDED
  { name: "Inventory",          menuSelector: '[id="100107"]' },
  { name: "Data Quality",       menuSelector: '[id="100108"]' },
  { name: "Payment Calculator", menuSelector: '[id="100109"]' },
  { name: "FRM",                menuSelector: '[id="100110"]' },
  { name: "PSS",                menuSelector: '[id="100111"]' },
  { name: "Field Sales",        menuSelector: '[id="100114"]' },
  // id="100115" TV — EXCLUDED
];

// ════════════════════════════════════════════════════════════
// HELPERS
// ════════════════════════════════════════════════════════════

async function expandSidebar(page: Page): Promise<void> {
  await page.hover(SIDEBAR, { position: { x: 10, y: 300 }, timeout: 15_000 });
  await page.waitForTimeout(1_200);
}

async function collapseSidebar(page: Page): Promise<void> {
  await page.mouse.move(800, 400);
  await page.waitForTimeout(700);
}

export async function openModule(page: Page, mod: ModuleConfig): Promise<boolean> {
  console.log(`\n${"=".repeat(60)}\n📂 Module: ${mod.name}\n${"=".repeat(60)}`);
  try {
    await expandSidebar(page);
    const el = page.locator(mod.menuSelector).first();
    await el.waitFor({ state: "visible", timeout: 8_000 });
    await el.click({ force: true });
    await collapseSidebar(page);

    // Wait for navigation away from any "Details" page (DPM S2).
    // If the click navigated us away, waitForDashboardLoad runs on the new page
    // (no DPM API polling → completes fast).
    // If still on Details after 8s, skip waitForDashboardLoad entirely to
    // avoid the 120s DPM-polling-spinner hang and just look for module cards.
    let leftDetails = false;
    try {
      await page.waitForURL(
        u => !u.toString().toLowerCase().includes("details"),
        { timeout: 8_000 }
      );
      leftDetails = true;
    } catch {}

    if (leftDetails) {
      await waitForDashboardLoad(page, mod.name);
    }
    await waitForModuleCards(page, mod.name);

    setContext({ module: mod.name, dashboard: "—", tab: "—" });
    return true;
  } catch (err) {
    console.error(`  ❌ Cannot open "${mod.name}": ${(err as Error).message}`);
    await collapseSidebar(page).catch(() => {});
    return false;
  }
}

/**
 * After clicking a module the page can sit blank for many seconds before
 * the dashboard card list renders.  Poll until at least one Live/History/View
 * button is visible, or until the timeout expires (continue anyway).
 */
export async function waitForModuleCards(page: Page, label = ""): Promise<void> {
  const tag = label ? `[${label}] ` : "";
  try {
    await page.waitForSelector(ALL_OPEN_BTNS, { timeout: 30_000 });
    console.log(`  ✅ ${tag}Module cards visible`);
  } catch {
    console.warn(`  ⚠ ${tag}Module cards not found within 30s — continuing`);
  }
}

/** Get current page title from the header */
export async function getPageTitle(page: Page): Promise<string> {
  try {
    // Single JS call — much faster than 4× isVisible({ timeout: 2s })
    const title = await page.evaluate(() => {
      const selectors = [
        'span.nameOfThePageIN',
        'span.nameOfThePage',
        '.du-header-font-size',
        'app-topnav span[class*="nameOfThePage"]',
      ];
      for (const sel of selectors) {
        const el = document.querySelector(sel) as HTMLElement | null;
        if (el) {
          const t = (el.innerText || el.textContent || "").trim();
          if (t && t.length > 1) return t;
        }
      }
      return null;
    }).catch(() => null);
    if (title) return title;
  } catch {}
  // Fallback to URL path segment
  const url = page.url();
  const match = url.match(/dashboard.([^/?]+)/);
  return match ? decodeURIComponent(match[1]) : url;
}

/**
 * Click the ← back arrow in the page header.
 * Returns true if navigation back happened.
 */
export async function clickBackArrow(page: Page, label = ""): Promise<boolean> {
  try {
    const urlBefore   = page.url();
    const titleBefore = await getPageTitle(page);
    console.log(`  ← [${label}] Clicking back arrow (was: "${titleBefore}")`);

    // Pure JS click — completely bypasses Playwright's actionability checks.
    // page.locator().click() and page.locator().dispatchEvent() both hang on
    // aria-hidden="true" mat-icon elements because Playwright still evaluates
    // the locator and waits for element stability before firing.
    // page.evaluate() runs entirely in the browser and ignores aria-hidden.
    await page.evaluate(() => {
      const iconSels = ["mat-icon.arrow_back_css","mat-icon.du-topnav-arrow-back","mat-icon[data-mat-icon-name='arrow_back']"];
      let icon: HTMLElement|null = null;
      for (const sel of iconSels) { icon = document.querySelector(sel) as HTMLElement|null; if (icon) break; }
      if (!icon) { for (const el of Array.from(document.querySelectorAll("mat-icon"))) { if ((el.textContent||"").trim()==="arrow_back") { icon=el as HTMLElement; break; } } }
      if (!icon) { window.history.back(); return; }
      icon.click(); icon.dispatchEvent(new MouseEvent("click",{bubbles:true,cancelable:true,view:window}));
      let n: HTMLElement|null = icon.parentElement;
      for (let i=0; i<8 && n && n!==document.body; i++) { n.click(); n.dispatchEvent(new MouseEvent("click",{bubbles:true,cancelable:true,view:window})); n=n.parentElement; }
    }).catch(() => {});

    let urlChanged = false;
    try { await page.waitForURL(u=>u.toString()!==urlBefore, { timeout:8_000 }); urlChanged=true; } catch { await page.waitForTimeout(1_500); }
    if (!urlChanged && page.url()===urlBefore) {
      console.warn(`  ← [${label}] JS click failed — page.goBack()`);
      try { await page.goBack({ waitUntil: "domcontentloaded", timeout:8_000 }); } catch {}
    }

    await page.waitForTimeout(500);
    const titleAfter = await getPageTitle(page);
    console.log(`  ← [${label}] Now on: "${titleAfter}"`);
    return true;
  } catch (err) {
    console.warn(`  ⚠ Back arrow failed: ${(err as Error).message}`);
    return false;
  }
}

async function isNoDataState(page: Page): Promise<boolean> {
  try {
    // Single evaluate call — fast, no per-phrase overhead
    return await page.evaluate((phrases: string[]) => {
      const text = document.body?.innerText || "";
      // Check text phrases
      if (phrases.some(p => text.includes(p))) return true;
      // Check .no-data element visible (CSS check, fast)
      const noData = document.querySelector(".no-data") as HTMLElement | null;
      if (noData && noData.offsetHeight > 0 && noData.offsetWidth > 0) return true;
      return false;
    }, NO_DATA_PHRASES);
  } catch { return false; }
}

async function widgetHasData(page: Page): Promise<boolean> {
  try {
    return await page.evaluate(() => {
      // Check no-data text quickly (no Playwright overhead)
      const bodyText = document.body?.innerText || "";
      if (bodyText.includes("There is no data for this time period")) return false;

      // ag-grid cells with real content
      const agCells = document.querySelectorAll("div.ag-cell-value");
      for (const c of Array.from(agCells)) {
        const t = (c.textContent || "").trim();
        if (t && t !== "" && t !== "-") return true;
      }
      // duc-table calendar cells (Data Extract Monitor, DPM Data Receipt)
      if (document.querySelectorAll("div.cell.enabled").length > 0) return true;
      // SVG chart arrows
      if (document.querySelectorAll("g.rangeArrow").length > 0) return true;
      // KPI values
      const kpis = document.querySelectorAll(".kpi_1_value, .kpi2Values");
      for (const k of Array.from(kpis)) {
        const t = (k.textContent || "").trim();
        if (t && t !== "0" && t !== "") return true;
      }
      // greater_than arrows (table row navigation)
      if (document.querySelectorAll('mat-icon[data-mat-icon-name="greater_than"]').length > 0) return true;
      return false;
    });
  } catch { return false; }
}

// ════════════════════════════════════════════════════════════
// BRAND FILTER
// Confirmed HTML: div[role="menuitem"].cdk-menu-item
//   div.du-badge-option
//     span > input[type="checkbox"] + span (text="Rezurock")
// ════════════════════════════════════════════════════════════

export async function applyBrandFilter(page: Page, brand: string, dashName = ""): Promise<void> {
  // Glaukos: keep the app default brand — no filter switching
  console.log(`  ℹ Brand filter skipped (default brand)`);
  return;

  if (!brand) return;
  try {
    // Find Brand chip using JS — faster than Playwright isVisible() which blocks on aria-hidden elements.
    // Returns the CSS selector string to use, not the element itself (avoids JSHandle type issues).
    const chipFoundHandle = await page.waitForFunction(
      () => {
        const primary = document.querySelector('span[data-cdk-menu-stack-id="0"]') as HTMLElement | null;
        if (primary) {
          const b = primary.getBoundingClientRect();
          if (b.width > 0 && b.height > 0) return "primary";
        }
        const triggers = document.querySelectorAll('span.cdk-menu-trigger[role="button"]');
        for (const t of Array.from(triggers)) {
          if (/^\s*Brand/i.test((t as HTMLElement).innerText || "")) {
            const b = (t as HTMLElement).getBoundingClientRect();
            if (b.width > 0 && b.height > 0) return "fallback";
          }
        }
        return null;
      },
      { timeout: 15_000, polling: 300 }
    ).catch(() => null);

    if (!chipFoundHandle) {
      console.log(`  ℹ Brand chip not found — skipping`);
      return;
    }

    // Extract the string value from the JSHandle
    const chipFound = await chipFoundHandle.jsonValue().catch(() => null);
    if (!chipFound) {
      console.log(`  ℹ Brand chip not found — skipping`);
      return;
    }

    // Click the chip using page.evaluate with the correct selector
    const clickChip = async () => {
      await page.evaluate((which: string) => {
        let el: HTMLElement | null = null;
        if (which === "primary") {
          el = document.querySelector('span[data-cdk-menu-stack-id="0"]') as HTMLElement | null;
        } else {
          const triggers = document.querySelectorAll('span.cdk-menu-trigger[role="button"]');
          for (const t of Array.from(triggers)) {
            if (/^\s*Brand/i.test((t as HTMLElement).innerText || "")) {
              el = t as HTMLElement;
              break;
            }
          }
        }
        if (el) el.click();
      }, chipFound as string);
    };

    // ── closeDropdown: three-strategy close ────────────────────────────────
    // Strategy 1: click the chip again (toggles the CDK menu closed).
    // Strategy 2: Escape key (works for most Angular CDK menus).
    // Strategy 3: click the CDK overlay backdrop (always present when a
    //             CDK panel is open; clicking it dismisses the panel).
    // We verify after each attempt — if still open, try the next strategy.
    const closeDropdown = async (): Promise<void> => {
      // Strategy 1 — chip re-click
      await clickChip();
      await page.waitForTimeout(500);
      const stillOpen1 = await page.evaluate(
        () => document.querySelectorAll('div[role="menuitem"].cdk-menu-item').length > 0
      ).catch(() => false);
      if (!stillOpen1) return;

      // Strategy 2 — Escape key
      console.log(`  ℹ Brand dropdown still open — pressing Escape`);
      await page.keyboard.press("Escape").catch(() => {});
      await page.waitForTimeout(400);
      const stillOpen2 = await page.evaluate(
        () => document.querySelectorAll('div[role="menuitem"].cdk-menu-item').length > 0
      ).catch(() => false);
      if (!stillOpen2) return;

      // Strategy 3 — backdrop click
      console.log(`  ℹ Brand dropdown still open — clicking backdrop`);
      await page.evaluate(() => {
        const backdrop = document.querySelector(".cdk-overlay-backdrop") as HTMLElement | null;
        if (backdrop) backdrop.click();
      }).catch(() => {});
      await page.waitForTimeout(400);
    };

    console.log(`  🔽 Clicking Brand chip`);
    await clickChip();
    await page.waitForTimeout(1_000);

    // Wait for menu items — increased to 10s (some dashboards open the CDK
    // menu slowly; 5s was causing premature "not appeared" exits).
    // If items genuinely don't appear, fall back to Playwright locator click
    // on the chip before giving up (JS .click() occasionally misses Angular).
    let menuAppeared = false;
    try {
      await page.waitForSelector('div[role="menuitem"].cdk-menu-item', { timeout: 10_000 });
      menuAppeared = true;
    } catch {
      // Retry with Playwright's built-in click (handles Angular change-detection better)
      console.log(`  ℹ Brand dropdown items didn't appear after 10s — retrying with Playwright click`);
      try {
        const chipLocator = page.locator('span.cdk-menu-trigger[role="button"]')
          .filter({ hasText: /^Brand/i }).first();
        if (await chipLocator.isVisible({ timeout: 2_000 }).catch(() => false)) {
          await chipLocator.click({ force: true });
          await page.waitForSelector('div[role="menuitem"].cdk-menu-item', { timeout: 5_000 });
          menuAppeared = true;
        }
      } catch {
        console.log(`  ℹ Brand dropdown not available — closing and proceeding`);
        await closeDropdown();
        return;
      }
    }

    // Find and click target brand checkbox
    const result = await page.evaluate((brandName: string) => {
      const rows = document.querySelectorAll('div[role="menuitem"].cdk-menu-item');
      for (const row of Array.from(rows)) {
        const spans = row.querySelectorAll('span');
        for (const span of Array.from(spans)) {
          if (span.childElementCount === 0 &&
              span.textContent?.trim().toLowerCase() === brandName.toLowerCase()) {
            const cb = row.querySelector('input[type="checkbox"]') as HTMLInputElement | null;
            if (cb) {
              if (!cb.checked) { cb.click(); return `checked:${brandName}`; }
              return `already-checked:${brandName}`;
            }
            (row as HTMLElement).click();
            return `row-clicked:${brandName}`;
          }
        }
      }
      return "not-found";
    }, brand);

    console.log(`  📋 Brand result: ${result}`);

    if (result === "not-found") {
      // Brand doesn't exist in this dashboard's dropdown — close it cleanly
      // and proceed with whatever brand is already selected.
      console.log(`  ℹ "${brand}" not in brand list — closing dropdown, proceeding with current brand`);
    }

    // Always close the dropdown using the robust helper
    await closeDropdown();

    // Only wait for the page to reload if the brand was actually changed
    if (!result.startsWith("not-found") && !result.startsWith("already-checked")) {
      await page.waitForTimeout(4_000);
      console.log(`  ✅ Brand filter applied: ${brand}`);
    }

  } catch (err) {
    console.warn(`  ⚠ Brand filter: ${(err as Error).message}`);
    // Best-effort close on unexpected error
    await page.keyboard.press("Escape").catch(() => {});
    await page.waitForTimeout(400);
    await page.evaluate(() => {
      const backdrop = document.querySelector(".cdk-overlay-backdrop") as HTMLElement | null;
      if (backdrop) backdrop.click();
    }).catch(() => {});
  }
}

// ════════════════════════════════════════════════════════════
// CYCLE DATE FIX
// After selecting date, MUST click Apply button
// ════════════════════════════════════════════════════════════

async function handleNoDataWithDateChange(
  page: Page, label = ""
): Promise<boolean> {
  const tag = label ? `[${label}] ` : "";
  console.log(`  📅 ${tag}No data — trying date chip`);

  const chipHandle = await page.evaluateHandle(() => {
    const chips = document.querySelectorAll('span.cdk-menu-trigger[role="button"]');
    for (const chip of Array.from(chips)) {
      const text = (chip as HTMLElement).innerText?.trim() || "";
      if (/\d{2}\/\d{2}\/\d{2}/.test(text)) return chip;
    }
    return null;
  });

  const chipEl = chipHandle.asElement();
  if (!chipEl) { console.warn(`  ⚠ ${tag}No date chip`); return false; }

  const chipText = await page.evaluate(
    (el: any) => (el as HTMLElement).innerText?.trim(), chipEl
  ).catch(() => "?");
  console.log(`  📅 ${tag}Date chip: "${chipText}"`);

  await page.evaluate((el: any) => (el as HTMLElement).click(), chipEl as any);
  await page.waitForTimeout(900);

  let dateLabels: string[] = [];
  try {
    await page.waitForSelector(CALENDAR_CELL, { timeout: 6_000 });
    const cells = page.locator(CALENDAR_CELL);
    const count = await cells.count();
    for (let i = 0; i < count; i++) {
      const lbl = await cells.nth(i).getAttribute("aria-label").catch(() => "");
      if (lbl) dateLabels.push(lbl);
    }
  } catch {
    await page.keyboard.press("Escape");
    return false;
  }

  await page.keyboard.press("Escape");
  await page.waitForTimeout(400);

  // Try newest dates first
  dateLabels = dateLabels.reverse();
  console.log(`  📅 ${tag}${dateLabels.length} date(s) to try`);

  for (const dateLabel of dateLabels) {
    console.log(`    📅 Trying: "${dateLabel}"`);
    try {
      await page.evaluate((el: any) => (el as HTMLElement).click(), chipEl as any);
      await page.waitForTimeout(700);

      const cell = page.locator(`button[aria-label="${dateLabel}"]`).first();
      if (!await cell.isVisible({ timeout: 2_000 }).catch(() => false)) {
        await page.keyboard.press("Escape");
        continue;
      }
      await cell.click({ force: true });
      await page.waitForTimeout(400);

      // Click Apply button if present (Payment Calculator and some dashboards have it)
      const applyBtn = page.locator('button:has-text("Apply")').first();
      if (await applyBtn.isVisible({ timeout: 1_000 }).catch(() => false)) {
        console.log(`    📅 Clicking Apply`);
        await applyBtn.click({ force: true });
        await page.waitForTimeout(400);
      }

      // Close the date dropdown by clicking the chip again (as a real user does).
      // Using Escape alone sometimes leaves the dropdown open and blocks the UI.
      await page.evaluate((el: any) => (el as HTMLElement).click(), chipEl as any);
      await page.waitForTimeout(300);
      // Fallback: Escape in case chip re-click didn't close it
      await page.keyboard.press("Escape").catch(() => {});
      await page.waitForTimeout(400);
      await waitForDashboardLoad(page, `date:${dateLabel}`);

      if (!await isNoDataState(page)) {
        console.log(`  ✅ ${tag}Data found for "${dateLabel}"`);
        return true;
      }
    } catch (err) {
      console.warn(`    ⚠ "${dateLabel}": ${(err as Error).message}`);
      await page.keyboard.press("Escape").catch(() => {});
    }
  }
  return false;
}

// ════════════════════════════════════════════════════════════
// SHOW BY
// ════════════════════════════════════════════════════════════

export async function exploreShowByDropdown(page: Page, context: string): Promise<void> {
  const select = page.locator(SHOW_BY_SELECT).first();
  if (!await select.isVisible({ timeout: 2_000 }).catch(() => false)) return;
  console.log(`  🔽 Show By found`);
  try { await select.click({ force: true }); await page.waitForTimeout(600); }
  catch { return; }
  const optTexts: string[] = [];
  try {
    await page.waitForSelector(SHOW_BY_OPTION, { timeout: 4_000 });
    const opts = page.locator(SHOW_BY_OPTION);
    const n = await opts.count();
    for (let i = 0; i < n; i++) {
      const t = (await opts.nth(i).locator(SHOW_BY_OPTION_TEXT)
        .innerText({ timeout: 800 }).catch(() => "")).trim();
      if (t) optTexts.push(t);
    }
  } catch {}
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);
  if (!optTexts.length) return;
  // Cap at 2 for most dashboards; lift cap for Inventory Reconciliation
  // which requires all ShowBy options to be explored per user spec.
  const isIR = context.toLowerCase().includes("inventory reconciliation");
  const optsToVisit = isIR ? optTexts : optTexts.slice(0, 2);
  console.log(`  📋 Show By (visiting ${optsToVisit.length}/${optTexts.length}): ${optsToVisit.join(" | ")}`);
  for (const optText of optsToVisit) {
    console.log(`\n    🔘 Show By → "${optText}"`);
    setContext({ tab: `${context} > ShowBy[${optText}]` });
    try {
      await page.locator(SHOW_BY_SELECT).first().click({ force: true });
      await page.waitForTimeout(600);
      const opts = page.locator(SHOW_BY_OPTION);
      const n = await opts.count();
      for (let i = 0; i < n; i++) {
        const t = (await opts.nth(i).locator(SHOW_BY_OPTION_TEXT)
          .innerText({ timeout: 800 }).catch(() => "")).trim();
        if (t === optText) { await opts.nth(i).click({ force: true }); break; }
      }
      await waitForDashboardLoad(page, `ShowBy:${optText}`);
      await captureKPIWidgets(page);
      if (await widgetHasData(page)) {
        await drillRowArrows(page, `${context} > ShowBy[${optText}]`);
        await drillAgGrid(page, `${context} > ShowBy[${optText}]`);
      }
    } catch (err) {
      console.warn(`    ⚠ Show By "${optText}": ${(err as Error).message}`);
      await page.keyboard.press("Escape").catch(() => {});
    }
  }
}

// ════════════════════════════════════════════════════════════
// DETAIL PAGE TAB NAVIGATION
// Called after drilling into Prescriber Card, Patient Card etc.
// These pages have their own mat-tabs (Summary, Patient List, etc.)
// that must be visited, and each tab's patient/prescriber rows drilled.
// ════════════════════════════════════════════════════════════

// depth: how deep we already are in the drill stack.
// Hard limit: stop recursing detail tabs past depth 3 to prevent infinite loops.
async function navigateDetailPageTabs(page: Page, context: string, depth = 1): Promise<void> {
  if (depth >= 4) {
    console.log(`  ${"  ".repeat(depth)}ℹ Max detail depth reached — stopping`);
    return;
  }

  let tabCount = 0;
  try {
    await page.waitForSelector(TAB_SEL, { timeout: 8_000 });
    tabCount = await page.locator(TAB_SEL).count();
  } catch { /* no tabs on this detail page */ }

  if (tabCount === 0) {
    // No tabs — capture what's here, drill at most 2 rows
    await exploreShowByDropdown(page, context);
    if (await widgetHasData(page)) {
      await drillRowArrows(page, context, depth, depth + 2);
    }
    return;
  }

  // Cap: visit at most 2 tabs (pick first 2 visible)
  const tabNames: string[] = [];
  for (let t = 0; t < tabCount; t++) {
    let name = `Tab_${t + 1}`;
    try { name = (await page.locator(TAB_SEL).nth(t).innerText({ timeout: 1_500 })).trim() || name; } catch {}
    tabNames.push(name);
  }
  const tabsToVisit = tabNames.slice(0, 2);
  console.log(`    🗂  Detail tabs (visiting ${tabsToVisit.length}/${tabCount}): ${tabsToVisit.join(" | ")}`);

  for (let t = 0; t < tabsToVisit.length; t++) {
    const tabName = tabsToVisit[t];
    const tab = page.locator(TAB_SEL).nth(t);
    if (!await tab.isVisible().catch(() => false)) continue;

    console.log(`\n      📑 Detail tab: "${tabName}"`);
    try {
      await tab.click({ force: true });
      try { await page.waitForFunction(() => { const p=document.querySelector("div#pause") as HTMLElement|null; if(!p) return true; const ps=window.getComputedStyle(p); return ps.display==="none"||ps.opacity==="0"||p.offsetHeight===0; }, { timeout:15_000, polling:300 }); } catch {}
      await page.waitForTimeout(1_500);

      if (await isNoDataState(page)) {
        await handleNoDataWithDateChange(page, `${context} > ${tabName}`);
      }

      await captureKPIWidgets(page);
      await exploreShowByDropdown(page, `${context} > ${tabName}`);

      if (await widgetHasData(page)) {
        await drillPatientCardGantt(page, `${context} > ${tabName}`);
        // Drill at most 2 rows; maxDepth = depth+2 ensures we stop recursing
        await drillRowArrows(page, `${context} > ${tabName}`, depth, depth + 2);
      }
    } catch (err) {
      console.warn(`      ⚠ Detail tab "${tabName}": ${(err as Error).message}`);
    }
  }
}

// ════════════════════════════════════════════════════════════
// ROW ARROW DRILLDOWN
//
// KEY FIX: detect navigation by PAGE TITLE CHANGE not back arrow.
// The back arrow exists on ALL inner dashboard pages.
// Title changes when we go from "Patient Mastering Monitor"
// to a detail page like "PM- Patient Details".
// ════════════════════════════════════════════════════════════

// ════════════════════════════════════════════════════════════
// FAST WAIT HELPERS — used inside drillRowArrows only
//
// waitForDashboardLoad costs 35s+ per call (3s MIN + 5s spinner-wait +
// 25s content-selector). These helpers replace it for drill-page waits
// where we know exactly what we're waiting for.
// ════════════════════════════════════════════════════════════

/** Wait for spinner only — networkidle removed (hangs on DPM continuous polling). */
async function fastPageWait(page: Page, label = ""): Promise<void> {
  try { await page.waitForFunction(() => { const p = document.querySelector("div#pause") as HTMLElement|null; if(!p) return true; const ps=window.getComputedStyle(p); return ps.display==="none"||ps.opacity==="0"||p.offsetHeight===0; }, { timeout: 20_000, polling: 300 }); } catch {}
  await page.waitForTimeout(1_500);
  console.log(`  ✅ [${label}] fastPageWait done`);
}

/** After clicking back, wait for spinner + table arrows in DOM (ignoring aria-hidden). */
async function fastAfterBackWait(page: Page): Promise<void> {
  // 1. Spinner gone
  try {
    await page.waitForFunction(
      () => {
        const p = document.querySelector("div#pause") as HTMLElement | null;
        if (!p) return true;
        const ps = window.getComputedStyle(p);
        return ps.display === "none" || ps.opacity === "0" || p.offsetHeight === 0;
      },
      { timeout: 15_000, polling: 300 }
    );
  } catch {}
  // 2. Wait for table arrows using querySelectorAll (ignores aria-hidden unlike waitForSelector)
  //    OR chart arrows OR ag-grid rows — whichever appears first
  try {
    await page.waitForFunction(
      () =>
        document.querySelectorAll('mat-icon[data-mat-icon-name="greater_than"]').length > 0 ||
        document.querySelectorAll("g.rangeArrow").length > 0 ||
        document.querySelectorAll(".ag-row").length > 0 ||
        document.querySelectorAll("div.ag-cell-value").length > 0,
      { timeout: 15_000, polling: 300 }
    );
  } catch { /* page may not have any of these — fine */ }
  await page.waitForTimeout(300);
}

export async function drillRowArrows(
  page: Page,
  context: string,
  depth = 0,
  maxDepth = 4
): Promise<void> {
  if (depth >= maxDepth) return;

  if (!await widgetHasData(page)) {
    console.log(`  ℹ No data — skipping row arrows`);
    return;
  }

  // querySelectorAll — never waitForSelector/locator on aria-hidden elements
  const AC = await page.evaluate(() => ({
    t: document.querySelectorAll('mat-icon[data-mat-icon-name="greater_than"]').length,
    c: document.querySelectorAll("g.rangeArrow").length,
    l: document.querySelectorAll("text.rangeLabel").length,
  })).catch(() => ({ t: 0, c: 0, l: 0 }));
  const isTableContext = AC.t > 0;
  const isChartContext = AC.l > 0;
  const count = AC.t + AC.c + AC.l;
  if (count === 0) return;
  console.log(`  ${"  ".repeat(depth)}🔽 table:${AC.t} chart:${AC.c} label:${AC.l}`);

  let indicesToDrill: number[];

  if (isChartContext) {
    const n = AC.l; if (!n) return;
    const pool = Array.from({ length: n }, (_, i) => i);
    for (let s = n-1; s > 0; s--) { const r = Math.floor(Math.random()*(s+1)); [pool[s],pool[r]]=[pool[r],pool[s]]; }
    indicesToDrill = pool.slice(0, Math.min(2,n)).sort((a,b)=>a-b);
    console.log(`  ${"  ".repeat(depth)}  ℹ Chart — ${indicesToDrill.join(",")} of ${n}`);
  } else if (isTableContext && AC.t > 2) {
    const n = AC.t;
    const i1 = Math.floor(Math.random()*n); let i2 = Math.floor(Math.random()*n);
    while (i2===i1) i2 = Math.floor(Math.random()*n);
    indicesToDrill = [Math.min(i1,i2), Math.max(i1,i2)];
    console.log(`  ${"  ".repeat(depth)}  ℹ Table — ${indicesToDrill.join(",")} of ${n}`);
  } else {
    const n = isTableContext ? AC.t : isChartContext ? AC.l : AC.c;
    indicesToDrill = Array.from({ length: n }, (_, i) => i);
  }

  for (const i of indicesToDrill) {
    // Get label via querySelectorAll — no locator on aria-hidden
    let rowLabel = `Row_${i + 1}`;
    try {
      rowLabel = await page.evaluate((a: { i: number; t: boolean; c: boolean }) => {
        if (a.c) { const e = document.querySelectorAll("text.rangeLabel")[a.i] as SVGTextElement | null; return (e?.textContent || "").trim() || `Row_${a.i+1}`; }
        if (a.t) { const e = document.querySelectorAll("div.song-name span[applongpress]")[a.i] as HTMLElement | null; return (e?.textContent || "").trim() || `Row_${a.i+1}`; }
        return `Row_${a.i+1}`;
      }, { i, t: isTableContext, c: isChartContext });
    } catch {}

    const urlBefore = page.url();
    const titleBefore = await getPageTitle(page);
    const drillLabel = `${context} > ${rowLabel}`;
    setContext({ tab: drillLabel });
    console.log(`  ${"  ".repeat(depth)}  ➡ [${i}] "${rowLabel}"`);

    try {
      // All resolution inside page.evaluate — zero Playwright locator on aria-hidden.
      // TABLE: span[applongpress] = confirmed DU ID element.
      //   scrollIntoView first — ag-grid virtualises rows, off-screen = zero bbox.
      // CHART: rect.rangeMouseoverRect coordinate click.
      const cc = await page.evaluate((a: { i: number; t: boolean; c: boolean }) => {
        if (a.t) {
          const e = document.querySelectorAll("div.song-name span[applongpress]")[a.i] as HTMLElement | null;
          if (!e) return null;
          e.scrollIntoView({ block: "center", behavior: "instant" });
          const b = e.getBoundingClientRect();
          if (b.width === 0 || b.height === 0) return null;
          return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
        }
        if (a.c) {
          // Click text.rangeLabel directly — user confirmed this is the correct element
          const e = document.querySelectorAll("text.rangeLabel")[a.i] as SVGTextElement | null;
          if (!e) return null;
          const b = e.getBoundingClientRect();
          if (b.width === 0 && b.height === 0) return null;
          return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
        }
        const e = document.querySelectorAll("g.rangeArrow")[a.i] as SVGElement | null;
        if (!e) return null;
        const b = e.getBoundingClientRect();
        if (b.width === 0 && b.height === 0) return null;
        return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
      }, { i, t: isTableContext, c: isChartContext }).catch(() => null);

      if (!cc) { console.warn(`    ⚠ [${i}] no bbox — skip`); continue; }

      await page.waitForTimeout(300);
      await page.mouse.move(cc.x, cc.y);
      await page.waitForTimeout(80);
      await page.mouse.click(cc.x, cc.y);

      try { await page.waitForURL(u => u.toString() !== urlBefore, { timeout: 8_000 }); }
      catch { await page.waitForTimeout(2_500); }

      const urlAfter = page.url(), titleAfter = await getPageTitle(page);
      const navigated = urlAfter !== urlBefore || titleAfter.trim() !== titleBefore.trim();
      console.log(`    ℹ ${navigated ? "NAV" : "no nav"} | "${titleBefore}" → "${titleAfter}"`);

      if (!navigated) {
        console.warn(`    ⚠ retry [${i}]`);
        const cc2 = await page.evaluate((a: { i: number; t: boolean; c: boolean }) => {
          if (a.t) { const e = document.querySelectorAll("div.song-name span[applongpress]")[a.i] as HTMLElement | null; if (!e) return null; e.scrollIntoView({ block: "center", behavior: "instant" }); const b = e.getBoundingClientRect(); return b.width > 0 ? { x: b.left+b.width/2, y: b.top+b.height/2 } : null; }
          if (a.c) { const e = document.querySelectorAll("text.rangeLabel")[a.i] as SVGTextElement | null; if (!e) return null; const g = e.closest("g.rangeGroupHbarChartDiv") as SVGGElement | null; const r = g?.querySelector("rect.rangeMouseoverRect") as SVGRectElement | null; const b = (r||e).getBoundingClientRect(); return b.width > 0 ? { x: b.left+b.width/2, y: b.top+b.height/2 } : null; }
          return null;
        }, { i, t: isTableContext, c: isChartContext }).catch(() => null);
        if (cc2) { await page.mouse.move(cc2.x, cc2.y); await page.waitForTimeout(150); await page.mouse.click(cc2.x, cc2.y); }
        await page.waitForTimeout(3_000);
        if (page.url() === urlBefore && (await getPageTitle(page)).trim() === titleBefore.trim()) { console.warn(`    ⚠ failed`); continue; }
        console.log(`    ✅ nav on retry`);
      }

      console.log(`    ✅ "${titleBefore}" → "${await getPageTitle(page)}"`);
      await fastPageWait(page, drillLabel);
      await captureKPIWidgets(page);
      await navigateDetailPageTabs(page, drillLabel);
      // DVM: if we're on Record Details, click the "Status" link to reach S3
      await drillDataValidationMonitor(page, drillLabel);
      await drillRowArrows(page, drillLabel, depth + 1, maxDepth);
      await clickBackArrow(page, drillLabel);
      await fastAfterBackWait(page);

    } catch (err) {
      console.warn(`  ⚠ Row ${i} "${rowLabel}": ${(err as Error).message}`);
    }
  }
}


// ════════════════════════════════════════════════════════════
// PATIENT MASTERING MONITOR — Screen1(chart)→Screen2(table)→Screen3(detail)
// Confirmed DOM: div.song-name > span[applongpress] = DU ID clickable text
// ag-grid virtualises rows → scrollIntoView inside evaluate before getBBox
// ════════════════════════════════════════════════════════════
async function drillPatientMasteringMonitor(page: Page, context: string): Promise<void> {
  if (!context.toLowerCase().includes("patient mastering")) return;
  const lc = await page.evaluate(() => document.querySelectorAll("text.rangeLabel").length).catch(() => 0);
  if (!lc) { console.log(`  ℹ PMM no labels`); return; }
  console.log(`  🩺 PMM ${lc} sources`);
  const pool = Array.from({ length: lc }, (_, i) => i);
  for (let s = lc-1; s > 0; s--) { const r = Math.floor(Math.random()*(s+1)); [pool[s],pool[r]]=[pool[r],pool[s]]; }
  const srcs = pool.slice(0, Math.min(2, lc)).sort((a,b)=>a-b);
  for (const si of srcs) {
    const sc = await page.evaluate((idx: number) => {
      const e = document.querySelectorAll("text.rangeLabel")[idx] as SVGTextElement | null;
      if (!e) return null;
      const g = e.closest("g.rangeGroupHbarChartDiv") as SVGGElement | null;
      const r = g?.querySelector("rect.rangeMouseoverRect") as SVGRectElement | null;
      const b = (r||e).getBoundingClientRect();
      if (b.width===0 && b.height===0) return null;
      return { label:(e.textContent||"").trim()||`Src_${idx+1}`, x:b.left+b.width/2, y:b.top+b.height/2 };
    }, si).catch(() => null);
    if (!sc) { console.warn(`  ⚠ PMM src ${si}`); continue; }
    const u1 = page.url();
    setContext({ tab:`${context}>PMM[${sc.label}]` });
    console.log(`
  🩺 PMM [${si}] click "${sc.label}"`);
    await page.mouse.move(sc.x, sc.y); await page.waitForTimeout(120); await page.mouse.click(sc.x, sc.y);
    try { await page.waitForURL(u=>u.toString()!==u1, {timeout:8_000}); } catch { await page.waitForTimeout(2_500); }
    if (page.url()===u1) { console.warn(`  ⚠ PMM no nav S2`); continue; }
    console.log(`  ✅ PMM S2:"${await getPageTitle(page)}"`);
    await fastPageWait(page, "PMM-S2"); await captureKPIWidgets(page);
    await pmmDrillS2(page, context, sc.label);
    await clickBackArrow(page, `PMM-S2->S1[${sc.label}]`);
    try { await page.waitForFunction(()=>document.querySelectorAll("text.rangeLabel").length>0,{timeout:15_000,polling:300}); } catch {}
    await page.waitForTimeout(500);
    console.log(`  ✅ PMM back S1`);
  }
  console.log(`  ✅ PMM done`);
}

async function pmmDrillS2(page: Page, context: string, src: string): Promise<void> {
  await page.waitForTimeout(600);
  const n = await page.evaluate(()=>document.querySelectorAll("div.song-name span[applongpress]").length).catch(()=>0);
  console.log(`    🩺 PMM S2 ${n} rows`);
  if (!n) { console.warn(`    ⚠ PMM S2 none`); return; }
  const pool = Array.from({length:n},(_,i)=>i);
  for (let s=n-1;s>0;s--){const r=Math.floor(Math.random()*(s+1));[pool[s],pool[r]]=[pool[r],pool[s]];}
  const rows = pool.slice(0,Math.min(2,n)).sort((a,b)=>a-b);
  console.log(`    🩺 rows:[${rows}]`);
  for (const ri of rows) {
    let coords = await page.evaluate((i:number) => {
      const e = document.querySelectorAll("div.song-name span[applongpress]")[i] as HTMLElement|null;
      if (!e) return null;
      e.scrollIntoView({block:"center",behavior:"instant"});
      const b = e.getBoundingClientRect();
      if (b.width===0||b.height===0) return null;
      return { label:(e.textContent||"").trim()||`R_${i+1}`, x:b.left+b.width/2, y:b.top+b.height/2 };
    }, ri).catch(()=>null);
    if (!coords) {
      await page.waitForTimeout(500);
      coords = await page.evaluate((i:number) => {
        const e = document.querySelectorAll("div.song-name span[applongpress]")[i] as HTMLElement|null;
        if (!e) return null;
        e.scrollIntoView({block:"center",behavior:"instant"});
        const b = e.getBoundingClientRect();
        if (b.width===0||b.height===0) return null;
        return { label:(e.textContent||"").trim()||`R_${i+1}`, x:b.left+b.width/2, y:b.top+b.height/2 };
      }, ri).catch(()=>null);
    }
    if (!coords) { console.warn(`    ⚠ row ${ri} zero bbox`); continue; }
    const ub=page.url(), tb=await getPageTitle(page);
    setContext({tab:`${context}>PMM[${src}]>${coords.label}`});
    console.log(`    🩺 [${ri}] "${coords.label}" @(${Math.round(coords.x)},${Math.round(coords.y)})`);
    await page.waitForTimeout(300);
    await page.mouse.move(coords.x,coords.y); await page.waitForTimeout(80); await page.mouse.click(coords.x,coords.y);
    try{await page.waitForURL(u=>u.toString()!==ub,{timeout:8_000});}catch{await page.waitForTimeout(2_500);}
    const nav=page.url()!==ub||(await getPageTitle(page)).trim()!==tb.trim();
    if(!nav){
      console.warn(`    ⚠ row ${ri} retry`);
      await page.mouse.move(coords.x,coords.y);await page.waitForTimeout(150);await page.mouse.click(coords.x,coords.y);
      await page.waitForTimeout(3_000);
      if(page.url()===ub&&(await getPageTitle(page)).trim()===tb.trim()){console.warn(`    ⚠ failed`);continue;}
    }
    console.log(`    ✅ S3:"${await getPageTitle(page)}"`);
    await fastPageWait(page,"PMM-S3"); await captureKPIWidgets(page);
    // S3 reached and captured — signal the outer loop to proceed to the next dashboard
    // instead of navigating back S3 → S2 → S1 (user requirement).
    console.log(`    ✅ PMM S3 captured — throwing ProceedToNextDashboard`);
    throw new ProceedToNextDashboard();
  }
}

// ════════════════════════════════════════════════════════════
// PATIENT AWAITING THERAPY — PIPELINE NODE DRILLDOWN
//
// The "Patient Awaiting Therapy" dashboard shows circular SVG nodes
// (e.g. HUB, ENROLL, BENEFIT INVESTIGATION) with patient counts.
// User flow:
//   1. Click a node circle that has a count > 0
//   2. Page navigates to a Patient List
//   3. From Patient List, randomly drill 2 patients (greater_than arrows)
//   4. Each patient → Patient Card → navigate tabs → back
//   5. Back from Patient List → back to pipeline view
// ════════════════════════════════════════════════════════════

async function drillPatientPipeline(page: Page, context: string): Promise<void> {
  // Only applies to Patient Awaiting Therapy dashboards
  const ctx = context.toLowerCase();
  if (!ctx.includes("patient awaiting therapy") && !ctx.includes("patient awaiting")) return;

  // ── Confirmed DOM structure (from DevTools screenshots) ──────────────────
  //   Each pipeline node is a:
  //     g.treeGroupnetworkChartDiv
  //       circle.treeCircle          ← click this
  //       text.treeLabel             ← stage name (HUB, ENROLL, etc.)
  //       text.patientLevelLabelBottom / text.patientLevelLabelTop  ← count
  //
  //   After clicking circle.treeCircle, a CDK tooltip pops up:
  //     div#IdOfNetworkChartTooltip.pending_patient_tooltip
  //       a[name="Patients"][style*="cursor: pointer"]  ← click this to navigate
  // ─────────────────────────────────────────────────────────────────────────

  const NODE_GROUP_SEL   = "g.treeGroupnetworkChartDiv";
  const NODE_CIRCLE_SEL  = "circle.treeCircle";
  const TOOLTIP_SEL      = "div#IdOfNetworkChartTooltip";
  const PATIENTS_LINK    = 'a[name="Patients"]';

  console.log(`  🔵 Patient pipeline — scanning nodes`);

  // Find all node groups and filter to those with count > 0
  let nodeGroupCount = 0;
  try {
    await page.waitForSelector(NODE_GROUP_SEL, { timeout: 5_000 });
    nodeGroupCount = await page.locator(NODE_GROUP_SEL).count();
  } catch {
    console.log(`  ℹ No pipeline node groups found — skipping`);
    return;
  }

  // Collect indices of nodes that have a patient count > 0
  const nodesWithData: number[] = [];
  for (let n = 0; n < nodeGroupCount; n++) {
    const group = page.locator(NODE_GROUP_SEL).nth(n);
    const hasCount = await group.evaluate((el: Element) => {
      // Check patientLevelLabelBottom and patientLevelLabelTop for count > 0
      const labels = el.querySelectorAll(
        "text.patientLevelLabelBottom, text.patientLevelLabelTop, text.treeLabel"
      );
      for (const lbl of Array.from(labels)) {
        const v = parseInt((lbl.textContent || "").trim(), 10);
        if (!isNaN(v) && v > 0) return true;
      }
      // Also check any text element child directly
      const texts = el.querySelectorAll("text");
      for (const t of Array.from(texts)) {
        const v = parseInt((t.textContent || "").trim(), 10);
        if (!isNaN(v) && v > 0) return true;
      }
      return false;
    }).catch(() => false);

    if (hasCount) {
      const label = await group.locator("text.treeLabel").innerText({ timeout: 500 }).catch(() => `Node_${n}`);
      console.log(`    ✅ Node ${n} "${label.trim()}" has patients`);
      nodesWithData.push(n);
    }
  }

  if (nodesWithData.length === 0) {
    console.log(`  ℹ No pipeline nodes with patient count > 0`);
    return;
  }

  // Pick up to 2 nodes to drill
  const toDrill = nodesWithData.slice(0, 2);
  console.log(`  🔵 Drilling ${toDrill.length} pipeline node(s)`);

  for (const nodeIdx of toDrill) {
    const urlBefore   = page.url();
    const titleBefore = await getPageTitle(page);

    try {
      const nodeInfo = await page.evaluate((args:{groupSel:string;idx:number}) => {
        const group = document.querySelectorAll(args.groupSel)[args.idx] as SVGGElement|null;
        if (!group) return null;
        const label = (group.querySelector("text.treeLabel")?.textContent||"").trim()||`Node_${args.idx+1}`;
        group.scrollIntoView({ block:"center", behavior:"instant" });
        const circle = group.querySelector("circle.treeCircle") as SVGCircleElement|null;
        if (!circle) return { label, x:null as number|null, y:null as number|null };
        const b = circle.getBoundingClientRect();
        if (b.width===0&&b.height===0) return { label, x:null as number|null, y:null as number|null };
        return { label, x:b.left+b.width/2, y:b.top+b.height/2 };
      }, { groupSel:NODE_GROUP_SEL, idx:nodeIdx }).catch(()=>null);
      if (!nodeInfo) { console.warn(`  ⚠ Node ${nodeIdx} not found`); continue; }
      const label = nodeInfo.label;
      console.log(`  🔵 Clicking node: "${label.trim()}"`);
      if (nodeInfo.x===null||nodeInfo.y===null) { console.warn(`  ⚠ bbox zero`); continue; }
      await page.mouse.move(nodeInfo.x, nodeInfo.y); await page.waitForTimeout(120);
      await page.mouse.click(nodeInfo.x, nodeInfo.y);

      // Wait for the CDK tooltip popup to appear
      await page.waitForTimeout(800);
      const tooltipVisible = await page.locator(TOOLTIP_SEL).isVisible({ timeout: 4_000 }).catch(() => false);

      if (!tooltipVisible) {
        console.log(`  ℹ Tooltip did not appear for node "${label.trim()}" — skipping`);
        // Dismiss any partial overlay
        await page.keyboard.press("Escape").catch(() => {});
        continue;
      }

      console.log(`  ✅ Tooltip appeared — clicking Patients link`);

      // Click the "Patients" link inside the tooltip
      const patientsLink = page.locator(PATIENTS_LINK).first();
      if (!await patientsLink.isVisible({ timeout: 3_000 }).catch(() => false)) {
        console.warn(`  ⚠ Patients link not visible in tooltip`);
        await page.keyboard.press("Escape").catch(() => {});
        continue;
      }

      await patientsLink.click({ force: true });

      // Wait for navigation to Patient List
      try {
        await page.waitForURL((url) => url.toString() !== urlBefore, { timeout: 8_000 });
      } catch {
        await page.waitForTimeout(3_000);
      }

      const urlAfter   = page.url();
      const titleAfter = await getPageTitle(page);
      const navigated  = urlAfter !== urlBefore || titleAfter.trim() !== titleBefore.trim();

      if (!navigated) {
        console.log(`  ℹ Node "${label.trim()}" — no navigation after Patients click`);
        await page.keyboard.press("Escape").catch(() => {});
        continue;
      }

      console.log(`  ✅ Navigated to: "${titleAfter}"`);
      await waitForDashboardLoad(page, `pipeline:${label.trim()}`);
      await captureKPIWidgets(page);

      // Drill 2 random patients from the Patient List
      await drillRowArrows(page, `${context} > PipelineNode[${label.trim()}]`, 0, 3);

      // Navigate back to pipeline
      await clickBackArrow(page, `pipeline:${label.trim()}`);
      await waitForDashboardLoad(page, "after-pipeline-back");

    } catch (err) {
      console.warn(`  ⚠ Pipeline node ${nodeIdx}: ${(err as Error).message}`);
      await clickBackArrow(page, "pipeline-err").catch(() => {});
      await waitForDashboardLoad(page, "after-pipeline-err").catch(() => {});
    }
  }
}

// ════════════════════════════════════════════════════════════
// AG-GRID DRILLDOWN
// ════════════════════════════════════════════════════════════

// ════════════════════════════════════════════════════════════
// AG-GRID / DUC-TABLE EXPAND + DBLCLICK
//
// Fires on ANY dashboard whose DOM contains [data-mat-icon-name="gridload_circle"].
// The old static name-match (shouldExpand) missed DEM variants and other
// dashboards that share the same icon. History tabs are still blocked because
// DPM/DEM History pages don't support dblclick-to-detail navigation.
//
// TIMING FIX (from HAR analysis):
//   The gridload_circle icon appears in the DOM immediately on page load, but
//   get-execution-details API calls take 570ms–14 738ms to populate the cells.
//   The old code waited 1s then clicked — always before any cell had data.
//   Fix: waitForFunction polls div.cell.enabled for a positive integer value
//   (timeout 150s) BEFORE firing the expand click.
// ════════════════════════════════════════════════════════════

export async function drillAgGrid(page: Page, context: string): Promise<void> {
  const ctx = context.toLowerCase();
  const isHistory = ctx.includes("history");

  // DOM-based gate: one-shot check for non-DPM dashboards (IR, etc.).
  // Waiting here caused 15s hangs per ShowBy option on non-DPM tabs.
  // For DPM/DEM only: wait up to 15s since icon can briefly disappear after brand filter.
  const hasIconNow = await page.evaluate(
    () => !!document.querySelector('[data-mat-icon-name="gridload_circle"]')
  ).catch(() => false);

  let hasIcon = hasIconNow;
  if (!hasIconNow && isDpmOrDem(context)) {
    console.log(`  ⏳ DPM/DEM: waiting for gridload_circle icon...`);
    hasIcon = await page.waitForFunction(
      () => !!document.querySelector('[data-mat-icon-name="gridload_circle"]'),
      { timeout: 15_000, polling: 500 }
    ).then(() => true).catch(() => false);
  }

  if (!hasIcon) {
    console.log(`  ℹ gridload_circle not in DOM — skipping for "${context}"`);
    return;
  }
  console.log(`  ✅ gridload_circle icon found`);

  if (!await widgetHasData(page)) { console.log(`  ℹ No data — skipping`); return; }

  // ── clickExpandAll: waits for CELL DATA first, then fires the icon click ──
  const clickExpandAll = async (): Promise<boolean> => {
    // The icon is already confirmed in DOM above; wait for it to be stable.
    const exists = await page.evaluate(() => !!document.querySelector('[data-mat-icon-name="gridload_circle"]')).catch(() => false);
    if (!exists) {
      try { await page.waitForFunction(() => !!document.querySelector('[data-mat-icon-name="gridload_circle"]'), { timeout: 10_000, polling: 500 }); }
      catch { console.warn(`  ⚠ gridload_circle disappeared — skipping expand`); return false; }
    }

    // ── PRE-EXPAND WAIT ───────────────────────────────────────────────────
    // We wait for div.cell.enabled to be visible — these exist in the COLLAPSED
    // state as soon as get-execution-details API responses arrive and render.
    //
    // We do NOT wait for cursor:pointer here — that inner div only appears
    // AFTER the expand icon is clicked (post-expand expanded rows). Using it
    // as a pre-expand gate was causing a 150-second deadlock every run.
    // DPM/DEM only — wait for div.cell.enabled (their heatmap cell class).
    // Non-DPM dashboards (IR, etc.) use different CSS → skip to avoid 30s hang.
    if (isDpmOrDem(context)) {
      console.log(`  ⏳ Waiting for heatmap cells to populate before expand...`);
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
          { timeout: 30_000, polling: 500 }
        );
        console.log(`  ✅ Heatmap cells populated — clicking expand`);
      } catch {
        console.warn(`  ⚠ Heatmap cells timeout — attempting expand anyway`);
      }
    } else {
      await page.waitForTimeout(500); // brief settle for non-DPM (IR, etc.)
    }
    // ─────────────────────────────────────────────────────────────────────

    console.log(`  🔲 Clicking expand icon`);
    const positions = await page.evaluate((): Array<{x:number;y:number}> => {
      const icons = Array.from(document.querySelectorAll('[data-mat-icon-name="gridload_circle"]'));
      const seen = new Set<Element>(); const results: Array<{x:number;y:number}> = [];
      for (const raw of icons) {
        if (seen.has(raw)) continue; seen.add(raw);
        const icon = raw as HTMLElement;
        icon.click();
        icon.dispatchEvent(new MouseEvent('mousedown', { bubbles:true, cancelable:true, view:window }));
        icon.dispatchEvent(new MouseEvent('mouseup',   { bubbles:true, cancelable:true, view:window }));
        icon.dispatchEvent(new MouseEvent('click',     { bubbles:true, cancelable:true, view:window }));
        let b = icon.getBoundingClientRect();
        if (b.width===0) { const svg=icon.querySelector('svg'); if(svg) b=svg.getBoundingClientRect(); }
        if (b.width===0 && icon.parentElement) b=icon.parentElement.getBoundingClientRect();
        if (b.width>0 && b.height>0) results.push({ x:b.left+b.width/2, y:b.top+b.height/2 });
      }
      return results;
    }).catch(() => [] as Array<{x:number;y:number}>);
    await page.waitForTimeout(200);
    for (const pos of positions) { await page.mouse.move(pos.x,pos.y); await page.waitForTimeout(100); await page.mouse.click(pos.x,pos.y); await page.waitForTimeout(500); }
    // Post-expand confirmation: cursor:pointer inner divs now appear (they didn't
    // exist before expand). Wait for them to confirm the grid has opened.
    try {
      await page.waitForFunction(() => {
        const inner = Array.from(document.querySelectorAll<HTMLElement>(
          'div.cell.enabled div.content div.content[style*="cursor: pointer"]'
        ));
        const visible = inner.filter(el => {
          const b = el.getBoundingClientRect();
          return b.width > 0 && b.height > 0;
        });
        return visible.length >= 5;
      }, { timeout: 20_000, polling: 500 });
      console.log(`  ✅ Heatmap expanded — leaf cells with cursor:pointer visible`);
    } catch { console.warn(`  ⚠ Post-expand wait timeout — continuing`); }
    await page.waitForTimeout(500);
    return true;
  };

  // ── dblclickOneCell ─────────────────────────────────────────────────────
  // Returns { navigated: true,  usedIdx: N }  — success, captured S2
  //         { navigated: false, usedIdx: N }  — cell found but no navigation
  //         { navigated: false, usedIdx: -1 } — no candidate cells at all
  //
  // TWO-PHASE approach:
  //   Phase 1 — collect valid GREEN cell INDICES only (no coordinate capture).
  //             Cells without status-content are EXCLUDED (not included).
  //   Phase 2 — pick one index, scroll to it fresh, capture CURRENT coordinates.
  // This avoids the stale-coordinates bug where scrollIntoView during the
  // forEach loop leaves the viewport scrolled to the LAST processed cell, not
  // to the cell we actually want to click.
  const dblclickOneCell = async (skipIndices: number[]): Promise<{navigated: boolean; usedIdx: number}> => {
    // Phase 1: collect indices of green cells with values
    const validIndices = await page.evaluate((skip: number[]) => {
      const cells = Array.from(document.querySelectorAll(
        'div.cell.enabled div.content div.content[style*="cursor: pointer"]'
      ));
      const valid: number[] = [];
      cells.forEach((cell, i) => {
        if (skip.includes(i)) return;
        const parent = cell.closest('div.cell.enabled');
        // Must have visible bbox
        const b = (cell as HTMLElement).getBoundingClientRect();
        if (b.width === 0 || b.height === 0) return;
        // Must have numeric text > 0
        const text = (parent?.textContent || "").replace(/,/g, "").trim();
        if (!/^\d+$/.test(text) || parseInt(text, 10) <= 0) return;
        // Must have a status-content div — cells without one are group/header rows
        const statusDiv = parent?.querySelector('[class*="status-content"]') as HTMLElement | null;
        if (!statusDiv) return;   // ← EXCLUDE: no status indicator = not a leaf data cell
        // Must be GREEN (PROCESSED) — yellow MISSING cells have count > 0 but
        // navigate to "There is no data for this time period" on S2.
        const bg = window.getComputedStyle(statusDiv).backgroundColor;
        const m = bg.match(/rgb\((\d+),\s*(\d+),\s*(\d+)\)/);
        if (!m) return;
        const r = +m[1], g = +m[2], bv = +m[3];
        // Green: G dominant — e.g. rgb(58,201,124). Yellow: R≈G (e.g. rgb(255,200,0))
        if (g > 100 && g > r + 50 && g > bv + 10) valid.push(i);
      });
      return valid;
    }, skipIndices).catch(() => [] as number[]);

    if (!validIndices.length) {
      console.log(`  ℹ No green leaf cells found (${skipIndices.length} already tried)`);
      return {navigated: false, usedIdx: -1};
    }

    // Phase 2: pick one, scroll to it, get FRESH coordinates
    const pickIdx = validIndices[Math.floor(Math.random() * validIndices.length)];
    const pickPos = await page.evaluate((idx: number) => {
      const cells = Array.from(document.querySelectorAll(
        'div.cell.enabled div.content div.content[style*="cursor: pointer"]'
      )) as HTMLElement[];
      const cell = cells[idx];
      if (!cell) return null;
      cell.scrollIntoView({ block: 'center', behavior: 'instant' });
      const b = cell.getBoundingClientRect();
      return b.width > 0 ? {x: b.left + b.width / 2, y: b.top + b.height / 2} : null;
    }, pickIdx).catch(() => null);

    if (!pickPos) {
      console.warn(`    ⚠ Cell [${pickIdx+1}] bbox empty after scroll — skipping`);
      return {navigated: false, usedIdx: pickIdx};
    }

    const urlBefore = page.url(); const titleBefore = await getPageTitle(page);
    setContext({ tab: `${context} > DucCell[${pickIdx+1}]` });
    console.log(`    🖱 DblClick [${pickIdx+1}] @(${Math.round(pickPos.x)},${Math.round(pickPos.y)})`);
    await page.mouse.move(pickPos.x, pickPos.y);
    await page.waitForTimeout(300);
    await page.mouse.dblclick(pickPos.x, pickPos.y);
    console.log(`    🖱🖱 Double click fired`);
    // 6 s — navigable leaf cells respond within 5 s
    try { await page.waitForURL(u => u.toString() !== urlBefore, {timeout: 6_000}); }
    catch { await page.waitForTimeout(1_000); }
    const navigated = page.url() !== urlBefore || (await getPageTitle(page)).trim() !== titleBefore.trim();
    if (!navigated) {
      console.warn(`    ⚠ Cell [${pickIdx+1}] did not navigate (group row?) — trying another`);
      return {navigated: false, usedIdx: pickIdx};
    }
    // S2 confirmed — 1s for APIs to fire then return immediately.
    // No spinner wait, no back-navigation attempts (all fail on this SPA).
    // navigateModule will break out of the dashboard loop and the next
    // module's openModule() will navigate away from S2 via sidebar click.
    console.log(`    ✅ S2 reached: "${await getPageTitle(page)}" — APIs captured, returning`);
    await page.waitForTimeout(1_000);

    // ── DVM S3: only relevant when we're on DVM Record Details
    if (context.toLowerCase().includes("data validation monitor")) {
      await drillDvmS3FromS2(page, `${context} > DucCell[${pickIdx+1}]`);
    }

    return {navigated: true, usedIdx: pickIdx};
  };

  console.log(`\n  🔁 DPM/DEM: expand → ${isHistory ? "capture only (History)" : "dblclick"}`);
  if (!await clickExpandAll()) { throw new ProceedToNextDashboard(); }

  if (isHistory) {
    // History pages: expand makes all source-row APIs fire (captured by listener)
    // but no cell navigation is available — move straight to next dashboard.
    console.log(`  ✅ History expanded — APIs captured, moving to next dashboard`);
    await page.waitForTimeout(2_000);  // let expanded-row API calls complete
    throw new ProceedToNextDashboard();
  }

  // Live: try up to 5 different cells until one navigates to the detail page.
  // Group/aggregate rows (SP, Commercial, Biologics) have cursor:pointer and
  // numeric values but open a POPUP instead of navigating — they fail fast (6 s)
  // and we skip them to find a leaf row (Status, Dispense, Inventory, etc.).
  let visitedS2 = false;
  const triedIndices: number[] = [];
  for (let attempt = 1; attempt <= 5; attempt++) {
    const {navigated, usedIdx} = await dblclickOneCell(triedIndices);
    if (navigated) { visitedS2 = true; break; }
    if (usedIdx === -1) break;
    triedIndices.push(usedIdx);
    console.log(`  ℹ Attempt ${attempt}/5 failed (cell ${usedIdx}) — trying different cell`);
    await page.waitForTimeout(500);
  }

  // goto() inside dblclickOneCell already navigated away from S2.
  // Just throw the sentinel — navigateModule handles the next dashboard.
  if (visitedS2) {
    console.log(`  ✅ S2 done — proceeding to next dashboard`);
  }
  throw new ProceedToNextDashboard();
}


// ════════════════════════════════════════════════════════════
// OVERLAY / POPUP CLOSE HELPER
// Closes any open CDK overlay, modal, or popup.
// Returns true if something was successfully closed.
// ════════════════════════════════════════════════════════════
async function closeAnyOverlay(page: Page): Promise<boolean> {
  try {
    // Strategy 1: Pure JS click on close button (bypasses aria-hidden="true")
    // The control chart popup has: mat-icon.mat-dialog-close.close-icon with aria-hidden="true"
    // Playwright's .click() cannot interact with aria-hidden elements — must use page.evaluate.
    const jsClicked = await page.evaluate(() => {
      const selectors = [
        'mat-icon.mat-dialog-close',
        'mat-icon.close-icon',
        '.mat-dialog-close',
        'button[aria-label="Close"]',
      ];
      for (const sel of selectors) {
        const el = document.querySelector(sel) as HTMLElement | null;
        if (el && el.offsetHeight > 0) {
          el.click();
          el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
          // Also click parent in case event doesn't bubble
          if (el.parentElement) el.parentElement.click();
          return true;
        }
      }
      return false;
    }).catch(() => false);

    if (jsClicked) {
      await page.waitForTimeout(800);
      console.log(`  ✅ Overlay closed (JS click)`);
      return true;
    }

    // Strategy 2: click the CDK overlay backdrop (always present when a CDK dialog/panel is open)
    const backdrop = page.locator(".cdk-overlay-backdrop").first();
    if (await backdrop.isVisible({ timeout: 800 }).catch(() => false)) {
      const box = await backdrop.boundingBox();
      if (box) {
        // Click top-right quadrant of viewport — safely outside any popup content
        const viewport = page.viewportSize();
        const cx = viewport ? viewport.width  * 0.85 : box.x + box.width  * 0.85;
        const cy = viewport ? 150               : box.y + 50;
        await page.mouse.click(cx, cy);
        await page.waitForTimeout(400);
        // Verify it closed
        const stillOpen = await backdrop.isVisible({ timeout: 400 }).catch(() => false);
        if (!stillOpen) return true;
      }
    }

    // Strategy 3: Escape key
    await page.keyboard.press("Escape");
    await page.waitForTimeout(400);

    return true;
  } catch {
    return false;
  }
}

// ════════════════════════════════════════════════════════════
// SMOKE TEST MONITOR — treemap rect click
// DOM (Image 2): div#treeMapDiv > svg#svg_treeMapDiv > g > rect.treemap-rect
// After clicking rect → tooltip popup may appear → click expand if present
// Then click away to dismiss popup
// ════════════════════════════════════════════════════════════
async function drillSmokeTestTreemap(page: Page, context: string): Promise<void> {
  const ctx = context.toLowerCase();
  if (!ctx.includes("smoke test")) return;

  const TREEMAP_RECT    = "rect.treemap-rect";
  const TREEMAP_TOOLTIP = "div#tooltip_treeMapDiv";

  let rectCount = 0;
  try {
    await page.waitForSelector(TREEMAP_RECT, { timeout: 5_000 });
    rectCount = await page.locator(TREEMAP_RECT).count();
  } catch { return; }
  if (rectCount === 0) return;

  console.log(`  📊 Smoke Test treemap — ${rectCount} rect(s)`);

  for (let r = 0; r < Math.min(rectCount, 2); r++) {
    try {
      const rect = page.locator(TREEMAP_RECT).nth(r);
      if (!await rect.isVisible({ timeout: 1_000 }).catch(() => false)) continue;

      console.log(`    🖱 Clicking treemap rect ${r + 1}`);
      const box = await rect.boundingBox();
      if (box) {
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      } else {
        const h = await rect.elementHandle();
        if (h) await page.evaluate((el: any) =>
          el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window })), h as any);
      }
      await page.waitForTimeout(1_500);

      // Check for tooltip/popup
      const tooltipVisible = await page.locator(TREEMAP_TOOLTIP).isVisible({ timeout: 2_000 }).catch(() => false);
      if (tooltipVisible) {
        console.log(`    ✅ Treemap popup visible — reading then closing`);
        // Read any data inside the popup for logging
        await captureKPIWidgets(page);
        await page.waitForTimeout(500);
      }

      // Close the popup/overlay — multiple strategies in order:
      // 1. Click the CDK overlay backdrop directly (covers the whole screen when popup is open)
      // 2. Press Escape (works for most CDK dialogs)
      // 3. Click a specific close button inside the popup if present
      const closed = await closeAnyOverlay(page);
      if (!closed) {
        // Fallback: click well outside the popup area (top-right of content area)
        const viewport = page.viewportSize();
        if (viewport) {
          await page.mouse.click(viewport.width * 0.85, 150);
        }
        await page.waitForTimeout(300);
        await page.keyboard.press("Escape").catch(() => {});
      }
      await page.waitForTimeout(600);

      // Verify overlay is gone before continuing to next rect
      const stillBlocked = await page.locator(".cdk-overlay-backdrop").isVisible({ timeout: 500 }).catch(() => false);
      if (stillBlocked) {
        console.warn(`    ⚠ Overlay still visible after close attempt — pressing Escape`);
        await page.keyboard.press("Escape").catch(() => {});
        await page.waitForTimeout(500);
      }

    } catch (err) {
      console.warn(`    ⚠ Treemap rect ${r + 1}: ${(err as Error).message}`);
      // Always try to clear any stuck overlay before next iteration
      await page.keyboard.press("Escape").catch(() => {});
      await page.waitForTimeout(300);
    }
  }
}

// ════════════════════════════════════════════════════════════
// DEM SUMMARY — duc-tree file type items
// DOM (Image 4): duc-tree#data-load-status-tree
//   div.node.enabled > div.node-content > span.label-wrapper > span.label
// Click 2 random leaf items (Patient View, Status, Dispense, etc.)
// ════════════════════════════════════════════════════════════
async function drillDemSummaryTreeItems(page: Page, context: string): Promise<void> {
  const ctx = context.toLowerCase();
  // Only run on "Data Extract Monitor - Internal Only" and "DEM Summary".
  // Plain "Data Extract Monitor" (without "internal only") is excluded per key rules.
  if (!ctx.includes("dem summary") &&
      !(ctx.includes("data extract monitor") && ctx.includes("internal only"))) return;

  // Confirmed selector: span.label inside enabled duc-tree nodes
  const TREE_NODE_LABEL = 'duc-tree div.node.enabled span.label';

  let labelCount = 0;
  try {
    await page.waitForSelector(TREE_NODE_LABEL, { timeout: 5_000 });
    labelCount = await page.locator(TREE_NODE_LABEL).count();
  } catch { return; }
  if (labelCount === 0) return;

  console.log(`  🌳 DEM tree items: ${labelCount}`);

  // Skip root item (index 0 = "Sanofi"), pick 2 random from the rest
  const start = 1;
  const pool = Array.from({ length: Math.max(0, labelCount - start) }, (_, i) => i + start);
  const picks = pool.sort(() => Math.random() - 0.5).slice(0, 2);

  for (const idx of picks) {
    try {
      const labelEl = page.locator(TREE_NODE_LABEL).nth(idx);
      const text = (await labelEl.innerText({ timeout: 800 }).catch(() => "")).trim();
      if (!text) continue;

      console.log(`    🌳 Clicking tree item: "${text}"`);
      await labelEl.scrollIntoViewIfNeeded();
      const h = await labelEl.elementHandle();
      if (h) {
        await page.evaluate((el: any) =>
          el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window })), h as any);
      } else {
        await labelEl.click({ force: true });
      }
      await page.waitForTimeout(1_000);
      await captureKPIWidgets(page);
    } catch (err) {
      console.warn(`    ⚠ Tree item ${idx}: ${(err as Error).message}`);
    }
  }
}

// ════════════════════════════════════════════════════════════
// PATIENT CARD — gantt chart bar interaction
// DOM (Images 5-11):
//   General tab → Expand All (mat-icon[data-mat-icon-name="gridload_circle"])
//   Gantt bars: path.timeRect inside g.treeChartGroupganttChart
//   Click bar → Transaction Details popup (app-transaction-detail-popup)
//   Popup: a.accordion-toggle to expand sections (General/Prescriber/Status)
//   Close popup: click the X/close icon inside div.card_journey
// ════════════════════════════════════════════════════════════
async function drillPatientCardGantt(page: Page, context: string): Promise<void> {
  const ctx = context.toLowerCase();
  if (!ctx.includes("patient card")) return;

  const GANTT_EXPAND   = 'mat-icon[data-mat-icon-name="gridload_circle"]';
  const GANTT_BAR      = "path.timeRect";
  const POPUP_SEL      = "app-transaction-detail-popup";
  const POPUP_EXPAND   = "a.accordion-toggle";
  // Close button: the div with cursor:pointer at top of popup (Image 9)
  const POPUP_CLOSE    = 'div.card_journey div[style*="cursor: pointer"]';

  // First expand the patient journey gantt
  const expandBtn = page.locator(GANTT_EXPAND).first();
  if (await expandBtn.isVisible({ timeout: 5_000 }).catch(() => false)) {
    console.log(`  🔲 Patient Card — Expand All gantt`);
    const h = await expandBtn.elementHandle();
    if (h) {
      await page.evaluate((el: any) => (el as HTMLElement).click(), h as any);
    } else {
      await expandBtn.click({ force: true });
    }
    await page.waitForTimeout(2_500);
  }

  // Find gantt bars
  let barCount = 0;
  try {
    await page.waitForSelector(GANTT_BAR, { timeout: 6_000 });
    barCount = await page.locator(GANTT_BAR).count();
  } catch { return; }
  if (barCount === 0) {
    console.log(`  ℹ No gantt bars found on Patient Card`);
    return;
  }

  console.log(`  📊 Patient Card gantt: ${barCount} bar(s)`);

  // Click up to 2 bars
  for (let b = 0; b < Math.min(barCount, 2); b++) {
    try {
      const bar = page.locator(GANTT_BAR).nth(b);
      if (!await bar.isVisible({ timeout: 1_000 }).catch(() => false)) continue;

      const box = await bar.boundingBox();
      if (!box) continue;

      console.log(`    🖱 Clicking gantt bar ${b + 1}`);
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await page.waitForTimeout(1_500);

      // Check for Transaction Details popup
      const popupVisible = await page.locator(POPUP_SEL).isVisible({ timeout: 3_000 }).catch(() => false);
      if (!popupVisible) {
        console.log(`    ℹ No popup after bar ${b + 1}`);
        continue;
      }

      console.log(`    ✅ Transaction Details popup opened`);

      // Expand all accordion toggles inside popup (+ General, + Prescriber, + Status)
      const toggles = page.locator(POPUP_EXPAND);
      const toggleCount = await toggles.count().catch(() => 0);
      const togglesToExpand = Math.min(toggleCount, 2);
      console.log(`    📋 ${toggleCount} accordion section(s), expanding ${togglesToExpand}`);
      for (let t = 0; t < togglesToExpand; t++) {
        try {
          const toggle = toggles.nth(t);
          if (await toggle.isVisible({ timeout: 800 }).catch(() => false)) {
            const text = (await toggle.innerText({ timeout: 500 }).catch(() => "")).trim();
            console.log(`      ➕ Expanding: "${text}"`);
            await toggle.click({ force: true });
            await page.waitForTimeout(500);
          }
        } catch {}
      }

      await page.waitForTimeout(500);

      // Close the popup
      const closeBtn = page.locator(POPUP_CLOSE).first();
      if (await closeBtn.isVisible({ timeout: 1_500 }).catch(() => false)) {
        console.log(`    ✖ Closing popup`);
        await closeBtn.click({ force: true });
      } else {
        // Fallback: Escape
        await page.keyboard.press("Escape").catch(() => {});
      }
      await page.waitForTimeout(600);

    } catch (err) {
      console.warn(`    ⚠ Gantt bar ${b + 1}: ${(err as Error).message}`);
      await page.keyboard.press("Escape").catch(() => {});
    }
  }
}

// ════════════════════════════════════════════════════════════
// PAYMENT CALCULATOR — quarter/date filter change
// Flow: find the date chip → open dropdown → pick different option
//       → click Apply → click chip again to close
// ════════════════════════════════════════════════════════════
async function handlePaymentCalculatorFilter(page: Page): Promise<void> {
  const CHIP_SEL  = 'span.cdk-menu-trigger[role="button"]';
  const APPLY_BTN = 'button:has-text("Apply"), span:has-text("Apply")';

  // Find the date/quarter chip (contains "Q" pattern or date range)
  let chip: ReturnType<typeof page.locator> | null = null;
  try {
    const chips = page.locator(CHIP_SEL);
    const count = await chips.count();
    for (let i = 0; i < count; i++) {
      const text = (await chips.nth(i).innerText({ timeout: 500 }).catch(() => "")).trim();
      if (/Q[1-4]|quarter|\d{2}\/\d{2}/i.test(text)) {
        chip = chips.nth(i);
        console.log(`  📅 Payment Calc quarter chip: "${text}"`);
        break;
      }
    }
  } catch {}

  if (!chip) {
    console.log(`  ℹ No quarter chip found in Payment Calculator`);
    return;
  }

  try {
    // Open dropdown
    await chip.evaluate((el: Element) => (el as HTMLElement).click());
    await page.waitForTimeout(800);

    // Pick a different option
    const OPT_SEL = 'mat-option, div[role="option"], span.cdk-menu-item';
    const opts = page.locator(OPT_SEL);
    const optCount = await opts.count().catch(() => 0);
    if (optCount > 1) {
      const opt = opts.nth(1);
      const optText = (await opt.innerText({ timeout: 500 }).catch(() => "")).trim();
      console.log(`  📅 Selecting: "${optText}"`);
      await opt.click({ force: true });
      await page.waitForTimeout(400);
    }

    // Click Apply
    const applyBtn = page.locator(APPLY_BTN).first();
    if (await applyBtn.isVisible({ timeout: 2_000 }).catch(() => false)) {
      await applyBtn.click({ force: true });
      await page.waitForTimeout(400);
    }

    // Close dropdown — click chip again then Escape
    await chip.evaluate((el: Element) => (el as HTMLElement).click());
    await page.waitForTimeout(300);
    await page.keyboard.press("Escape").catch(() => {});
    await waitForDashboardLoad(page, "payment-calc-quarter");
  } catch (err) {
    console.warn(`  ⚠ Payment Calculator filter: ${(err as Error).message}`);
    await page.keyboard.press("Escape").catch(() => {});
  }
}

// duc-table cells
// For DEM Internal Only and DPM Live: Expand All fires first (drillAgGrid),
// then we dblclick the heatmap calendar cells (the coloured cells showing
// counts like 1,354 / 3,662 / 87,669) to navigate into detail pages.
// For all other dashboards: single click to navigate.
async function drillDucCells(page: Page, context: string): Promise<void> {
  if (!await widgetHasData(page)) return;

  const ctx        = context.toLowerCase();
  const isDEMorDPM = ctx.includes("data extract monitor") ||
                     ctx.includes("data processing monitor");

  // DEM Internal Only and DPM: drillAgGrid already handles expand + dblclick cycle.
  // Calling drillDucCells here would double-drill the same cells.
  if (isDEMorDPM) return;

  // Wait for duc-table heatmap to be fully loaded.
  // After Expand All fires, cells may still be rendering.
  // Extended timeout for DEM/DPM since they load slowly.
  const cellWaitMs = isDEMorDPM ? 20_000 : 5_000;

  let cellCount = 0;
  try {
    await page.waitForSelector(DUC_CELL_SEL, { timeout: cellWaitMs });
    // Poll until at least one cell has a real bounding box (not loading skeleton)
    await page.waitForFunction(() => {
      const cells = document.querySelectorAll(
        'div.cell.enabled div.content div.content[style*="cursor: pointer"]'
      );
      for (const c of Array.from(cells)) {
        const b = (c as HTMLElement).getBoundingClientRect();
        if (b.width > 0 && b.height > 0) return true;
      }
      return false;
    }, { timeout: cellWaitMs, polling: 500 });
    cellCount = await page.locator(DUC_CELL_SEL).count();
  } catch { return; }
  if (cellCount === 0) return;
  console.log(`  🔢 ${cellCount} duc-cells (${isDEMorDPM ? "dblclick" : "click"} mode)`);

  // Pick 2 random cells
  let ducIndicesToDrill: number[];
  if (cellCount > 2) {
    const di1 = Math.floor(Math.random() * cellCount);
    let di2   = Math.floor(Math.random() * cellCount);
    while (di2 === di1) di2 = Math.floor(Math.random() * cellCount);
    ducIndicesToDrill = [Math.min(di1, di2), Math.max(di1, di2)];
  } else {
    ducIndicesToDrill = Array.from({ length: cellCount }, (_, i) => i);
  }

  for (const c of ducIndicesToDrill) {
    const cells = page.locator(DUC_CELL_SEL);
    if (c >= await cells.count()) break;
    const cell = cells.nth(c);
    if (!await cell.isVisible().catch(() => false)) continue;

    const urlBefore   = page.url();
    const titleBefore = await getPageTitle(page);
    setContext({ tab: `${context} > DucCell[${c + 1}]` });
    console.log(`    🖱${isDEMorDPM ? "🖱" : ""} ${isDEMorDPM ? "Dbl" : ""}click duc-cell ${c + 1}`);

    try {
      await cell.scrollIntoViewIfNeeded();
      await page.waitForTimeout(200);

      const box = await cell.boundingBox();
      if (box && box.width > 0 && box.height > 0) {
        const cx = box.x + box.width  / 2;
        const cy = box.y + box.height / 2;
        await page.mouse.move(cx, cy);
        await page.waitForTimeout(80);
        if (isDEMorDPM) {
          // DEM/DPM heatmap cells need dblclick after Expand All
          await page.mouse.click(cx, cy);    // single click first for focus
          await page.waitForTimeout(120);
          await page.mouse.dblclick(cx, cy); // then dblclick to navigate
        } else {
          await page.mouse.click(cx, cy);
        }
      } else {
        // Fallback: JS events
        const handle = await cell.elementHandle();
        if (handle) {
          await page.evaluate((args: { el: any; dbl: boolean }) => {
            const fire = (evtName: string) =>
              args.el.dispatchEvent(new MouseEvent(evtName, { bubbles: true, cancelable: true, view: window }));
            fire("mousedown"); fire("mouseup"); fire("click");
            if (args.dbl) fire("dblclick");
          }, { el: handle, dbl: isDEMorDPM });
        } else {
          if (isDEMorDPM) await cell.dblclick({ force: true });
          else             await cell.click({ force: true });
        }
      }

      // DEM/DPM need generous wait — detail pages load slowly after dblclick
      const navWait = isDEMorDPM ? 15_000 : 3_000;
      try {
        await page.waitForURL((url) => url.toString() !== urlBefore, { timeout: navWait });
        // URL changed — now wait for the page to actually render content
        if (isDEMorDPM) await page.waitForTimeout(2_000);
      } catch {
        // URL didn't change within timeout — still check if title changed
        await page.waitForTimeout(isDEMorDPM ? 5_000 : 500);
      }

      const urlAfter   = page.url();
      const titleAfter = await getPageTitle(page);
      const navigated  = urlAfter !== urlBefore || titleAfter.trim() !== titleBefore.trim();

      if (navigated) {
        console.log(`    ✅ Duc-cell navigated: "${titleBefore}" → "${titleAfter}"`);
        await waitForDashboardLoad(page, `ducCell:${c + 1}`);
        await captureKPIWidgets(page);
        if (await widgetHasData(page)) {
          await drillRowArrows(page, `${context} > DucCell`);
        }
        await clickBackArrow(page, `ducCell:${c + 1}`);
        await page.waitForTimeout(2_000);
      } else {
        console.log(`    ℹ Duc-cell ${c + 1} — no navigation (display-only cell)`);
        await page.keyboard.press("Escape").catch(() => {});
        await page.waitForTimeout(300);
      }
    } catch (err) {
      console.warn(`    ⚠ Duc-cell ${c}: ${(err as Error).message}`);
    }
  }
}

// ════════════════════════════════════════════════════════════
// DVM S2 → S3 SELECTOR — inlined in each page.evaluate call below.
//
// Strategy 1 — span[applongpress] (standard DU table row ID cell).
//   BUG FIX: scrollIntoView before getBoundingClientRect so virtualised
//   ag-grid rows that are off-screen return a real bbox, not zeros.
// Strategy 2 — <a> tag near the > arrow (Angular router links).
// Strategy 3 — visible previousElementSibling of the arrow container.
// Strategy 4 — first visible non-arrow text cell in the row container.
//   Most reliable fallback for tables where none of the above match.
// ════════════════════════════════════════════════════════════

// ── drillDvmS3FromS2 ─────────────────────────────────────────────────────────
// Called from inside drillAgGrid.dblclickOneCell after landing on DVM S2.
// Does NOT throw ProceedToNextDashboard — it navigates to S3, captures KPIs,
// then clicks back to S2 so the outer drillAgGrid can still click back to S1.
async function drillDvmS3FromS2(page: Page, context: string): Promise<void> {
  console.log(`  📋 DVM S3 (from S2): looking for S3 link`);

  const info = await page.evaluate((): { x: number; y: number; label: string; strategy: number } | null => {
    // Strategy 1 — span[applongpress] with scrollIntoView
    for (const el of Array.from(document.querySelectorAll<HTMLElement>(
      "span[applongpress], div.song-name span[applongpress]"
    ))) {
      el.scrollIntoView({ block: "center", behavior: "instant" });
      const b = el.getBoundingClientRect();
      if (b.width > 0 && b.height > 0) {
        return { x: b.left + b.width / 2, y: b.top + b.height / 2, label: (el.textContent || "").trim(), strategy: 1 };
      }
    }
    const arrows = Array.from(document.querySelectorAll<HTMLElement>('mat-icon[data-mat-icon-name="greater_than"]'));
    // Strategy 2 — <a> tag in ancestor chain of each > arrow
    for (const arrow of arrows) {
      let node: Element | null = arrow;
      for (let i = 0; i < 6 && node; i++) {
        const link = node.querySelector<HTMLElement>("a:not([disabled])");
        if (link) {
          const b = link.getBoundingClientRect();
          if (b.width > 0 && b.height > 0 && (link.textContent || "").trim())
            return { x: b.left + b.width / 2, y: b.top + b.height / 2, label: (link.textContent || "").trim(), strategy: 2 };
        }
        node = node.parentElement;
      }
    }
    // Strategy 3 — visible previousElementSibling
    for (const arrow of arrows) {
      let container: Element | null = arrow.parentElement;
      for (let i = 0; i < 4 && container; i++) {
        let prev = container.previousElementSibling;
        while (prev) {
          const b = (prev as HTMLElement).getBoundingClientRect();
          const text = (prev.textContent || "").trim();
          if (b.width > 0 && b.height > 0 && text.length > 0 && text.length < 60)
            return { x: b.left + b.width / 2, y: b.top + b.height / 2, label: text, strategy: 3 };
          prev = prev.previousElementSibling;
        }
        container = container.parentElement;
      }
    }
    // Strategy 4 — first visible text cell in the row container of the > arrow
    for (const arrow of arrows) {
      let row: Element | null = arrow;
      for (let i = 0; i < 8 && row; i++) {
        const cls = ((row as HTMLElement).className || "").toLowerCase();
        if (cls.includes("song-list") || cls.includes("du-row") ||
            cls.includes("list-row") || cls.includes("ag-row") || row.tagName === "TR") break;
        row = row.parentElement;
      }
      if (!row || row === document.body) continue;
      for (const child of Array.from(row.querySelectorAll<HTMLElement>(
        "[class*='cell'],[class*='col'],[class*='name'],td,span,a,div"
      ))) {
        if (child.contains(arrow)) continue;
        if (child.querySelector('[data-mat-icon-name="greater_than"]')) continue;
        const b = child.getBoundingClientRect();
        if (b.width === 0 || b.height === 0) continue;
        const text = (child.textContent || "").trim();
        if (text.length > 0 && text.length < 80 && !/^>$/.test(text))
          return { x: b.left + b.width / 2, y: b.top + b.height / 2, label: text, strategy: 4 };
      }
    }
    return null;
  }).catch(() => null);

  if (!info) {
    console.log(`  ℹ DVM S3: no link found on S2 — skipping`);
    return;
  }

  const urlBefore   = page.url();
  const titleBefore = await getPageTitle(page);
  setContext({ tab: `${context} > DVM-S3[${info.label}]` });
  console.log(`  📋 DVM S3 click "${info.label}" (strategy ${info.strategy}) @(${Math.round(info.x)},${Math.round(info.y)})`);

  await page.mouse.move(info.x, info.y);
  await page.waitForTimeout(150);
  await page.mouse.click(info.x, info.y);

  try { await page.waitForURL(u => u.toString() !== urlBefore, { timeout: 8_000 }); }
  catch { await page.waitForTimeout(3_000); }

  const navigated = page.url() !== urlBefore || (await getPageTitle(page)).trim() !== titleBefore.trim();
  if (!navigated) {
    console.warn(`  ⚠ DVM S3 (from S2): no navigation — skipping`);
    return;
  }

  console.log(`  ✅ DVM S3: "${await getPageTitle(page)}"`);
  try { await page.waitForFunction(() => { const p=document.querySelector("div#pause") as HTMLElement|null; if(!p) return true; const ps=window.getComputedStyle(p); return ps.display==="none"||ps.opacity==="0"||p.offsetHeight===0; }, { timeout:25_000, polling:300 }); } catch {}
  await page.waitForTimeout(1_500);
  await captureKPIWidgets(page);

  // Navigate back to S2 so drillAgGrid can continue its own back-chain S2→S1
  console.log(`  ← DVM S3→S2 back`);
  await clickBackArrow(page, "DVM-S3->S2");
  try { await page.waitForFunction(() => { const p=document.querySelector("div#pause") as HTMLElement|null; if(!p) return true; const ps=window.getComputedStyle(p); return ps.display==="none"||ps.opacity==="0"||p.offsetHeight===0; }, { timeout:20_000, polling:300 }); } catch {}
  await page.waitForTimeout(1_000);
  console.log(`  ✅ DVM S3→S2 done`);
}

// ════════════════════════════════════════════════════════════
// DATA VALIDATION MONITOR — Record Details (S2) → S3 click
//
// Called from navigateTabs / drillRowArrows when we reach S2 via a
// row-arrow navigation (not via dblclick).  Uses the same four-strategy
// selector logic as drillDvmS3FromS2 but throws ProceedToNextDashboard
// after capturing S3 (original behaviour — outer loop skips to next dash).
// ════════════════════════════════════════════════════════════
async function drillDataValidationMonitor(page: Page, context: string): Promise<void> {
  const ctx = context.toLowerCase();
  if (!ctx.includes("data validation monitor")) return;

  console.log(`  📋 DVM: looking for S3 link on Record Details`);

  const info = await page.evaluate((): { x: number; y: number; label: string; strategy: number } | null => {
    // Strategy 1 — span[applongpress] with scrollIntoView
    for (const el of Array.from(document.querySelectorAll<HTMLElement>(
      "span[applongpress], div.song-name span[applongpress]"
    ))) {
      el.scrollIntoView({ block: "center", behavior: "instant" });
      const b = el.getBoundingClientRect();
      if (b.width > 0 && b.height > 0)
        return { x: b.left + b.width / 2, y: b.top + b.height / 2, label: (el.textContent || "").trim(), strategy: 1 };
    }
    const arrows = Array.from(document.querySelectorAll<HTMLElement>('mat-icon[data-mat-icon-name="greater_than"]'));
    // Strategy 2 — <a> tag in ancestor chain of each > arrow
    for (const arrow of arrows) {
      let node: Element | null = arrow;
      for (let i = 0; i < 6 && node; i++) {
        const link = node.querySelector<HTMLElement>("a:not([disabled])");
        if (link) {
          const b = link.getBoundingClientRect();
          if (b.width > 0 && b.height > 0 && (link.textContent || "").trim())
            return { x: b.left + b.width / 2, y: b.top + b.height / 2, label: (link.textContent || "").trim(), strategy: 2 };
        }
        node = node.parentElement;
      }
    }
    // Strategy 3 — visible previousElementSibling
    for (const arrow of arrows) {
      let container: Element | null = arrow.parentElement;
      for (let i = 0; i < 4 && container; i++) {
        let prev = container.previousElementSibling;
        while (prev) {
          const b = (prev as HTMLElement).getBoundingClientRect();
          const text = (prev.textContent || "").trim();
          if (b.width > 0 && b.height > 0 && text.length > 0 && text.length < 60)
            return { x: b.left + b.width / 2, y: b.top + b.height / 2, label: text, strategy: 3 };
          prev = prev.previousElementSibling;
        }
        container = container.parentElement;
      }
    }
    // Strategy 4 — first visible text cell in the row container of the > arrow
    for (const arrow of arrows) {
      let row: Element | null = arrow;
      for (let i = 0; i < 8 && row; i++) {
        const cls = ((row as HTMLElement).className || "").toLowerCase();
        if (cls.includes("song-list") || cls.includes("du-row") ||
            cls.includes("list-row") || cls.includes("ag-row") || row.tagName === "TR") break;
        row = row.parentElement;
      }
      if (!row || row === document.body) continue;
      for (const child of Array.from(row.querySelectorAll<HTMLElement>(
        "[class*='cell'],[class*='col'],[class*='name'],td,span,a,div"
      ))) {
        if (child.contains(arrow)) continue;
        if (child.querySelector('[data-mat-icon-name="greater_than"]')) continue;
        const b = child.getBoundingClientRect();
        if (b.width === 0 || b.height === 0) continue;
        const text = (child.textContent || "").trim();
        if (text.length > 0 && text.length < 80 && !/^>$/.test(text))
          return { x: b.left + b.width / 2, y: b.top + b.height / 2, label: text, strategy: 4 };
      }
    }
    return null;
  }).catch(() => null);

  if (!info) {
    console.log(`  ℹ DVM: no S3 link found on this page — skipping`);
    return;
  }

  const urlBefore   = page.url();
  const titleBefore = await getPageTitle(page);
  setContext({ tab: `${context} > DVM-S3[${info.label}]` });
  console.log(`  📋 DVM S3 click "${info.label}" (strategy ${info.strategy}) @(${Math.round(info.x)},${Math.round(info.y)})`);

  await page.mouse.move(info.x, info.y);
  await page.waitForTimeout(150);
  await page.mouse.click(info.x, info.y);

  try { await page.waitForURL(u => u.toString() !== urlBefore, { timeout: 8_000 }); }
  catch { await page.waitForTimeout(3_000); }

  const navigated = page.url() !== urlBefore || (await getPageTitle(page)).trim() !== titleBefore.trim();
  if (!navigated) {
    console.warn(`  ⚠ DVM S3: no navigation after click — skipping`);
    return;
  }

  console.log(`  ✅ DVM S3: "${await getPageTitle(page)}"`);
  await fastPageWait(page, "DVM-S3");
  await captureKPIWidgets(page);
  console.log(`  ✅ DVM S3 captured — throwing ProceedToNextDashboard`);
  throw new ProceedToNextDashboard();
}

// ════════════════════════════════════════════════════════════
// KPI CAPTURE
// ════════════════════════════════════════════════════════════

export async function captureKPIWidgets(page: Page): Promise<void> {
  try {
    const kpis = await page.evaluate(() => {
      const results: { label: string; value: string }[] = [];
      document.querySelectorAll(".kpi_1_value, .kpi2Values, .kpi2fontlabel").forEach(el => {
        const card = el.closest("[class*='widget'], [class*='card'], gridster-item");
        const label = (card?.querySelector(
          ".fontColor, .fontColor0, .label_kpi2, h3, h4, [class*='title']"
        )?.textContent || "").trim();
        const value = (el.textContent || "").trim();
        if (value) results.push({ label: label || "—", value });
      });
      return results;
    });
    if (kpis.length > 0) {
      console.log(`  📊 KPIs (${kpis.length}):`);
      kpis.slice(0, 8).forEach(k => console.log(`     • "${k.label}" → ${k.value}`));
    }
  } catch {}
}

// ════════════════════════════════════════════════════════════
// TAB NAVIGATION
// ════════════════════════════════════════════════════════════

// ════════════════════════════════════════════════════════════
// IR PRE-ODS: Summary → Details drill
//
// DOM (from user-provided screenshot):
//   div[col-id="qty_difference"] → div.ag-cell-wrapper → span.ag-cell-value
//     → app-ag-record-details (colored chip: -120, red, NA etc.)
//
// Clicking one switches to the IR Details tab automatically (tab_id changes in URL).
// IR Details has a gridload_circle expand icon — expand captures row APIs.
// ════════════════════════════════════════════════════════════
async function drillIRSummaryToDetails(page: Page, context: string): Promise<void> {
  const ctx = context.toLowerCase();
  if (!ctx.includes("inventory reconciliation")) return;

  // Use precise column selector — qty_difference column contains app-ag-record-details
  const cellSel = 'div[col-id="qty_difference"] app-ag-record-details, app-ag-record-details';
  const cells = page.locator(cellSel);
  const count = await cells.count().catch(() => 0);
  if (!count) {
    console.log(`  ℹ No app-ag-record-details cells — skipping IR Summary→Details drill`);
    return;
  }

  console.log(`  🔵 IR Pre-ODS: ${count} difference cells — clicking to open IR Details tab`);

  for (let i = 0; i < Math.min(count, 5); i++) {
    const cell = cells.nth(i);
    if (!await cell.isVisible({ timeout: 1_000 }).catch(() => false)) continue;
    await cell.scrollIntoViewIfNeeded().catch(() => {});

    const tabIdBefore = new URL(page.url()).searchParams.get("tab_id") ?? "";
    await cell.click({ force: true });
    console.log(`  🖱 Clicked difference cell ${i + 1}`);

    // Wait for tab to switch — URL tab_id changes OR gridload_circle icon appears
    const switched = await Promise.race([
      page.waitForFunction(
        (tBefore: string) => (new URL(location.href).searchParams.get("tab_id") ?? "") !== tBefore,
        tabIdBefore, { timeout: 8_000, polling: 300 }
      ).then(() => true).catch(() => false),
      page.waitForFunction(
        () => !!document.querySelector('[data-mat-icon-name="gridload_circle"]'),
        { timeout: 8_000, polling: 300 }
      ).then(() => true).catch(() => false),
    ]);

    if (!switched) {
      console.warn(`  ⚠ Cell ${i + 1} did not trigger tab switch — trying next`);
      continue;
    }

    console.log(`  ✅ IR Details tab active`);

    // Wait for IR Details page to fully load and capture APIs
    await page.waitForTimeout(2_000);  // let detail APIs fire
    try {
      await page.waitForFunction(
        () => {
          const p = document.querySelector("div#pause") as HTMLElement | null;
          if (!p) return true;
          const s = window.getComputedStyle(p);
          return s.display === "none" || s.opacity === "0" || p.offsetHeight === 0;
        },
        { timeout: 10_000, polling: 300 }
      );
    } catch {}
    await page.waitForTimeout(1_500);  // additional settle for row-level APIs
    await captureKPIWidgets(page);
    console.log(`  ✅ IR Details APIs captured — moving to next dashboard`);

    // Check for expand icon and fire it (captures aggregated APIs)
    const hasExpand = await page.evaluate(
      () => !!document.querySelector('[data-mat-icon-name="gridload_circle"]')
    ).catch(() => false);
    if (hasExpand) {
      try { await drillAgGrid(page, `${context} > IRDetails`); }
      catch (e) { if (e instanceof ProceedToNextDashboard) throw e; }
    }

    throw new ProceedToNextDashboard();
  }
  console.log(`  ℹ IR Pre-ODS: no cell opened IR Details`);
}

// ════════════════════════════════════════════════════════════
// IR (INVENTORY RECONCILIATION) — Row navigation drill
//
// On the "Inventory Reconciliation" tab, rows have period chips like "Amber →"
// The → button navigates to a drill-down page (S2).
// After navigating: run exploreShowByDropdown on S2, then return.
// ════════════════════════════════════════════════════════════
async function drillIRRowNavigation(page: Page, context: string): Promise<void> {
  const ctx = context.toLowerCase();
  if (!ctx.includes("inventory reconciliation")) return;
  // Only on the second tab — not on IR Summary or IR Pre-ODS
  if (ctx.includes("pre-ods") || ctx.includes("ir summary") || ctx.includes("ir- summary")) return;

  // Row navigation arrows / chips in the Inventory Reconciliation tab.
  // The Period column shows chips like "Amber →" which navigate to drill-down.
  const arrowSels = [
    'mat-icon[data-mat-icon-name="greater_than"]',   // standard row arrow
    'mat-icon[data-mat-icon-name="arrow_forward"]',  // forward arrow variant
    'mat-icon[data-mat-icon-name="navigate_next"]',  // navigate next variant
    'mat-chip button',                                // chip with button
    '.mat-chip-action',                               // Angular 15+ chip action
    'mat-basic-chip',                                 // basic chip (clickable)
    'mat-chip',                                       // any chip row element
    'button:has(mat-icon)',                           // button wrapping an icon
  ];

  let clicked = false;
  for (const sel of arrowSels) {
    const arrows = page.locator(sel);
    const n = await arrows.count().catch(() => 0);
    if (!n) continue;

    for (let i = 0; i < Math.min(n, 3); i++) {
      const arrow = arrows.nth(i);
      if (!await arrow.isVisible({ timeout: 1_000 }).catch(() => false)) continue;

      const urlBefore = page.url();
      const titleBefore = await getPageTitle(page);
      await arrow.scrollIntoViewIfNeeded().catch(() => {});
      await arrow.click({ force: true });
      console.log(`  🖱 IR row arrow [${sel}] #${i+1} clicked`);

      try { await page.waitForURL(u => u.toString() !== urlBefore, { timeout: 6_000 }); }
      catch { await page.waitForTimeout(1_000); }

      const navigated = page.url() !== urlBefore ||
        (await getPageTitle(page)).trim() !== titleBefore.trim();
      if (!navigated) continue;

      console.log(`  ✅ IR S2: "${await getPageTitle(page)}"`);
      await waitForDashboardLoad(page, "IR-S2");
      await captureKPIWidgets(page);
      await exploreShowByDropdown(page, `${context} > S2`);

      // Return to S2 list
      await clickBackArrow(page, "IR-S2→tab2");
      await page.waitForTimeout(1_000);
      clicked = true;
      break;
    }
    if (clicked) break;
  }

  if (!clicked) {
    console.log(`  ℹ IR: no row navigation arrow found in "${context}"`);
  }
}

export async function navigateTabs(page: Page, dashName: string): Promise<void> {
  const dashLower = dashName.toLowerCase();

  // Dashboards that use duc-table calendars instead of mat-tabs — don't wait 15s for tabs
  const isNoTabDash = (
    dashLower.includes("data extract monitor") ||
    dashLower.includes("data processing monitor") ||
    dashLower.includes("data processing icare") ||   // same heatmap layout as DPM
    dashLower.includes("dem summary") ||
    dashLower.includes("smoke test")
  );

  let tabCount = 0;
  try {
    // DPM loads its duc-table calendar before Angular mat-tabs appear.
    // For known no-tab dashboards use a short timeout (2s) to avoid a 15s stall.
    // For all other dashboards keep 15s to give slow dashboards time to render tabs.
    const tabTimeout = isNoTabDash ? 8_000 : 15_000;
    await page.waitForSelector(TAB_SEL, { timeout: tabTimeout });
    tabCount = await page.locator(TAB_SEL).count();
  } catch {
    // No tabs — single-view dashboard; fall through to tabless handling below
  }

  if (tabCount === 0) {
    // DPM / DEM dashboards often have no mat-tabs yet still need to wait for
    // their heatmap to populate.  waitForLoad routes to waitForHeatmapLoad for
    // those names, and waitForDashboardLoad for everything else.
    await waitForLoad(page, dashName);

    setContext({ tab: "Default" });
    if (await isNoDataState(page)) {
      await handleNoDataWithDateChange(page, dashName);
    }
    await captureKPIWidgets(page);
    await exploreShowByDropdown(page, dashName);
    if (await widgetHasData(page)) {
      const u0 = page.url();
      await drillPatientMasteringMonitor(page, dashName);
      if (page.url()!==u0) { console.log(`  ℹ Page changed — skipping remaining drills`); return; }
      await drillPatientPipeline(page, dashName); if (page.url()!==u0) return;
      await drillSmokeTestTreemap(page, dashName); if (page.url()!==u0) return;
      await drillDemSummaryTreeItems(page, dashName); if (page.url()!==u0) return;
      await drillAgGrid(page, dashName); if (page.url()!==u0) return;
      await drillDucCells(page, dashName); if (page.url()!==u0) return;
      await drillDataValidationMonitor(page, dashName); if (page.url()!==u0) return;
      await drillRowArrows(page, dashName);
    }
    return;
  }

  const tabNames: string[] = [];
  for (let t = 0; t < tabCount; t++) {
    let name = `Tab_${t + 1}`;
    try { name = (await page.locator(TAB_SEL).nth(t).innerText({ timeout: 1_500 })).trim() || name; } catch {}
    tabNames.push(name);
  }
  // Cap at 2 tabs to prevent runaway iteration on dashboards with many tabs
  const tabsToVisit = tabNames.slice(0, 2);
  console.log(`  🗂  ${tabCount} tab(s), visiting ${tabsToVisit.length}: ${tabsToVisit.join(" | ")}`);

  for (let t = 0; t < tabsToVisit.length; t++) {
    const tabName = tabsToVisit[t];
    const tab = page.locator(TAB_SEL).nth(t);
    if (!await tab.isVisible().catch(() => false)) continue;

    console.log(`\n    📑 Tab: "${tabName}"`);
    setContext({ tab: tabName });

    try {
      await tab.click({ force: true });

      // DPM/DEM: spinner + icon wait. Others: standard load.
      await waitForLoad(page, `${dashName} > ${tabName}`);

      if (await isNoDataState(page)) {
        const fixed = await handleNoDataWithDateChange(page, `${dashName} > ${tabName}`);
        if (!fixed) {
          await captureKPIWidgets(page);
          continue;
        }
      }

      await captureKPIWidgets(page);
      await exploreShowByDropdown(page, `${dashName} > ${tabName}`);

      if (await widgetHasData(page)) {
        const u0 = page.url();
        await drillPatientMasteringMonitor(page, `${dashName} > ${tabName}`);
        if (page.url()!==u0) { console.log(`  ℹ Page changed — skipping`); continue; }
        await drillPatientPipeline(page, `${dashName} > ${tabName}`); if (page.url()!==u0) continue;
        await drillSmokeTestTreemap(page, `${dashName} > ${tabName}`); if (page.url()!==u0) continue;
        await drillDemSummaryTreeItems(page, `${dashName} > ${tabName}`); if (page.url()!==u0) continue;
        await drillPatientCardGantt(page, `${dashName} > ${tabName}`); if (page.url()!==u0) continue;
        await drillIRSummaryToDetails(page, `${dashName} > ${tabName}`); if (page.url()!==u0) continue;
        await drillIRRowNavigation(page, `${dashName} > ${tabName}`); if (page.url()!==u0) continue;
        await drillAgGrid(page, `${dashName} > ${tabName}`); if (page.url()!==u0) continue;
        await drillDucCells(page, `${dashName} > ${tabName}`); if (page.url()!==u0) continue;
        await drillDataValidationMonitor(page, `${dashName} > ${tabName}`); if (page.url()!==u0) continue;
        await drillRowArrows(page, `${dashName} > ${tabName}`);
      }

    } catch (err) {
      // ProceedToNextDashboard must propagate up — never swallow it here.
      if (err instanceof ProceedToNextDashboard) throw err;
      console.warn(`    ⚠ Tab "${tabName}": ${(err as Error).message}`);
    }
  }
}

// ════════════════════════════════════════════════════════════
// DASHBOARD NAME
// ════════════════════════════════════════════════════════════

export async function getDashboardName(page: Page, index: number): Promise<string> {
  try {
    // Try multiple card title selectors
    const selectors = [
      'p.du-dashboard-name-header',
      '.du-dashboard-name-header',
      'mat-card-title',
      '.card-title',
      'mat-card h2',
      'mat-card h3',
      'mat-card p.title',
      // Some cards use a heading div
      'mat-card .heading',
      'mat-card [class*="title"]',
      'mat-card [class*="name"]',
    ];
    for (const sel of selectors) {
      try {
        const els = page.locator(sel);
        const count = await els.count();
        if (index < count) {
          const text = (await els.nth(index).innerText({ timeout: 1_500 })).trim();
          if (text && text.length > 2 && text.length < 100) return text;
        }
      } catch {}
    }
  } catch {}
  return `Dashboard_${index + 1}`;
}

/**
 * Gets the current dashboard name from the page header.
 * Called AFTER navigating into a dashboard.
 * Uses the page title in the topnav header.
 */
export async function getCurrentDashboardName(page: Page): Promise<string> {
  try {
    // Confirmed selectors from DOM: nameOfThePageIN, du-header-font-size
    const selectors = [
      'span.nameOfThePageIN',
      'span.nameOfThePage',
      '.du-header-font-size',
      'app-topnav span[class*="nameOfThePage"]',
    ];
    for (const sel of selectors) {
      try {
        const el = page.locator(sel).first();
        if (await el.isVisible({ timeout: 1_500 }).catch(() => false)) {
          const text = (await el.innerText({ timeout: 1_500 })).trim();
          if (text && text.length > 2) return text;
        }
      } catch {}
    }
  } catch {}
  return "";
}

// ════════════════════════════════════════════════════════════
// MODULE NAVIGATION OPTIONS
// ════════════════════════════════════════════════════════════

export interface ModuleNavigationOptions {
  /** Dashboard name fragments (lowercase) to skip.  Substring match. */
  excludedDashboardFragments?: string[];
  /** Fragments that OVERRIDE the exclusion list — e.g. "internal only" survives
   *  even when "data extract monitor" is in the exclusion list. */
  neverExcludedFragments?: string[];
  /** If non-empty, ONLY dashboards whose name contains one of these are visited. */
  allowedDashboardFragments?: string[];
  /** Override the global SC_RAII_BRAND / BRAND_FILTER for this module only. */
  brandFilter?: string;
}

// ════════════════════════════════════════════════════════════
// ── escapeToModuleList ─────────────────────────────────────────────────────
// After DPM/DEM dblclick lands on S2, the test needs to navigate AWAY from
// S2 before openModule() runs. openModule uses waitForDashboardLoad which
// interprets DPM's continuous API polling as a loading spinner (up to 120s).
//
// This function does a fast, lightweight escape:
//   1. JS-click the sidebar module icon (bypasses Angular actionability checks)
//   2. Wait for the URL to change from the S2 URL (≤8s)
//   3. Short settle — module list cards appear
// No waitForDashboardLoad, no waitForModuleCards — just get off S2 fast.
// openModule() then runs against an already-loaded module list page.
async function escapeToModuleList(page: Page, mod: ModuleConfig): Promise<void> {
  const s2Url = page.url();
  console.log(`  🚪 Escaping S2 via sidebar (${mod.menuSelector})...`);
  try {
    // Step 1: hover to expand the sidebar
    await page.hover(SIDEBAR, { position: { x: 10, y: 300 }, timeout: 8_000 });
    await page.waitForTimeout(800);

    // Step 2: JS-click the module icon — bypasses Angular's aria-hidden guard
    await page.evaluate((sel: string) => {
      const el = document.querySelector<HTMLElement>(sel);
      if (el) {
        el.click();
        el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
        // Also try the parent (menu item wrapper may be the real click target)
        const parent = el.parentElement;
        if (parent) parent.click();
      }
    }, mod.menuSelector);

    // Step 3: wait for URL to leave S2
    await page.waitForURL(u => u.toString() !== s2Url, { timeout: 8_000 });
    await page.waitForTimeout(1_000);   // brief settle for module list to render
    console.log(`  ✅ Escaped S2 — now on: ${page.url().split("?")[0].split("/").pop()}`);
  } catch {
    // If escape fails, openModule will handle navigation from S2 as a fallback
    console.warn(`  ⚠ escapeToModuleList failed — openModule will retry`);
    await page.mouse.move(400, 400);   // collapse sidebar
  }
}

// navigateModule — per-module exploration entry point
//
// Each module file (framework/modules/xxx.ts) calls this with its own
// ModuleConfig and exclusion/allowlist options.  The function handles the
// full open → dashboard-loop → tab-drill cycle for a SINGLE module and
// returns when that module is done.  The caller does NOT need to call
// attachApiListener — that must be done once by the spec file before
// any navigation starts.
// ════════════════════════════════════════════════════════════

export async function navigateModule(
  page: Page,
  mod: ModuleConfig,
  options: ModuleNavigationOptions = {}
): Promise<void> {
  const { excludedDashboardFragments = [], neverExcludedFragments = [], allowedDashboardFragments = [], brandFilter } = options;
  const effectiveBrand = brandFilter ?? BRAND_FILTER;

  /** Returns true if this dashboard should be skipped */
  const shouldSkip = (name: string): boolean => {
    const n = name.trim().toLowerCase();
    // neverExcluded whitelist overrides everything
    if (neverExcludedFragments.some(f => n.includes(f))) return false;
    return excludedDashboardFragments.some(e => n.includes(e));
  };

  const opened = await openModule(page, mod);
  if (!opened) { console.warn(`⏭ Skipping "${mod.name}"`); return; }

  let btnCount = 0;
  try {
    await page.waitForSelector(ALL_OPEN_BTNS, { timeout: 15_000 });
    btnCount = await page.locator(ALL_OPEN_BTNS).count();
  } catch {
    console.warn(`  ⚠ No dashboard buttons found in "${mod.name}"`);
    return;
  }
  console.log(`  📋 ${btnCount} dashboard(s) in "${mod.name}"`);

  for (let d = 0; d < btnCount; d++) {
    if (d > 0) {
      const ok = await openModule(page, mod);
      if (!ok) break;
      await page.waitForSelector(ALL_OPEN_BTNS, { timeout: 10_000 }).catch(() => {});
    }

    const currentCount = await page.locator(ALL_OPEN_BTNS).count();
    if (d >= currentCount) { console.warn(`  ⚠ Dashboard ${d + 1} not found`); break; }

    let dashName = await getDashboardName(page, d);

    // Allowlist check — if set, skip anything NOT in the list
    if (allowedDashboardFragments.length > 0) {
      const n = dashName.trim().toLowerCase();
      if (!allowedDashboardFragments.some(a => n.includes(a))) {
        console.log(`  ⏭  Not in allowlist: "${dashName}"`);
        continue;
      }
    }

    // Exclusion check (with neverExcluded whitelist)
    if (shouldSkip(dashName)) {
      console.log(`  ⏭  Excluded: "${dashName}"`);
      continue;
    }

    const btn = page.locator(ALL_OPEN_BTNS).nth(d);
    const btnText = await btn.innerText({ timeout: 2_000 }).catch(() => "");
    const isHistoryDash = btnText.trim().toLowerCase().includes("history");

    try {
      await btn.scrollIntoViewIfNeeded();
      await btn.waitFor({ state: "visible", timeout: 5_000 });
      await btn.click({ force: true });
    } catch (err) {
      console.error(`    ❌ Cannot open dashboard ${d + 1}: ${(err as Error).message}`);
      continue;
    }

    await waitForDashboardLoad(page, `Dashboard_${d + 1}`);

    const realName = await getCurrentDashboardName(page);
    if (realName) dashName = realName;

    // Re-check exclusion with real page-header name
    if (shouldSkip(dashName)) {
      console.log(`  ⏭  Excluded (real name): "${dashName}"`);
      continue;
    }

    console.log(`\n  🖥  [${d + 1}/${btnCount}] "${dashName}"`);
    setContext({ module: mod.name, dashboard: dashName, tab: "—" });

    if (await isNoDataState(page)) {
      await handleNoDataWithDateChange(page, dashName);
    }

    // For DPM/DEM: wait for heatmap cells before brand filter (cells load async).
    // For all dashboards: ensure page is settled (spinner gone) before brand filter.
    if (isDpmOrDem(dashName)) {
      console.log(`  ⏳ DPM/DEM: waiting for heatmap before brand filter...`);
      await waitForHeatmapLoad(page, dashName);
    } else {
      // For non-DPM (IR, etc.): wait for spinner to clear before opening brand chip
      try {
        await page.waitForFunction(
          () => {
            const p = document.querySelector("div#pause") as HTMLElement | null;
            if (!p) return true;
            const s = window.getComputedStyle(p);
            return s.display === "none" || s.opacity === "0" || p.offsetHeight === 0;
          },
          { timeout: 10_000, polling: 300 }
        );
      } catch {}
      await page.waitForTimeout(500);
    }

    await applyBrandFilter(page, effectiveBrand, dashName);

    if (mod.name === "Payment Calculator") {
      await handlePaymentCalculatorFilter(page);
    }

    await captureKPIWidgets(page);
    const dashContext = isHistoryDash ? `${dashName} > History` : dashName;

    // ── DPM/DEM History: short-circuit straight to expand ─────────────────
    // Routing through navigateTabs causes a silent 8s waitForSelector timeout
    // + up to 120s waitForHeatmapLoad (cells reload after brand filter change).
    // For History we only need: expand icon → API capture → next dashboard.
    // drillAgGrid handles the pre-expand wait internally (div.cell.enabled ≥5)
    // and throws ProceedToNextDashboard when done — fast and correct.
    if (isDpmOrDem(dashName) && isHistoryDash) {
      console.log(`  ⚡ DPM/DEM History: direct expand (skip navigateTabs)`);
      try {
        await drillAgGrid(page, dashContext);  // isHistory=true → expand → sentinel
      } catch (err) {
        if (err instanceof ProceedToNextDashboard) {
          console.log(`  ⏭  History expand done — moving to next dashboard`);
        } else {
          console.error(`  ❌ Error in History expand "${dashName}": ${(err as Error).message}`);
        }
      }

      console.log(`\n  ↩  Done with "${dashName}"`);
      continue;
    }

    try {
      await navigateTabs(page, dashContext);
    } catch (err) {
      if (err instanceof ProceedToNextDashboard) {
        console.log(`\n  ⏭  S2 visited — attempting sidebar nav then continuing to next dashboard`);
        try {
          await expandSidebar(page);
          await page.locator(mod.menuSelector).first()
            .click({ force: true, timeout: 3_000 });
          await page.waitForTimeout(1_500);
        } catch { /* sidebar click failed — openModule will retry */ }
      } else {
        console.error(`\n  ❌ Error in "${dashName}": ${(err as Error).message}`);
        console.error(`     Stack: ${(err as Error).stack?.split("\n")[1] ?? ""}`);
      }
    }

    console.log(`\n  ↩  Done with "${dashName}"`);
  }

  console.log(`\n✅ "${mod.name}" done`);
}

// ════════════════════════════════════════════════════════════
// MAIN (legacy — kept for the allModules spec)
// ════════════════════════════════════════════════════════════

/** Shared results array — populated by attachApiListener throughout the run */
export const apiResults: ApiResult[] = [];

export async function exploreAllModules(page: Page): Promise<void> {
  // Attach network response listener — captures API keys + counts from JSON Preview
  attachApiListener(page, apiResults);

  for (const mod of MODULES) {

    const opened = await openModule(page, mod);
    if (!opened) { console.warn(`⏭ Skipping "${mod.name}"`); continue; }

    // Count dashboards on module page
    let btnCount = 0;
    try {
      await page.waitForSelector(ALL_OPEN_BTNS, { timeout: 15_000 });
      btnCount = await page.locator(ALL_OPEN_BTNS).count();
    } catch {
      console.warn(`  ⚠ No buttons in "${mod.name}"`);
      continue;
    }
    console.log(`  📋 ${btnCount} dashboard(s) in "${mod.name}"`);

    for (let d = 0; d < btnCount; d++) {

      // Always re-open module before each dashboard
      // (ensures we are on the module page with fresh button list)
      if (d > 0) {
        const ok = await openModule(page, mod);
        if (!ok) break;
        await page.waitForSelector(ALL_OPEN_BTNS, { timeout: 10_000 }).catch(() => {});
      }

      // Re-count buttons (may differ after re-navigation)
      const currentCount = await page.locator(ALL_OPEN_BTNS).count();
      if (d >= currentCount) {
        console.warn(`  ⚠ Dashboard ${d + 1} not found (only ${currentCount} buttons)`);
        break;
      }

      // Pre-check card title for exclusion (before clicking)
      let dashName = await getDashboardName(page, d);
      if (isDashboardExcluded(dashName, mod.name)) {
        console.log(`  ⏭  Skipping excluded: "${dashName}"`);
        continue;
      }

      const btn = page.locator(ALL_OPEN_BTNS).nth(d);

      // Read button label BEFORE clicking — after navigation the locator is stale
      const btnText = await btn.innerText({ timeout: 2_000 }).catch(() => "");
      const isHistoryDash = btnText.trim().toLowerCase().includes("history");

      try {
        await btn.scrollIntoViewIfNeeded();
        await btn.waitFor({ state: "visible", timeout: 5_000 });
        await btn.click({ force: true });
      } catch (err) {
        console.error(`    ❌ Cannot open dashboard ${d + 1}: ${(err as Error).message}`);
        continue;
      }

      // Wait for FULL load — spinner gone + settle.
      await waitForDashboardLoad(page, `Dashboard_${d + 1}`);

      // Read real name from page header after navigation
      const realName = await getCurrentDashboardName(page);
      if (realName) dashName = realName;

      // Double-check with real name
      if (isDashboardExcluded(dashName, mod.name)) {
        console.log(`  ⏭  Skipping excluded (real name): "${dashName}"`);
        continue;
      }

      console.log(`\n  🖥  [${d + 1}/${btnCount}] "${dashName}"`);
      setContext({ module: mod.name, dashboard: dashName, tab: "—" });

      if (await isNoDataState(page)) {
        await handleNoDataWithDateChange(page, dashName);
      }

      // Apply brand filter, passing dashName so it knows to use heatmap-wait
      // for DPM Live / DPM iCare / DEM Internal Only after filter reload.
      await applyBrandFilter(page, BRAND_FILTER, dashName);

      // Payment Calculator: change quarter filter before navigating tabs
      if (mod.name === "Payment Calculator") {
        await handlePaymentCalculatorFilter(page);
      }

      await captureKPIWidgets(page);
      // Build context — embed History flag so shouldExpandAndDrill can block DPM History dblclick.
      // isHistoryDash was read from the button label BEFORE we navigated (no stale locator).
      const dashContext = isHistoryDash ? `${dashName} > History` : dashName;

      try {
        await navigateTabs(page, dashContext);
      } catch (err) {
        if (err instanceof ProceedToNextDashboard) {
          console.log(`\n  ⏭  PMM S3 reached — skipping to next dashboard`);
        } else {
          throw err;
        }
      }

      // Return to module — will be re-opened at top of loop for next dashboard
      console.log(`\n  ↩  Done with "${dashName}"`);
    }

    console.log(`\n✅ "${mod.name}" done`);
  }
  console.log("\n🎉 All modules explored!");
}