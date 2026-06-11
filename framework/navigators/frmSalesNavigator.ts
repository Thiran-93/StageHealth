// navigators/frmSalesNavigator.ts
// ─────────────────────────────────────────────────────────────────────────────
// SHARED NAVIGATOR for FRM and Field Sales modules.
// Both modules have the same 6 dashboards with identical selectors.
//
// DASHBOARDS:
//   1. Patient List               → click Patient ID → Patient Card → back
//   2. Patient Awaiting Therapy   → ShowBy → treeCircle → popup → "Patients"
//                                   → Patient List → Patient Card → back
//   3. KPI Dashboard              → 3 tabs (Overview, Adherence, Cancelled %)
//                                   Adherence: lasso → Apply Filter → grid expand
//                                   Cancelled: map state click + IDN lasso
//   4. Extracts                   → 2 tabs (Status, Dispense) long timeout
//   5. Prescriber List            → click name → Prescriber Card → Patient List
//                                   → Patient Card → back chain
//   6. Loopback                   → tabs only, no drill-downs
//
// Called from frmNavigator.ts and fieldSalesNavigator.ts with different
// ModuleConfig (different module ID). No code duplication between modules.
// ─────────────────────────────────────────────────────────────────────────────

import { Page } from "@playwright/test";
import { waitForDashboardLoad } from "../dashboardWait";
import {
  captureKPIWidgets, clickBackArrow,
  openModule, getDashboardName, getCurrentDashboardName,
  ALL_OPEN_BTNS, BRAND_FILTER, applyBrandFilter,
  ProceedToNextDashboard,
} from "../navigator";
import { setContext } from "../apiListener";
import { guardStageDashboardLanding } from "../stageQueryNotFoundGuard";
import { ModuleConfig } from "../types";

// ── Timeouts ──────────────────────────────────────────────────────────────────
const SPINNER_MS      = 15_000;
const CONTENT_MS      = 20_000;
const EXTRACTS_MS     = 90_000;   // Dupixent Extracts tabs are slow
const POPUP_MS        = 15_000;
const PAT_POPUP_MS    = 12_000;
const NAV_MS          = 15_000;
const TAB_MS          = 12_000;
const LASSO_MS        = 10_000;   // time for lasso popup to appear
const MAP_MS          = 10_000;   // time for map interaction

// ── Selectors (reused from PSS — confirmed from DevTools) ─────────────────────

// Patient Awaiting Therapy
const PAT_SHOWBY_SEL   = 'select#sortBy';
const PAT_NODE         = 'circle.treeCircle';
const PAT_POPUP        = 'div.pending_patient_tooltip';
const PAT_PATIENTS_LNK = 'a[name="Patients"]';

// Patient List — FRM/Sales uses "du_patient_id", PSS uses "patient_id"
// The *= selector matches any col-id containing "patient_id" (covers both)
const PL_PATIENT_ID    = 'div[col-id*="patient_id"] div.song-name';

// Patient Card
const PC_TAB_SEL       = 'div[role="tab"].mat-tab-label';
const PC_GANTT_BAR     = 'path.timeRect';
const PC_TX_POPUP      = 'app-transaction-detail-popup';
const PC_TX_CLOSE      = 'app-transaction-detail-popup div[style*="cursor: pointer"]';
const PC_TX_SECTION    = 'app-transaction-detail-popup div.panel-heading';
const PC_EXPAND_ICON   = 'mat-icon[data-mat-icon-name="gridload_circle"]';

// KPI Dashboard
const KPI_TAB_SEL      = '.mat-tab-label';
const KPI_SHOWBY_SEL   = 'select.sort_by_select, mat-select.sort_by_select';
const KPI_GRID_EXPAND  = 'span.ag-group-contracted[ref="eContracted"]';
const KPI_APPLY_FILTER = 'button:has-text("Apply Filter")';

// Prescriber List
const PRESC_NAME_LINK  = 'div[col-id="prescriber_name"] a, td a, .ag-cell a, a[style*="cursor: pointer"]';

// Extracts
const EXTRACTS_TAB_SEL = '.mat-tab-label';

// Loopback
const LOOPBACK_TAB_SEL = '.mat-tab-label';

// SOC List — territory map + Sites List grid
const SOC_SHOWBY_SEL     = 'select.sort_by_select, select#sortBy';
const SOC_MAP_SEL        = 'duc-us-map#territory-map, duc-us-map';
const SOC_EXPAND_ICON    = 'mat-icon[data-mat-icon-name="gridload_circle"]';

// ─────────────────────────────────────────────────────────────────────────────
// Generic wait helpers (same as PSS)
// ─────────────────────────────────────────────────────────────────────────────

async function waitForSpinner(page: Page, ms = SPINNER_MS): Promise<void> {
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
  } catch { /* tolerate */ }
}

async function waitForContentReady(page: Page, ms = CONTENT_MS): Promise<boolean> {
  try {
    await page.waitForFunction(
      () => {
        const p = document.querySelector("div#pause") as HTMLElement | null;
        if (p) {
          const s = window.getComputedStyle(p);
          if (s.display !== "none" && s.visibility !== "hidden" &&
              s.opacity !== "0" && p.offsetHeight > 0) return false;
        }
        const hasGrid   = Array.from(document.querySelectorAll("div.ag-cell-value"))
                            .some(c => (c.textContent || "").trim().length > 0);
        if (hasGrid) return true;
        const hasKpi    = document.querySelectorAll(".kpi_1_value, .kpi2Values").length > 0;
        if (hasKpi) return true;
        const hasCard   = document.querySelectorAll("mat-card-title, .card-title").length > 0;
        if (hasCard) return true;
        const hasNoData = /there is no data/i.test(document.body.innerText);
        if (hasNoData) return true;
        const hasSvg    = document.querySelectorAll("circle.treeCircle, path.timeRect, svg").length > 0;
        if (hasSvg) return true;
        return false;
      },
      { timeout: ms, polling: 400 }
    );
    return true;
  } catch {
    return false;
  }
}

async function waitForGrid(page: Page, ms = CONTENT_MS): Promise<void> {
  try { await page.waitForSelector(".ag-row, .ag-cell-value", { timeout: ms }); }
  catch {}
}

async function settle(page: Page, ms = 600): Promise<void> {
  await waitForSpinner(page, SPINNER_MS);
  await waitForContentReady(page, CONTENT_MS);
  await page.waitForTimeout(ms);
}

async function clickPatientIdCell(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const isValid = (text: string) => {
      const t = text.trim();
      if (!t || t.length < 3) return false;
      if (/^(du\s*)?patient\s*id$/i.test(t)) return false;
      if (/^(primary\s*)?medical/i.test(t)) return false;
      if (/not\s+received|pending\s+receipt/i.test(t)) return false;
      return /^\d{3,}$/.test(t.replace(/,/g, ""));
    };
    const selectors = [
      'div[col-id*="patient_id"] div.song-name',
      'div[col-id*="patient_id"] a',
      'div[col-id*="patient_id"] div.song',
      'div[col-id*="patient_id"] span',
      'div.ag-row .ag-cell-value a',
    ];
    for (const sel of selectors) {
      for (const c of Array.from(document.querySelectorAll<HTMLElement>(sel))) {
        const text = (c.textContent || "").trim();
        if (!isValid(text)) continue;
        const b = c.getBoundingClientRect();
        if (b.width > 0 && b.height > 0) {
          c.scrollIntoView({ block: "center" });
          c.click();
          return text;
        }
      }
    }
    for (const row of Array.from(document.querySelectorAll<HTMLElement>(".ag-row"))) {
      if (row.classList.contains("ag-header-row")) continue;
      const cell = row.querySelector<HTMLElement>('div[col-id*="patient_id"] .ag-cell-value, div[col-id*="patient_id"]');
      if (!cell) continue;
      const text = (cell.textContent || "").trim();
      if (!isValid(text)) continue;
      cell.scrollIntoView({ block: "center" });
      cell.click();
      return text;
    }
    return null;
  }).catch(() => null);
}

async function clickHighlightedGanttBar(page: Page): Promise<boolean> {
  const coords = await page.evaluate(() => {
    const SKIP = ["white", "transparent", "none", "#fff", "#ffffff", "rgb(255, 255, 255)"];

    let targetY: number | null = null;
    for (const el of Array.from(document.querySelectorAll<HTMLElement>(
      ".list-group-item, [class*='journey'] div, [class*='gantt'] div, div.status-item"
    ))) {
      const style = window.getComputedStyle(el);
      const fw = parseInt(style.fontWeight) || 400;
      const bg = style.backgroundColor;
      const highlighted = fw >= 600 ||
        (bg && bg !== "rgba(0, 0, 0, 0)" && !bg.includes("255, 255, 255"));
      if (!highlighted) continue;
      const b = el.getBoundingClientRect();
      if (b.width < 10 || b.height < 8) continue;
      targetY = b.top + b.height / 2;
      break;
    }

    let best: { x: number; y: number; score: number } | null = null;
    for (const bar of Array.from(document.querySelectorAll<SVGPathElement>("path.timeRect"))) {
      const rect = bar.getBoundingClientRect();
      if (rect.width < 4 || rect.height < 2) continue;
      const fo = parseFloat(bar.getAttribute("fill-opacity") || "1");
      if (fo < 0.35) continue;
      const fill = (bar.getAttribute("fill") || "").trim().toLowerCase();
      if (SKIP.includes(fill)) continue;

      let score = rect.width * rect.height * fo;
      if (targetY !== null) {
        const yDiff = Math.abs(rect.top + rect.height / 2 - targetY);
        score *= yDiff < 20 ? 15 : Math.max(0.2, 1 - yDiff / 150);
      }
      const nums = fill.match(/\d+/g);
      if (nums && nums.length >= 3 && +nums[0] > 160 && +nums[1] < 200) score *= 2;

      if (!best || score > best.score) {
        best = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, score };
      }
    }
    return best ? { x: best.x, y: best.y } : null;
  });
  if (!coords) return false;
  await page.mouse.click(coords.x, coords.y);
  return true;
}

// ─────────────────────────────────────────────────────────────────────────────
// SHARED: Patient Card flow (same as PSS)
// tabs → expand icon → gantt bar → Transaction Details → back
// ─────────────────────────────────────────────────────────────────────────────
async function patientCardFlow(page: Page, context: string): Promise<void> {
  setContext({ tab: "Patient Card" });
  await settle(page);
  await captureKPIWidgets(page);

  // ── Tab navigation ─────────────────────────────────────────────────────────
  const tabNames: string[] = [];
  try {
    await page.waitForSelector(PC_TAB_SEL, { timeout: TAB_MS });
    const count = await page.locator(PC_TAB_SEL).count();
    for (let t = 0; t < count; t++) {
      const name = (await page.locator(PC_TAB_SEL).nth(t)
        .innerText({ timeout: 1_500 }).catch(() => `Tab_${t + 1}`)).trim();
      if (name) tabNames.push(name);
    }
  } catch {}

  console.log(`  🗂  Patient Card tabs (${tabNames.length}): ${tabNames.join(" | ")}`);

  for (const tabName of tabNames) {
    setContext({ tab: `${context} > ${tabName}` });
    try {
      const clicked = await page.evaluate((want: string) => {
        const tabs = Array.from(document.querySelectorAll<HTMLElement>('div[role="tab"].mat-tab-label'));
        const t = tabs.find(el => (el.textContent || "").trim() === want);
        if (t) { t.click(); return true; }
        return false;
      }, tabName).catch(() => false);
      if (!clicked) continue;
      await waitForSpinner(page, TAB_MS);
      try { await page.waitForLoadState("networkidle", { timeout: TAB_MS }); } catch {}
      await page.waitForTimeout(1_000);
      await captureKPIWidgets(page);
    } catch (err) {
      if (err instanceof ProceedToNextDashboard) throw err;
      console.warn(`    ⚠ Tab "${tabName}": ${(err as Error).message}`);
    }
  }

  // ── Patient Journey (expand icon → gantt bar → TX popup) ───────────────────
  setContext({ tab: `${context} > Patient Journey` });
  const expandVisible = await page.waitForSelector(PC_EXPAND_ICON, { timeout: CONTENT_MS })
    .then(() => true).catch(() => false);

  if (!expandVisible) {
    console.log("  ℹ Patient Journey: expand icon not found");
    return;
  }

  await page.evaluate(() => {
    const icon = document.querySelector<HTMLElement>('mat-icon[data-mat-icon-name="gridload_circle"]');
    if (icon) { icon.scrollIntoView({ block: "center" }); icon.click(); }
  });
  await page.waitForTimeout(1_500);
  await waitForSpinner(page, SPINNER_MS);

  const ganttReady = await page.waitForSelector(PC_GANTT_BAR, { timeout: CONTENT_MS })
    .then(() => true).catch(() => false);
  if (!ganttReady) { console.log("  ℹ No gantt bars after expand"); return; }
  await page.waitForTimeout(800);
  await captureKPIWidgets(page);

  // Click highlighted/bold journey bar (e.g. ENROLLMENT RECEIVED)
  let barClicked = await clickHighlightedGanttBar(page);
  if (!barClicked) {
    const firstBar = page.locator(PC_GANTT_BAR).first();
    if (await firstBar.isVisible({ timeout: 3_000 }).catch(() => false)) {
      const box = await firstBar.boundingBox();
      if (box) await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      barClicked = true;
    }
  }
  if (!barClicked) { console.log("  ℹ No gantt bars visible"); return; }

  console.log("  🖱 Clicked highlighted Patient Journey bar");
  await page.waitForTimeout(2_000);

  let popupVisible = await page.waitForSelector(PC_TX_POPUP, { timeout: POPUP_MS })
    .then(() => true).catch(() => false);
  if (!popupVisible) {
    await clickHighlightedGanttBar(page).catch(() => {});
    await page.waitForTimeout(2_000);
    popupVisible = await page.waitForSelector(PC_TX_POPUP, { timeout: POPUP_MS })
      .then(() => true).catch(() => false);
  }
  if (!popupVisible) { console.warn("  ⚠ TX popup did not appear"); return; }

  setContext({ tab: `${context} > Patient Journey > Transaction Details` });
  await page.waitForTimeout(600);
  await captureKPIWidgets(page);

  // Expand accordion sections
  const sectionCount = await page.locator(PC_TX_SECTION).count().catch(() => 0);
  for (let i = 0; i < sectionCount; i++) {
    try {
      const sec = page.locator(PC_TX_SECTION).nth(i);
      if (await sec.isVisible({ timeout: 1_000 }).catch(() => false)) {
        await sec.click({ force: true });
        await page.waitForTimeout(500);
        await captureKPIWidgets(page);
      }
    } catch {}
  }

  // Close popup
  const closeBtn = page.locator(PC_TX_CLOSE).first();
  if (await closeBtn.isVisible({ timeout: 2_000 }).catch(() => false)) {
    await closeBtn.click({ force: true }).catch(() => {});
  } else {
    await page.keyboard.press("Escape").catch(() => {});
  }
  await page.waitForTimeout(500);
}

// ─────────────────────────────────────────────────────────────────────────────
// SHARED: Patient List flow (reused from PSS)
// click patient ID → Patient Card → back
// ─────────────────────────────────────────────────────────────────────────────
async function patientListFlow(page: Page, context: string): Promise<void> {
  setContext({ tab: "Patient List" });
  await waitForGrid(page, CONTENT_MS);
  await page.waitForTimeout(600);
  await captureKPIWidgets(page);

  const urlBefore = page.url();
  const patClicked = await clickPatientIdCell(page);

  if (!patClicked) { console.log("  ℹ No patient ID cells"); return; }
  console.log(`  🖱 Patient ID: "${patClicked}"`);

  const navigated = await page.waitForFunction(
    (u: string) => location.href !== u, urlBefore,
    { timeout: NAV_MS, polling: 300 }
  ).then(() => true).catch(() => false);
  if (!navigated) { console.warn("  ⚠ Patient Card nav failed"); return; }

  await patientCardFlow(page, `${context} > Patient Card`);

  setContext({ tab: "Patient List" });
  await clickBackArrow(page, "Patient Card → Patient List");
  await waitForSpinner(page, SPINNER_MS);
  await waitForGrid(page, CONTENT_MS);
  await page.waitForTimeout(600);
}

// ─────────────────────────────────────────────────────────────────────────────
// DASHBOARD 1: Patient List (direct visit)
// ─────────────────────────────────────────────────────────────────────────────
async function handlePatientList(page: Page, dashName: string, isLast: boolean): Promise<void> {
  setContext({ tab: "Patient List" });
  await waitForGrid(page, CONTENT_MS);
  await page.waitForTimeout(600);
  await captureKPIWidgets(page);

  const urlBefore = page.url();
  const patClicked = await clickPatientIdCell(page);

  if (!patClicked) { console.log("  ℹ No patient ID cells"); return; }
  console.log(`  🖱 Patient ID: "${patClicked}"`);

  const nav = await page.waitForFunction((u: string) => location.href !== u, urlBefore,
    { timeout: NAV_MS, polling: 300 }).then(() => true).catch(() => false);
  if (!nav) { console.warn("  ⚠ Patient Card nav failed"); return; }

  await patientCardFlow(page, `${dashName} > Patient Card`);

  if (isLast) {
    console.log("  ✅ Patient List (last dashboard) done");
  } else {
    console.log("  ↩ Browser back: Patient Card → Patient List");
    try { await page.goBack({ waitUntil: "domcontentloaded", timeout: 15_000 }); } catch {}
    await waitForSpinner(page, SPINNER_MS);
    await waitForGrid(page, CONTENT_MS);
    await page.waitForTimeout(600);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// DASHBOARD 2: Patients Awaiting Therapy (same as PSS)
// ─────────────────────────────────────────────────────────────────────────────
async function handlePAT(page: Page, dashName: string): Promise<void> {
  await settle(page);
  setContext({ tab: "Default" });
  await captureKPIWidgets(page);

  const showByOptions = await page.evaluate((sel: string) => {
    const el = document.querySelector<HTMLSelectElement>(sel);
    if (!el) return [] as string[];
    return Array.from(el.options).map(o => o.text.trim()).filter(Boolean);
  }, PAT_SHOWBY_SEL).catch(() => [] as string[]);

  console.log(`  📋 PAT ShowBy (${showByOptions.length}): ${showByOptions.join(" | ")}`);
  const patUrl = page.url();

  for (const opt of showByOptions) {
    console.log(`\n  🔘 PAT ShowBy → "${opt}"`);
    setContext({ tab: `${dashName} > ShowBy[${opt}]` });

    try {
      await page.locator(PAT_SHOWBY_SEL).selectOption({ label: opt });
      await settle(page, 800);
      const nodesReady = await page.waitForSelector(PAT_NODE, { timeout: CONTENT_MS })
        .then(() => true).catch(() => false);
      if (!nodesReady) continue;
      await page.waitForTimeout(500);
      await captureKPIWidgets(page);

      await drillPATNode(page, dashName, opt);

      let attempts = 0;
      while (page.url() !== patUrl && attempts < 5) {
        attempts++;
        await clickBackArrow(page, `PAT-recover-${attempts}`);
        await waitForSpinner(page, SPINNER_MS);
        await page.waitForTimeout(800);
      }
      await settle(page);
    } catch (err) {
      if (err instanceof ProceedToNextDashboard) throw err;
      console.warn(`  ⚠ PAT "${opt}": ${(err as Error).message}`);
      if (page.url() !== patUrl) {
        await clickBackArrow(page, "PAT-err-recover").catch(() => {});
        await page.waitForTimeout(800);
      }
    }
  }
}

async function drillPATNode(page: Page, dashName: string, showByLabel: string): Promise<void> {
  const nodeClicked = await page.evaluate((sel: string) => {
    const nodes = Array.from(document.querySelectorAll<SVGCircleElement>(sel));
    for (const n of nodes) {
      const b = n.getBoundingClientRect();
      if (b.width > 0 && b.height > 0) {
        n.scrollIntoView({ block: "center" });
        n.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
        return true;
      }
    }
    return false;
  }, PAT_NODE).catch(() => false);

  if (!nodeClicked) { console.log("  ℹ No treeCircle nodes"); return; }

  await page.waitForTimeout(3_000);
  const popupReady = await page.waitForSelector(PAT_POPUP, { timeout: PAT_POPUP_MS })
    .then(() => true).catch(() => false);
  if (!popupReady) { await page.keyboard.press("Escape").catch(() => {}); return; }

  await page.evaluate(() => {
    const icon = document.querySelector(
      'mat-icon[data-mat-icon-name="gridload_circle"], mat-icon[data-mat-icon-name="expand_more"]'
    ) as HTMLElement | null;
    if (icon) icon.click();
  }).catch(() => {});
  await page.waitForTimeout(3_000);
  await captureKPIWidgets(page);

  const patientsLink = page.locator(PAT_PATIENTS_LNK).first();
  const linkVisible = await patientsLink.waitFor({ state: "visible", timeout: PAT_POPUP_MS })
    .then(() => true).catch(() => false);
  if (!linkVisible) { await page.keyboard.press("Escape").catch(() => {}); return; }

  await page.waitForTimeout(400);
  await captureKPIWidgets(page);

  const patUrl = page.url();
  await patientsLink.click({ force: true });

  const navigated = await page.waitForFunction(
    (u: string) => location.href !== u, patUrl,
    { timeout: NAV_MS, polling: 300 }
  ).then(() => true).catch(() => false);
  if (!navigated) return;

  setContext({ tab: `${dashName} > ShowBy[${showByLabel}] > Patient List` });
  await patientListFlow(page, `${dashName} > ShowBy[${showByLabel}]`);
}

// ─────────────────────────────────────────────────────────────────────────────
// DASHBOARD 3: KPI Dashboard
// ─────────────────────────────────────────────────────────────────────────────
async function handleKPIDashboard(page: Page, dashName: string): Promise<void> {
  await settle(page);
  setContext({ tab: `${dashName} > Default` });
  await captureKPIWidgets(page);

  let tabNames: string[] = [];
  try {
    await page.waitForSelector(KPI_TAB_SEL, { timeout: TAB_MS });
    const count = await page.locator(KPI_TAB_SEL).count();
    for (let i = 0; i < count; i++) {
      const name = (await page.locator(KPI_TAB_SEL).nth(i)
        .innerText({ timeout: 1_500 }).catch(() => "")).trim();
      if (name) tabNames.push(name);
    }
  } catch {}

  if (!tabNames.length) tabNames = ["Overview", "Adherence", "Cancelled Patients %"];
  console.log(`  🗂  KPI tabs: ${tabNames.join(" | ")}`);

  for (const tabName of tabNames) {
    console.log(`\n  📑 KPI tab: "${tabName}"`);
    setContext({ tab: `${dashName} > ${tabName}` });

    try {
      const clicked = await page.evaluate((want: string) => {
        const tabs = Array.from(document.querySelectorAll<HTMLElement>('.mat-tab-label'));
        const t = tabs.find(el => (el.textContent || "").trim() === want);
        if (t) { t.click(); return true; }
        return false;
      }, tabName).catch(() => false);
      if (!clicked) continue;

      console.log(`    ⏳ Waiting for "${tabName}" content to fully load...`);
      await waitForSpinner(page, 30_000);
      await page.waitForTimeout(2_000);

      try {
        await page.waitForFunction(() => {
          const svgs = document.querySelectorAll('svg');
          for (const svg of svgs) {
            if (svg.getBoundingClientRect().height > 50) return true;
          }
          const grid = document.querySelectorAll('.ag-row, .ag-cell-value');
          if (grid.length > 0) return true;
          const kpi = document.querySelectorAll('.kpi_1_value, .kpi2Values, mat-card');
          if (kpi.length > 0) return true;
          return false;
        }, { timeout: 25_000, polling: 500 });
      } catch {
        console.log(`    ℹ No visual content detected — capturing anyway`);
      }

      try { await page.waitForLoadState("networkidle", { timeout: 20_000 }); } catch {}
      await page.waitForTimeout(2_000);
      await captureKPIWidgets(page);
      console.log(`    ✅ "${tabName}" content loaded and captured`);

      const lower = tabName.toLowerCase();
      if (lower.includes("adherence")) {
        await handleKPIAdherence(page, dashName, tabName);
      } else if (lower.includes("cancelled")) {
        await handleKPICancelledPatients(page, dashName, tabName);
      } else if (lower.includes("hub") || lower.includes("adoption")) {
        await handleKPIHubAdoption(page, dashName, tabName);
      }
    } catch (err) {
      if (err instanceof ProceedToNextDashboard) throw err;
      console.warn(`  ⚠ KPI tab "${tabName}": ${(err as Error).message}`);
    }
  }
}

/**
 * Adherence tab: lasso on bubble chart → Apply Filter → grid expand
 * Uses rect.lasso-background + g.bubble-group — confirmed working with rectangle pattern.
 */
async function handleKPIAdherence(page: Page, dashName: string, tabName: string): Promise<void> {
  const showByOptions = await page.evaluate(() => {
    const nativeSel = document.querySelector<HTMLSelectElement>('select.sort_by_select, select[name*="sortBy"]');
    if (nativeSel) return Array.from(nativeSel.options).map(o => o.text.trim()).filter(Boolean);
    return [] as string[];
  }).catch(() => [] as string[]);

  console.log(`  📋 Adherence ShowBy: ${showByOptions.length ? showByOptions.join(" | ") : "(none found)"}`);

  async function performAdherenceLasso(showByLabel: string): Promise<void> {
    console.log(`  🖱 Performing lasso on bubble chart (ShowBy: ${showByLabel})...`);
    try {
      await page.waitForTimeout(2_000);
      const lassoRect = page.locator('rect.lasso-background').first();
      const lassoBox = await lassoRect.boundingBox().catch(() => null);

      if (!lassoBox || lassoBox.width < 50) {
        console.log("  ℹ rect.lasso-background not found — skipping");
        return;
      }

      const bubblePositions = await page.evaluate(() => {
        const bubbles = Array.from(document.querySelectorAll<SVGGElement>('g.bubble-group'));
        const positions: Array<{ x: number; y: number }> = [];
        for (const b of bubbles) {
          const rect = b.getBoundingClientRect();
          if (rect.width > 0 && rect.height > 0) {
            positions.push({ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 });
          }
          if (positions.length >= 5) break;
        }
        return positions;
      }).catch(() => []);

      let startX: number, startY: number, endX: number, endY: number;
      if (bubblePositions.length >= 2) {
        const xs = bubblePositions.map(p => p.x);
        const ys = bubblePositions.map(p => p.y);
        startX = Math.min(...xs) - 20;
        startY = Math.min(...ys) - 20;
        endX   = Math.max(...xs) + 20;
        endY   = Math.max(...ys) + 20;
        console.log(`  📍 Found ${bubblePositions.length} bubbles`);
      } else {
        startX = lassoBox.x + lassoBox.width * 0.15;
        startY = lassoBox.y + lassoBox.height * 0.2;
        endX   = lassoBox.x + lassoBox.width * 0.75;
        endY   = lassoBox.y + lassoBox.height * 0.8;
        console.log("  ℹ Few bubbles — using center of chart");
      }

      // Dispatch mouse events directly on rect.lasso-background element
      // (same pattern as working HUB Adoption — Playwright's page.mouse
      // dispatches at document level which the chart library doesn't receive)
      const lassoFired = await page.evaluate(({ sx, sy, ex, ey }: { sx: number; sy: number; ex: number; ey: number }) => {
        const bg = document.querySelector<SVGRectElement>('rect.lasso-background');
        if (!bg) return false;
        const fire = (type: string, cx: number, cy: number) => {
          bg.dispatchEvent(new MouseEvent(type, {
            bubbles: true, cancelable: true, view: window,
            clientX: cx, clientY: cy, screenX: cx, screenY: cy,
            button: 0, buttons: type === 'mouseup' ? 0 : 1,
          }));
        };
        fire('mousedown', sx, sy);
        const steps = 8;
        // top edge: start → top-right
        for (let i = 1; i <= steps; i++) fire('mousemove', sx + (ex - sx) * (i / steps), sy);
        // right edge: top-right → bottom-right
        for (let i = 1; i <= steps; i++) fire('mousemove', ex, sy + (ey - sy) * (i / steps));
        // bottom edge: bottom-right → bottom-left
        for (let i = 1; i <= steps; i++) fire('mousemove', ex - (ex - sx) * (i / steps), ey);
        // left edge: bottom-left → back to start
        for (let i = 1; i <= steps; i++) fire('mousemove', sx, ey - (ey - sy) * (i / steps));
        fire('mouseup', ex, ey);
        return true;
      }, { sx: startX, sy: startY, ex: endX, ey: endY }).catch(() => false);

      console.log(`  ${lassoFired ? '✅' : '⚠'} Adherence lasso DOM dispatch: ${lassoFired ? 'done' : 'failed'}`);

      // Fallback: if DOM dispatch didn't work, try Playwright mouse
      if (!lassoFired) {
        await page.mouse.move(startX, startY);
        await page.waitForTimeout(300);
        await page.mouse.down();
        await page.waitForTimeout(100);
        await page.mouse.move(endX, startY, { steps: 8 });
        await page.mouse.move(endX, endY, { steps: 8 });
        await page.mouse.move(startX, endY, { steps: 8 });
        await page.mouse.move(startX, startY, { steps: 8 });
        await page.waitForTimeout(100);
        await page.mouse.up();
        console.log("  ✅ Adherence lasso Playwright fallback completed");
      }

      await page.waitForTimeout(2_000);
      await captureKPIWidgets(page);

      const applyBtn = page.locator('button').filter({ hasText: 'Apply Filter' }).first();
      const applyVisible = await applyBtn.isVisible({ timeout: LASSO_MS }).catch(() => false);

      if (applyVisible) {
        console.log("  🖱 Clicking 'Apply Filter'");
        await applyBtn.click({ force: true });
        await settle(page, 1_000);
        await captureKPIWidgets(page);

        const expandCount = await page.locator(KPI_GRID_EXPAND).count().catch(() => 0);
        if (expandCount > 0) {
          console.log(`  ▶ Clicking first expand arrow`);
          setContext({ tab: `${dashName} > ${tabName} > ShowBy[${showByLabel}] > Grid Expand` });
          await page.evaluate((sel: string) => {
            const arrows = Array.from(document.querySelectorAll<HTMLElement>(sel));
            if (arrows.length > 0) { arrows[0].scrollIntoView({ block: "center" }); arrows[0].click(); }
          }, KPI_GRID_EXPAND).catch(() => {});
          await settle(page, 800);
          await captureKPIWidgets(page);
        }
      } else {
        console.log("  ℹ Apply Filter not visible");
      }

      const resetBtn = page.locator('button').filter({ hasText: 'Reset selection' }).first();
      if (await resetBtn.isVisible({ timeout: 2_000 }).catch(() => false)) {
        await resetBtn.click({ force: true }).catch(() => {});
        await page.waitForTimeout(500);
      }
    } catch (err) {
      console.warn(`  ⚠ Adherence lasso failed: ${(err as Error).message}`);
    }
  }

  const defaultLabel = showByOptions.length > 0 ? showByOptions[0] : "Default";
  setContext({ tab: `${dashName} > ${tabName} > ShowBy[${defaultLabel}]` });
  await performAdherenceLasso(defaultLabel);

  for (let i = 1; i < showByOptions.length; i++) {
    const opt = showByOptions[i];
    console.log(`\n  🔘 Adherence ShowBy → "${opt}"`);
    setContext({ tab: `${dashName} > ${tabName} > ShowBy[${opt}]` });
    try {
      await page.locator('select.sort_by_select, select[name*="sortBy"]').first()
        .selectOption({ label: opt });
      await waitForSpinner(page, 20_000);
      try { await page.waitForLoadState("networkidle", { timeout: 15_000 }); } catch {}
      await page.waitForTimeout(1_500);
      await captureKPIWidgets(page);
      await performAdherenceLasso(opt);
    } catch (err) {
      console.warn(`  ⚠ ShowBy "${opt}": ${(err as Error).message}`);
    }
  }
}

/**
 * Cancelled Patients % tab: SP/IDN toggle + state map click
 */
async function handleKPICancelledPatients(page: Page, dashName: string, tabName: string): Promise<void> {
  async function waitForTabContent(label: string): Promise<boolean> {
    console.log(`  ⏳ Waiting for ${label} content to fully render...`);
    try {
      await page.waitForFunction(() => {
        const pause = document.querySelector<HTMLElement>("div#pause");
        if (pause) {
          const s = window.getComputedStyle(pause);
          if (s.display !== "none" && s.visibility !== "hidden" && s.opacity !== "0" && pause.offsetHeight > 0) return false;
        }
        const hasKpi = document.querySelectorAll('.kpi_1_value, .kpi2Values, mat-card-title').length > 0;
        const hasSvg = Array.from(document.querySelectorAll('svg')).some(s => s.getBoundingClientRect().height > 50);
        const hasGrid = document.querySelectorAll('.ag-row, .ag-cell-value').length > 0;
        return hasKpi || hasSvg || hasGrid;
      }, { timeout: 30_000, polling: 500 });
      await waitForSpinner(page, 15_000);
      try { await page.waitForLoadState("networkidle", { timeout: 15_000 }); } catch {}
      await page.waitForTimeout(1_500);
      console.log(`  ✅ ${label} content ready`);
      return true;
    } catch {
      console.log(`  ℹ ${label} content wait timed out`);
      await page.waitForTimeout(1_000);
      return false;
    }
  }

  async function clickStateOnMap(label: string): Promise<void> {
    setContext({ tab: `${dashName} > ${tabName} > ${label} > State` });
    try {
      const stateClicked = await page.evaluate(() => {
        const texts = Array.from(document.querySelectorAll<SVGTextElement>('svg text'));
        for (const t of texts) {
          const content = (t.textContent || "").trim();
          const match = content.match(/^([A-Z]{2})\s+(\d+)$/);
          if (match && parseInt(match[2], 10) > 0) {
            const clickTarget = (t.closest("g") || t) as SVGElement;
            clickTarget.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
            return content;
          }
        }
        return null;
      }).catch(() => null);
      if (stateClicked) {
        console.log(`  🖱 Clicked state: "${stateClicked}"`);
        await waitForSpinner(page, 15_000);
        try { await page.waitForLoadState("networkidle", { timeout: 10_000 }); } catch {}
        await page.waitForTimeout(800);
        await captureKPIWidgets(page);
      } else {
        console.log(`  ℹ No clickable state on ${label} map`);
      }
    } catch (err) {
      console.warn(`  ⚠ ${label} state click: ${(err as Error).message}`);
    }
  }

  // SP view
  console.log("  📊 Cancelled Patients: SP view");
  setContext({ tab: `${dashName} > ${tabName} > SP` });
  await waitForTabContent("SP");
  await captureKPIWidgets(page);
  await clickStateOnMap("SP");

  // IDN view
  console.log("  📊 Cancelled Patients: switching to IDN toggle");
  setContext({ tab: `${dashName} > ${tabName} > IDN` });
  try {
    const idnClicked = await page.evaluate(() => {
      const tags = ['mat-button-toggle', 'button', 'span', 'div', 'a'];
      for (const tag of tags) {
        for (const el of Array.from(document.querySelectorAll<HTMLElement>(tag))) {
          const text = (el.textContent || "").trim();
          if (/^IDN\s*(\(\d+\))?$/i.test(text)) {
            const b = el.getBoundingClientRect();
            if (b.width > 0 && b.height > 0) {
              el.scrollIntoView({ block: "center" }); el.click();
              return text;
            }
          }
        }
      }
      return null;
    }).catch(() => null);
    if (idnClicked) {
      console.log(`  🖱 Clicked IDN toggle: "${idnClicked}"`);
      await waitForTabContent("IDN");
      await captureKPIWidgets(page);
      await clickStateOnMap("IDN");
    } else {
      console.log("  ℹ IDN toggle not found");
    }
  } catch (err) {
    console.warn(`  ⚠ IDN toggle: ${(err as Error).message}`);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// KPI Dashboard — HUB Adoption tab (FRM only)
// Uses rect.du-scraii-beeswarm-lasso-overlay + circle.dot — SEPARATE from Adherence lasso.
// 3-retry strategy: DOM dispatch → Playwright rectangle → diagonal drag
// ─────────────────────────────────────────────────────────────────────────────
async function handleKPIHubAdoption(page: Page, dashName: string, tabName: string): Promise<void> {
  console.log("  📊 HUB Adoption: waiting for beeswarm chart to render");
  setContext({ tab: `${dashName} > ${tabName} > Lasso` });

  try {
    await page.evaluate(() => {
      const el = document.querySelector<HTMLElement>(
        'div.du-scraii-beeswarm-chart-container, app-sankey-bees-warm-card'
      );
      if (el) el.scrollIntoView({ block: "center" });
    }).catch(() => {});
    await page.waitForTimeout(600);

    console.log("  ⏳ Waiting for beeswarm dots to appear...");
    try {
      await page.waitForFunction(() => {
        const dots = Array.from(document.querySelectorAll<SVGCircleElement>('g.beeswarm-dots circle.dot'));
        return dots.some(d => parseFloat(d.getAttribute("opacity") || "0") > 0.3);
      }, { timeout: 20_000, polling: 400 });
    } catch {
      console.log("  ℹ Beeswarm dots wait timed out — proceeding anyway");
    }
    await page.waitForTimeout(500);

    // Get swim lane + overlay + dot positions
    const laneAndOverlay = await page.evaluate(() => {
      const laneRect = document.querySelector<SVGRectElement>('rect.lane.lane-paid_claims')
        || document.querySelector<SVGRectElement>('rect.lane');
      const overlay = document.querySelector<SVGRectElement>('rect.du-scraii-beeswarm-lasso-overlay');
      if (!laneRect || !overlay) return null;

      const laneBB = laneRect.getBoundingClientRect();
      const overlayBB = overlay.getBoundingClientRect();

      const laneName = (laneRect.className.baseVal.match(/lane-([\w-]+)/) || [])[1] || "paid_claims";
      const dots = Array.from(document.querySelectorAll<SVGCircleElement>(`circle.dot.dot-lane-${laneName}`));
      const visibleDots: Array<{ vx: number; vy: number }> = [];
      for (const d of dots) {
        const opacity = parseFloat(d.getAttribute("opacity") || d.style.opacity || "1");
        if (opacity < 0.3) continue;
        const b = d.getBoundingClientRect();
        if (b.width > 0 && b.height > 0) {
          visibleDots.push({ vx: b.x + b.width / 2, vy: b.y + b.height / 2 });
        }
      }
      return {
        lane: { x: laneBB.x, y: laneBB.y, w: laneBB.width, h: laneBB.height, name: laneName },
        overlay: { x: overlayBB.x, y: overlayBB.y, w: overlayBB.width, h: overlayBB.height },
        dots: visibleDots,
      };
    }).catch(() => null);

    if (!laneAndOverlay) {
      console.log("  ℹ Could not find swim lane or overlay — skipping");
      return;
    }

    const { lane, overlay, dots } = laneAndOverlay;
    console.log(`  📍 Lane "${lane.name}": y=${Math.round(lane.y)} h=${Math.round(lane.h)}`);
    console.log(`  📍 Overlay: x=${Math.round(overlay.x)} w=${Math.round(overlay.w)}`);
    console.log(`  📍 Dots in lane: ${dots.length}`);

    // Calculate lasso within the swim lane
    let startX: number, startY: number, endX: number, endY: number;
    startY = lane.y + 2;
    endY   = lane.y + lane.h - 2;

    if (dots.length >= 2) {
      const xs = dots.map(d => d.vx);
      startX = Math.min(...xs) - 15;
      endX   = Math.max(...xs) + 15;
    } else {
      startX = overlay.x + 2;
      endX   = overlay.x + overlay.w * 0.4;
    }

    startX = Math.max(overlay.x + 2, startX);
    endX   = Math.min(overlay.x + overlay.w - 2, endX);
    if (endX - startX < 30) endX = startX + 30;

    console.log(`  🖱 Lasso rect: (${Math.round(startX)},${Math.round(startY)}) → (${Math.round(endX)},${Math.round(endY)})`);

    // ATTEMPT 1: DOM event dispatch directly on the overlay element
    const lassoFired = await page.evaluate(({ sx, sy, ex, ey }: { sx: number; sy: number; ex: number; ey: number }) => {
      const overlay = document.querySelector<SVGRectElement>('rect.du-scraii-beeswarm-lasso-overlay');
      if (!overlay) return false;
      const fire = (type: string, cx: number, cy: number) => {
        overlay.dispatchEvent(new MouseEvent(type, {
          bubbles: true, cancelable: true, view: window,
          clientX: cx, clientY: cy, screenX: cx, screenY: cy,
          button: 0, buttons: type === 'mouseup' ? 0 : 1,
        }));
      };
      fire('mousedown', sx, sy);
      const steps = 6;
      for (let i = 1; i <= steps; i++) fire('mousemove', sx + (ex - sx) * (i / steps), sy);
      for (let i = 1; i <= steps; i++) fire('mousemove', ex, sy + (ey - sy) * (i / steps));
      for (let i = 1; i <= steps; i++) fire('mousemove', ex - (ex - sx) * (i / steps), ey);
      for (let i = 1; i <= steps; i++) fire('mousemove', sx, ey - (ey - sy) * (i / steps));
      fire('mouseup', ex, ey);
      return true;
    }, { sx: startX, sy: startY, ex: endX, ey: endY }).catch(() => false);

    console.log(`  ${lassoFired ? '✅' : '⚠'} DOM dispatch: ${lassoFired ? 'done' : 'failed'}`);
    await page.waitForTimeout(2_000);
    await captureKPIWidgets(page);

    // Check for popup
    const popupSel = 'div.du-scraii-beeswarm-lasso-panel, div.cdk-overlay-pane.lasso-panel-overlay, div.du-scraii-beeswarm-lasso-panel-inner';
    let popupVisible = await page.waitForSelector(popupSel, { timeout: LASSO_MS })
      .then(() => true).catch(() => false);

    // ATTEMPT 2: Playwright mouse rectangle
    if (!popupVisible) {
      console.log("  ⚠ DOM dispatch didn't trigger popup — retrying with Playwright mouse");
      await page.mouse.move(startX, startY);
      await page.waitForTimeout(200);
      await page.mouse.down();
      await page.waitForTimeout(100);
      await page.mouse.move(endX, startY, { steps: 5 });
      await page.mouse.move(endX, endY, { steps: 5 });
      await page.mouse.move(startX, endY, { steps: 5 });
      await page.mouse.move(startX, startY, { steps: 5 });
      await page.waitForTimeout(100);
      await page.mouse.up();
      await page.waitForTimeout(2_000);
      await captureKPIWidgets(page);
      popupVisible = await page.waitForSelector(popupSel, { timeout: LASSO_MS })
        .then(() => true).catch(() => false);
    }

    // ATTEMPT 3: diagonal drag
    if (!popupVisible) {
      console.log("  ⚠ Rectangle didn't work — retrying with diagonal drag");
      await page.mouse.move(startX, startY);
      await page.waitForTimeout(300);
      await page.mouse.down();
      await page.waitForTimeout(100);
      const STEPS = 20;
      for (let i = 1; i <= STEPS; i++) {
        const t = i / STEPS;
        await page.mouse.move(startX + (endX - startX) * t, startY + (endY - startY) * t);
        if (i % 4 === 0) await page.waitForTimeout(50);
      }
      await page.waitForTimeout(200);
      await page.mouse.up();
      await page.waitForTimeout(2_000);
      await captureKPIWidgets(page);
      popupVisible = await page.waitForSelector(popupSel, { timeout: LASSO_MS })
        .then(() => true).catch(() => false);
    }

    if (popupVisible) {
      console.log("  ✅ Beeswarm lasso popup appeared");
      await page.waitForTimeout(500);
      await captureKPIWidgets(page);

      const navBtn = page.locator(
        'button.du-scraii-beeswarm-lasso-nav-icon, button[title="Navigate to Patient List"]'
      ).first();
      const navVisible = await navBtn.isVisible({ timeout: 5_000 }).catch(() => false);

      if (navVisible) {
        console.log("  🖱 Clicking navigate arrow → Patient List popup");
        await navBtn.click({ force: true });
        await page.waitForTimeout(1_500);
        await waitForSpinner(page, SPINNER_MS);
        try { await page.waitForLoadState("networkidle", { timeout: 15_000 }); } catch {}
        await page.waitForTimeout(1_000);
        await captureKPIWidgets(page);
        console.log("  ✅ Patient List popup captured (no drill-down)");

        await page.keyboard.press("Escape").catch(() => {});
        await page.waitForTimeout(800);
        const stillOpen = await page.locator(popupSel).isVisible({ timeout: 1_000 }).catch(() => false);
        if (stillOpen) {
          await page.mouse.click(10, 10).catch(() => {});
          await page.waitForTimeout(500);
        }
      } else {
        console.log("  ℹ Navigate arrow not found in popup");
        await page.keyboard.press("Escape").catch(() => {});
      }
    } else {
      console.log("  ℹ Beeswarm lasso popup did not appear after 3 attempts");
    }
  } catch (err) {
    console.warn(`  ⚠ HUB Adoption lasso: ${(err as Error).message}`);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// DASHBOARD 4: Extracts
// ─────────────────────────────────────────────────────────────────────────────
async function handleExtracts(page: Page, dashName: string): Promise<void> {
  await waitForSpinner(page, EXTRACTS_MS);
  await waitForContentReady(page, EXTRACTS_MS);
  await page.waitForTimeout(800);
  setContext({ tab: "Default" });
  await captureKPIWidgets(page);

  let tabNames: string[] = [];
  try {
    await page.waitForSelector(EXTRACTS_TAB_SEL, { timeout: 15_000 });
    const count = await page.locator(EXTRACTS_TAB_SEL).count();
    for (let i = 0; i < count; i++) {
      const name = (await page.locator(EXTRACTS_TAB_SEL).nth(i)
        .innerText({ timeout: 2_000 }).catch(() => "")).trim();
      if (name) tabNames.push(name);
    }
  } catch {}

  if (!tabNames.length) tabNames = ["Status", "Dispense"];
  console.log(`  🗂  Extracts tabs: ${tabNames.join(" | ")}`);

  for (const tabName of tabNames) {
    console.log(`\n    📑 Extracts: "${tabName}"`);
    setContext({ tab: `${dashName} > ${tabName}` });
    try {
      const clicked = await page.evaluate((want: string) => {
        const tabs = Array.from(document.querySelectorAll<HTMLElement>('.mat-tab-label'));
        const t = tabs.find(el => (el.textContent || "").trim() === want);
        if (t) { t.click(); return true; }
        return false;
      }, tabName).catch(() => false);
      if (!clicked) continue;

      const isDispense = tabName.toLowerCase().includes("dispense");
      const tabTimeout = isDispense ? 180_000 : EXTRACTS_MS;
      console.log(`    ⏳ Waiting for "${tabName}" APIs (timeout: ${tabTimeout / 1000}s)...`);

      await waitForSpinner(page, tabTimeout);
      try { await page.waitForLoadState("networkidle", { timeout: tabTimeout }); } catch {}
      await waitForContentReady(page, tabTimeout);

      if (isDispense) {
        console.log(`    ⏳ Dispense: second networkidle pass...`);
        await page.waitForTimeout(3_000);
        try { await page.waitForLoadState("networkidle", { timeout: 60_000 }); } catch {}
        await page.waitForTimeout(3_000);
      } else {
        await page.waitForTimeout(2_000);
      }

      await captureKPIWidgets(page);
      console.log(`    ✅ "${tabName}" captured`);
    } catch (err) {
      if (err instanceof ProceedToNextDashboard) throw err;
      console.warn(`    ⚠ Extracts "${tabName}": ${(err as Error).message}`);
    }
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// DASHBOARD: SOC Patient List (Glaukos — capture only)
// ─────────────────────────────────────────────────────────────────────────────
async function handleSocPatientList(page: Page, dashName: string): Promise<void> {
  setContext({ tab: "SOC Patient List" });
  await settle(page);
  await captureKPIWidgets(page);
  console.log(`  ✅ SOC Patient List captured — next dashboard`);
}

// ─────────────────────────────────────────────────────────────────────────────
// DASHBOARD: SOC List (Glaukos)
// ShowBy State → click dark-blue state → Sites List expand/capture/minimize
// ShowBy SOC   → click highest-value bubble → Sites List expand/capture/minimize
// ─────────────────────────────────────────────────────────────────────────────

async function getSocShowByOptions(page: Page): Promise<string[]> {
  return page.evaluate((sel: string) => {
    const native = document.querySelector<HTMLSelectElement>(sel);
    if (native) return Array.from(native.options).map(o => o.text.trim()).filter(Boolean);
    return [] as string[];
  }, SOC_SHOWBY_SEL).catch(() => [] as string[]);
}

async function selectSocShowBy(page: Page, label: string): Promise<boolean> {
  try {
    const native = page.locator(SOC_SHOWBY_SEL).first();
    if (await native.isVisible({ timeout: 4_000 }).catch(() => false)) {
      await native.selectOption({ label });
      return true;
    }
    const matSel = page.locator("mat-select.sort_by_select").first();
    if (await matSel.isVisible({ timeout: 2_000 }).catch(() => false)) {
      await matSel.click({ force: true });
      await page.locator("mat-option").filter({ hasText: label }).first().click({ force: true });
      return true;
    }
  } catch {}
  return false;
}

async function waitForSocMap(page: Page): Promise<void> {
  await page.waitForSelector(SOC_MAP_SEL, { timeout: CONTENT_MS }).catch(() => {});
  await page.waitForTimeout(1_500);
}

async function clickSocMapState(page: Page): Promise<{ label: string; x: number; y: number } | null> {
  return page.evaluate(() => {
    const fire = (x: number, y: number) => {
      const canvas = document.querySelector<HTMLCanvasElement>(
        "duc-us-map canvas.overlay, #territory-map canvas.overlay"
      );
      if (canvas) {
        canvas.dispatchEvent(new MouseEvent("click", {
          bubbles: true, cancelable: true, view: window, clientX: x, clientY: y,
        }));
      }
      const hit = document.elementFromPoint(x, y) as HTMLElement | null;
      hit?.dispatchEvent(new MouseEvent("click", {
        bubbles: true, cancelable: true, view: window, clientX: x, clientY: y,
      }));
    };

    type Candidate = { label: string; x: number; y: number; score: number };
    const candidates: Candidate[] = [];

    for (const path of Array.from(document.querySelectorAll<SVGPathElement>(
      "duc-us-map path, #territory-map path, svg path"
    ))) {
      const b = path.getBoundingClientRect();
      if (b.width < 25 || b.height < 25) continue;
      const fill = (path.getAttribute("fill") || window.getComputedStyle(path).fill || "").toLowerCase();
      let score = 0;
      const rgb = fill.match(/rgb\((\d+),\s*(\d+),\s*(\d+)\)/);
      if (rgb) {
        const [, r, g, bl] = rgb.map(Number);
        if (bl > r + 30 && bl > g + 10) score += (bl - Math.min(r, g)) * 2;
      } else if (fill.includes("#") && !fill.includes("fff") && !fill.includes("f5f")) {
        score += 40;
      }
      if (score > 20) {
        candidates.push({ label: "dark-state", x: b.left + b.width / 2, y: b.top + b.height / 2, score });
      }
    }

    for (const t of Array.from(document.querySelectorAll<SVGTextElement>(
      "duc-us-map text, #territory-map text, svg text"
    ))) {
      const content = (t.textContent || "").trim();
      const m = content.match(/^([A-Z]{2})\s+(\d+)$/);
      if (!m) continue;
      const count = parseInt(m[2], 10);
      const b = t.getBoundingClientRect();
      if (b.width <= 0) continue;
      const g = t.closest("g") as SVGGElement | null;
      let score = count;
      if (g) {
        const path = g.querySelector("path");
        const fill = path?.getAttribute("fill") || "";
        if (/rgb\(.*\)/.test(fill) || fill.includes("#")) score += 50;
      }
      candidates.push({
        label: content, x: b.left + b.width / 2, y: b.top + b.height / 2, score: score + count,
      });
    }

    if (!candidates.length) return null;
    candidates.sort((a, b) => b.score - a.score);
    const pick = candidates[0];
    fire(pick.x, pick.y);
    const g = document.elementsFromPoint(pick.x, pick.y)
      .find(el => el.tagName === "g" || el.tagName === "path") as SVGElement | undefined;
    g?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
    return { label: pick.label, x: pick.x, y: pick.y };
  }).catch(() => null);
}

async function clickSocMapBubble(page: Page): Promise<{ label: string; x: number; y: number } | null> {
  return page.evaluate(() => {
    const fire = (x: number, y: number) => {
      const canvas = document.querySelector<HTMLCanvasElement>(
        "duc-us-map canvas.overlay, #territory-map canvas.overlay"
      );
      if (canvas) {
        canvas.dispatchEvent(new MouseEvent("click", {
          bubbles: true, cancelable: true, view: window, clientX: x, clientY: y,
        }));
      }
      const hit = document.elementFromPoint(x, y) as HTMLElement | null;
      hit?.dispatchEvent(new MouseEvent("click", {
        bubbles: true, cancelable: true, view: window, clientX: x, clientY: y,
      }));
    };

    type Bubble = { label: string; value: number; x: number; y: number };
    const bubbles: Bubble[] = [];

    for (const g of Array.from(document.querySelectorAll<SVGGElement>(
      "duc-us-map g, #territory-map g, svg g"
    ))) {
      const circle = g.querySelector("circle");
      const textEl = g.querySelector("text");
      if (!circle || !textEl) continue;
      const label = (textEl.textContent || "").trim();
      const value = parseInt(label.replace(/[^\d]/g, ""), 10);
      if (!value || value < 2) continue;
      const b = circle.getBoundingClientRect();
      if (b.width < 8) continue;
      bubbles.push({ label, value, x: b.left + b.width / 2, y: b.top + b.height / 2 });
    }

    for (const t of Array.from(document.querySelectorAll<SVGTextElement>(
      "duc-us-map text, #territory-map text, svg text"
    ))) {
      const label = (t.textContent || "").trim();
      if (!/^\d{1,3}$/.test(label)) continue;
      const value = parseInt(label, 10);
      if (value < 10) continue;
      const b = t.getBoundingClientRect();
      if (b.width <= 0) continue;
      bubbles.push({ label, value, x: b.left + b.width / 2, y: b.top + b.height / 2 });
    }

    if (!bubbles.length) return null;
    bubbles.sort((a, b) => b.value - a.value);
    const pick = bubbles[0];
    fire(pick.x, pick.y);
    return { label: `${pick.label} (${pick.value})`, x: pick.x, y: pick.y };
  }).catch(() => null);
}

async function waitForSocSitesGrid(page: Page): Promise<boolean> {
  try {
    await page.waitForFunction(() => {
      const rows = document.querySelectorAll(".ag-row .ag-cell-value");
      return rows.length >= 3;
    }, { timeout: CONTENT_MS, polling: 400 });
    await page.evaluate(() => {
      const panel = Array.from(document.querySelectorAll<HTMLElement>("mat-card, div"))
        .find(el => /sites\s+list/i.test(el.innerText || "") && el.querySelector(".ag-root"));
      (panel || document.querySelector(".ag-root-wrapper"))?.scrollIntoView({ block: "start" });
    });
    await waitForSpinner(page, SPINNER_MS);
    await page.waitForTimeout(1_500);
    return true;
  } catch {
    console.log("  ℹ Sites List grid not detected");
    return false;
  }
}

async function clickSocSitesExpandIcon(page: Page): Promise<boolean> {
  const pos = await page.evaluate(() => {
    const findIcon = (root: ParentNode): HTMLElement | null => {
      for (const el of Array.from(root.querySelectorAll<HTMLElement>("mat-card, div"))) {
        const text = (el.innerText || "").slice(0, 120);
        if (!/sites\s+list/i.test(text)) continue;
        const icon = el.querySelector<HTMLElement>('[data-mat-icon-name="gridload_circle"]');
        if (icon) return icon;
      }
      return null;
    };

    let icon = findIcon(document.body);
    if (!icon) {
      const icons = Array.from(document.querySelectorAll<HTMLElement>('[data-mat-icon-name="gridload_circle"]'));
      icon = icons[icons.length - 1] || null;
    }
    if (!icon) return null;

    icon.scrollIntoView({ block: "center" });
    icon.click();
    const svg = icon.querySelector("svg");
    if (svg) (svg as unknown as HTMLElement).click();

    const b = icon.getBoundingClientRect();
    if (b.width <= 0) return null;
    return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
  }).catch(() => null);

  if (!pos) return false;
  await page.mouse.click(pos.x, pos.y);
  return true;
}

async function expandCaptureMinimizeSocGrid(page: Page, context: string): Promise<void> {
  setContext({ tab: `${context} > Sites List` });
  await captureKPIWidgets(page);

  const expanded = await clickSocSitesExpandIcon(page);
  if (!expanded) {
    console.log("  ℹ Sites List expand icon not found");
    return;
  }

  console.log("  🔲 Sites List: expanded");
  setContext({ tab: `${context} > Sites List > Expand` });
  await waitForSpinner(page, SPINNER_MS);
  await page.waitForTimeout(3_000);
  await captureKPIWidgets(page);

  const minimized = await clickSocSitesExpandIcon(page);
  if (minimized) {
    console.log("  🔲 Sites List: minimized");
    await page.waitForTimeout(1_000);
  }
}

async function runSocListShowByFlow(
  page: Page,
  dashName: string,
  showByLabel: string,
  mode: "state" | "bubble"
): Promise<void> {
  console.log(`\n  🔘 SOC List ShowBy → "${showByLabel}" (${mode})`);
  setContext({ tab: `${dashName} > ShowBy[${showByLabel}]` });

  const selected = await selectSocShowBy(page, showByLabel);
  if (selected) {
    await waitForSpinner(page, SPINNER_MS);
    await waitForSocMap(page);
    await captureKPIWidgets(page);
  }

  const mapClick = mode === "state"
    ? await clickSocMapState(page)
    : await clickSocMapBubble(page);

  if (mapClick) {
    console.log(`  🖱 Map click: "${mapClick.label}"`);
    await page.mouse.click(mapClick.x, mapClick.y).catch(() => {});
    await waitForSpinner(page, SPINNER_MS);
    await page.waitForTimeout(2_500);
  } else {
    console.log(`  ℹ No ${mode} target on map`);
    return;
  }

  const gridReady = await waitForSocSitesGrid(page);
  if (!gridReady) return;

  await expandCaptureMinimizeSocGrid(page, `${dashName} > ShowBy[${showByLabel}]`);
}

async function handleSocList(page: Page, dashName: string): Promise<void> {
  setContext({ tab: "SOC List" });
  await settle(page);
  await captureKPIWidgets(page);
  await waitForSocMap(page);

  const showByOptions = await getSocShowByOptions(page);
  console.log(`  📋 SOC List ShowBy (${showByOptions.length}): ${showByOptions.join(" | ") || "(default State)"}`);

  const stateLabel = showByOptions.find(o => /state/i.test(o)) ?? showByOptions[0] ?? "State";
  const socLabel = showByOptions.find(o => /^soc$/i.test(o.trim()))
    ?? showByOptions.find((o, i) => i > 0 && !/state/i.test(o));

  await runSocListShowByFlow(page, dashName, stateLabel, "state");

  if (socLabel) {
    await runSocListShowByFlow(page, dashName, socLabel, "bubble");
  } else {
    console.log("  ℹ SOC ShowBy option not found — State flow only");
  }

  console.log(`  ✅ SOC List complete — next dashboard`);
}

// DASHBOARD 5: Prescriber List
// ─────────────────────────────────────────────────────────────────────────────
async function handlePrescriberList(page: Page, dashName: string): Promise<void> {
  await settle(page);
  setContext({ tab: "Prescriber List" });
  await waitForGrid(page, CONTENT_MS);
  await page.waitForTimeout(600);
  await captureKPIWidgets(page);

  const urlBefore = page.url();
  const prescClicked = await page.evaluate(() => {
    const selectors = [
      '.ag-row-first a',
      '.ag-row[row-index="0"] a',
      'div[col-id*="name"] a',
      'div[col-id*="prescriber"] a',
      '.ag-cell a',
      'div.song-name',
    ];
    for (const sel of selectors) {
      const links = Array.from(document.querySelectorAll<HTMLElement>(sel));
      for (const link of links) {
        const b = link.getBoundingClientRect();
        if (b.width > 0 && b.height > 0 && (link.textContent || "").trim().length > 1) {
          link.scrollIntoView({ block: "center" });
          link.click();
          return (link.textContent || "").trim();
        }
      }
    }
    return null;
  }).catch(() => null);

  if (!prescClicked) { console.log("  ℹ No prescriber name links found"); return; }
  console.log(`  🖱 Clicked prescriber: "${prescClicked}"`);

  const navigated = await page.waitForFunction(
    (u: string) => {
      if (location.href !== u) return true;
      const h = document.querySelector("span.nameOfThePageIN, span.nameOfThePage, h1");
      return !!h && /prescriber card/i.test((h.textContent || ""));
    },
    urlBefore,
    { timeout: NAV_MS, polling: 300 }
  ).then(() => true).catch(() => false);

  if (!navigated) { console.warn("  ⚠ Prescriber Card navigation failed"); return; }
  console.log("  ✅ Navigated to Prescriber Card");
  setContext({ tab: `${dashName} > Prescriber Card` });

  await settle(page);
  await captureKPIWidgets(page);

  const hasPatientGrid = await page.waitForSelector(
    'div[col-id*="patient_id"], .ag-row a, .ag-cell-value', { timeout: CONTENT_MS }
  ).then(() => true).catch(() => false);

  if (hasPatientGrid) {
    console.log("  📋 Prescriber Card: Patient List found");
    const pcUrlBefore = page.url();
    const patClicked = await clickPatientIdCell(page);

    if (patClicked) {
      console.log(`  🖱 Patient ID: "${patClicked}"`);
      const nav2 = await page.waitForFunction(
        (u: string) => location.href !== u, pcUrlBefore,
        { timeout: NAV_MS, polling: 300 }
      ).then(() => true).catch(() => false);

      if (nav2) {
        await patientCardFlow(page, `${dashName} > Prescriber Card > Patient Card`);
        try { await page.goBack({ waitUntil: "domcontentloaded", timeout: 15_000 }); } catch {}
        await waitForSpinner(page, SPINNER_MS);
        await page.waitForTimeout(800);
      }
    }
  } else {
    console.log("  ℹ No Patient List on Prescriber Card");
  }

  setContext({ tab: "Prescriber List" });
  try { await page.goBack({ waitUntil: "domcontentloaded", timeout: 15_000 }); } catch {}
  await waitForSpinner(page, SPINNER_MS);
  await page.waitForTimeout(800);
}

// ─────────────────────────────────────────────────────────────────────────────
// DASHBOARD 6: Loopback
// ─────────────────────────────────────────────────────────────────────────────
async function handleLoopback(page: Page, dashName: string): Promise<void> {
  await settle(page, 1_000);
  setContext({ tab: "Default" });
  await captureKPIWidgets(page);

  let tabNames: string[] = [];
  try {
    await page.waitForSelector(LOOPBACK_TAB_SEL, { timeout: TAB_MS });
    const count = await page.locator(LOOPBACK_TAB_SEL).count();
    for (let i = 0; i < count; i++) {
      const name = (await page.locator(LOOPBACK_TAB_SEL).nth(i)
        .innerText({ timeout: 2_000 }).catch(() => "")).trim();
      if (name) tabNames.push(name);
    }
  } catch {}

  console.log(`  🗂  Loopback tabs (${tabNames.length}): ${tabNames.join(" | ")}`);

  for (const tabName of tabNames) {
    console.log(`\n    📑 Loopback: "${tabName}"`);
    setContext({ tab: `${dashName} > ${tabName}` });
    try {
      const clicked = await page.evaluate((want: string) => {
        const tabs = Array.from(document.querySelectorAll<HTMLElement>('.mat-tab-label'));
        const t = tabs.find(el => (el.textContent || "").trim() === want);
        if (t) { t.click(); return true; }
        return false;
      }, tabName).catch(() => false);
      if (!clicked) continue;

      console.log(`    ⏳ Waiting for "${tabName}" APIs to finish loading...`);
      await waitForSpinner(page, 30_000);
      try { await page.waitForLoadState("networkidle", { timeout: 30_000 }); } catch {}
      await waitForContentReady(page, 30_000);
      await page.waitForTimeout(3_000);
      // Second networkidle pass — catches late-arriving API responses
      try { await page.waitForLoadState("networkidle", { timeout: 15_000 }); } catch {}
      await page.waitForTimeout(2_000);
      await captureKPIWidgets(page);
      console.log(`    ✅ "${tabName}" loaded and captured`);
    } catch (err) {
      if (err instanceof ProceedToNextDashboard) throw err;
      console.warn(`    ⚠ Loopback "${tabName}": ${(err as Error).message}`);
    }
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Dashboard dispatcher
// ─────────────────────────────────────────────────────────────────────────────
async function handleDashboard(page: Page, dashName: string, isLast: boolean): Promise<void> {
  await page.waitForTimeout(800);
  await settle(page);
  await captureKPIWidgets(page);

  const lower = dashName.toLowerCase();

  if (lower.includes("patient awaiting") || lower.includes("awaiting therapy")) {
    await handlePAT(page, dashName);
  } else if (lower.includes("soc patient list")) {
    await handleSocPatientList(page, dashName);
  } else if (lower.includes("soc list")) {
    await handleSocList(page, dashName);
  } else if (lower.includes("prescriber")) {
    await handlePrescriberList(page, dashName);
  } else if (lower.includes("patient list")) {
    await handlePatientList(page, dashName, isLast);
  } else if (lower.includes("kpi dashboard") || lower.includes("kpi")) {
    await handleKPIDashboard(page, dashName);
  } else if (lower.includes("extracts")) {
    await handleExtracts(page, dashName);
  } else if (lower.includes("loopback")) {
    await handleLoopback(page, dashName);
  } else {
    console.log(`  ℹ Unknown dashboard — generic capture`);
    await captureKPIWidgets(page);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Module entry point
// ─────────────────────────────────────────────────────────────────────────────
export async function exploreFRMSales(page: Page, mod: ModuleConfig): Promise<void> {
  console.log(`\n╔══════════════════════════╗\n║  MODULE: ${mod.name.padEnd(15)}║\n╚══════════════════════════╝`);

  const opened = await openModule(page, mod);
  if (!opened) { console.warn(`⏭ Cannot open ${mod.name}`); return; }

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
      const ok = await openModule(page, mod);
      if (!ok) break;
      await page.waitForSelector(ALL_OPEN_BTNS, { timeout: 10_000 }).catch(() => {});
    }

    const cur = await page.locator(ALL_OPEN_BTNS).count();
    if (d >= cur) { console.warn(`  ⚠ Dashboard ${d + 1} not found`); break; }

    let dashName = await getDashboardName(page, d);
    const btn = page.locator(ALL_OPEN_BTNS).nth(d);

    try {
      await btn.scrollIntoViewIfNeeded();
      await btn.waitFor({ state: "visible", timeout: 5_000 });
      await btn.click({ force: true });
    } catch (err) {
      console.error(`  ❌ Cannot open dashboard ${d + 1}: ${(err as Error).message}`);
      continue;
    }

    await waitForDashboardLoad(page, `${mod.name}_Dashboard_${d + 1}`);
    const realName = await getCurrentDashboardName(page);
    if (realName) dashName = realName;

    const isLast = (d === btnCount - 1);
    console.log(`\n  🖥  [${d + 1}/${btnCount}] "${dashName}"${isLast ? " (last)" : ""}`);
    setContext({ module: mod.name, dashboard: dashName, tab: "—" });

    try {
      await guardStageDashboardLanding(page, { module: mod.name, dashboard: dashName });
      await handleDashboard(page, dashName, isLast);
    } catch (err) {
      if (err instanceof ProceedToNextDashboard) {
        console.log("  ⏭  Next dashboard");
      } else {
        console.error(`  ❌ "${dashName}": ${(err as Error).message}`);
      }
    }

    console.log(`\n  ↩  Done with "${dashName}"`);
  }

  console.log(`\n✅ ${mod.name} done`);
}