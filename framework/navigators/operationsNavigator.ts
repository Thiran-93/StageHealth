// ════════════════════════════════════════════════════════════════════════
// navigators/operationsNavigator.ts
//
// DPM/DEM dashboards: expand icon → dblclick cell → close popup → source switch → repeat
// Other dashboards: navigateTabs (proven logic) + source switch
// DPM History: expand ag-grid + source switch (no dblclick)
// ════════════════════════════════════════════════════════════════════════

import { Page } from "@playwright/test";
import { waitForDashboardLoad, waitForHeatmapLoad } from "../dashboardWait";
import {
  applyBrandFilter, captureKPIWidgets, clickBackArrow,
  openModule, getDashboardName, getCurrentDashboardName,
  ALL_OPEN_BTNS, BRAND_FILTER, ProceedToNextDashboard,
  isDpmOrDem, navigateTabs,
} from "../navigator";
import { setContext } from "../apiListener";
import { guardStageDashboardLanding } from "../stageQueryNotFoundGuard";
import { ModuleConfig } from "../types";

const MOD: ModuleConfig = { name: "Operations", menuSelector: '[id="100101"]' };
const EXPAND_ICON = '[data-mat-icon-name="gridload_circle"]';
const CURSOR_CELL = 'div.cell.enabled div.content div.content[style*="cursor: pointer"]';

// Glaukos: extra settle after spinner clears — heatmap/cells need time before clicks
const GLAUKOS_POST_LOAD_MS = 12_000;

// ── Helpers ──────────────────────────────────────────────────────────────

function isHistoryDash(name: string, btnText: string): boolean {
  return name.toLowerCase().includes("history") || btnText.toLowerCase().includes("history");
}

async function isHistoryPage(page: Page, name: string, btnText: string): Promise<boolean> {
  // Check name and button text first
  if (isHistoryDash(name, btnText)) return true;
  // Also check URL for hist_flg parameter
  try {
    const url = page.url();
    if (url.includes('hist_flg=')) return true;
  } catch {}
  return false;
}

function isIcare(name: string): boolean {
  return name.toLowerCase().includes("icare");
}

function isFFM(name: string): boolean {
  const l = name.toLowerCase();
  return l.includes("fix files") || l.includes("ffm");
}

function isDVM(name: string): boolean {
  const l = name.toLowerCase();
  return l.includes("data validation") || l.includes("dvm");
}

function isSTM(name: string): boolean {
  const l = name.toLowerCase();
  return l.includes("smoke test") || l.includes("stm");
}

function isDEMSummary(name: string): boolean {
  return name.toLowerCase().includes("dem summary");
}

function isPatientMastering(name: string): boolean {
  return name.toLowerCase().includes("patient mastering");
}

function isDEMInternalOnly(name: string): boolean {
  const l = name.toLowerCase();
  return l.includes("data extract monitor") && l.includes("internal only");
}

function isDispenseTrend(name: string): boolean {
  const l = name.toLowerCase();
  return l.includes("dispense trend") && !l.includes("-ops");
}

function isMissingToken(name: string): boolean {
  return name.toLowerCase().includes("missing token");
}

function isOutstandingDefects(name: string): boolean {
  const l = name.toLowerCase();
  return l.includes("outstanding defects") && !l.includes("-ops");
}

const OPS_EXCLUDED_DASHBOARDS = [
  "outstanding defects-ops",
  "inventory reconciliation-ops",
  "dispense trend-ops",
];

function isExcludedDashboard(name: string): boolean {
  const n = name.trim().toLowerCase();
  if (n.includes("data extract monitor") && !n.includes("internal only")) return true;
  return OPS_EXCLUDED_DASHBOARDS.some(ex => n.includes(ex));
}

async function maximizeBrowser(page: Page): Promise<void> {
  // Method 1: CDP maximize
  try {
    const cdp = await page.context().newCDPSession(page);
    const { windowId } = await cdp.send('Browser.getWindowForTarget');
    await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'maximized' } });
    console.log(`    ✅ Browser maximized (CDP)`);
    return;
  } catch {}
  // Method 2: Set large viewport
  try {
    await page.setViewportSize({ width: 1920, height: 1080 });
    console.log(`    ✅ Viewport set to 1920x1080`);
  } catch {}
}

// ── CLOSE POPUP (JS click — bypasses aria-hidden) ────────────────────────

async function closePopup(page: Page): Promise<void> {
  try {
    const clicked = await page.evaluate(() => {
      const sels = ['mat-icon.mat-dialog-close', 'mat-icon.close-icon', '.mat-dialog-close'];
      for (const sel of sels) {
        const el = document.querySelector(sel) as HTMLElement | null;
        if (el) {
          el.click();
          el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
          if (el.parentElement) el.parentElement.click();
          return true;
        }
      }
      return false;
    });
    if (clicked) { await page.waitForTimeout(1_000); console.log(`    ✅ Popup closed`); return; }
  } catch {}
  try { await page.keyboard.press('Escape'); await page.waitForTimeout(1_000); } catch {}
}

// ── CLICK EXPAND ICON (same as navigator.ts drillAgGrid) ─────────────────

async function clickExpandIcon(page: Page): Promise<boolean> {
  // Wait for expand icon to be in DOM
  try {
    await page.waitForFunction(
      () => !!document.querySelector('[data-mat-icon-name="gridload_circle"]'),
      { timeout: 45_000, polling: 500 }
    );
  } catch {
    console.log(`    ℹ No expand icon found`);
    return false;
  }

  // Click via JS events + mouse position click (same technique as navigator.ts)
  console.log(`    🔲 Clicking expand icon`);
  const positions = await page.evaluate((): Array<{x: number; y: number}> => {
    const icons = Array.from(document.querySelectorAll('[data-mat-icon-name="gridload_circle"]'));
    const results: Array<{x: number; y: number}> = [];
    for (const raw of icons) {
      const icon = raw as HTMLElement;
      // Fire JS events
      icon.click();
      icon.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, view: window }));
      icon.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, view: window }));
      icon.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
      // Get position for Playwright mouse click
      let b = icon.getBoundingClientRect();
      if (b.width === 0) {
        const svg = icon.querySelector('svg');
        if (svg) b = svg.getBoundingClientRect();
      }
      if (b.width === 0 && icon.parentElement) b = icon.parentElement.getBoundingClientRect();
      if (b.width > 0 && b.height > 0) {
        results.push({ x: b.left + b.width / 2, y: b.top + b.height / 2 });
      }
    }
    return results;
  });

  // Also click via Playwright mouse at the icon positions
  for (const pos of positions) {
    await page.mouse.move(pos.x, pos.y);
    await page.waitForTimeout(100);
    await page.mouse.click(pos.x, pos.y);
    await page.waitForTimeout(500);
  }

  console.log(`    ✅ Expand icon clicked (${positions.length} icons)`);
  await page.waitForTimeout(1_500);

  // Wait for cursor:pointer cells to appear (they only exist after expand)
  try {
    await page.waitForFunction(() => {
      const cells = Array.from(document.querySelectorAll<HTMLElement>(
        'div.cell.enabled div.content div.content[style*="cursor: pointer"]'
      ));
      return cells.filter(el => {
        const b = el.getBoundingClientRect();
        return b.width > 0 && b.height > 0;
      }).length >= 3;
    }, { timeout: 45_000, polling: 500 });
    console.log(`    ✅ Cells expanded — cursor:pointer cells visible`);
  } catch {
    console.warn(`    ⚠ Post-expand timeout — continuing`);
  }
  return true;
}

// ── DBLCLICK ONE CELL — returns true if it navigated to a new page ────────

async function dblclickOneCell(page: Page, label: string): Promise<boolean> {
  const count = await page.locator(CURSOR_CELL).count();
  console.log(`    Clickable cells: ${count} [${label}]`);
  if (count === 0) return false;

  const cellIdx = await page.evaluate(() => {
    const cells = Array.from(document.querySelectorAll(
      'div.cell.enabled div.content div.content[style*="cursor: pointer"]'
    ));
    for (let i = 0; i < cells.length; i++) {
      const parent = cells[i].closest('div.cell.enabled');
      const text = (parent?.textContent || "").replace(/,/g, "").trim();
      if (/^\d+$/.test(text) && parseInt(text, 10) > 0) {
        const b = (cells[i] as HTMLElement).getBoundingClientRect();
        if (b.width > 0 && b.height > 0) return i;
      }
    }
    return -1;
  });

  if (cellIdx < 0) {
    console.log(`    ⚠ No clickable cell with data found`);
    return false;
  }

  console.log(`    Double-clicking cell ${cellIdx} [${label}]...`);
  const urlBefore = page.url();
  await page.locator(CURSOR_CELL).nth(cellIdx).dispatchEvent('dblclick');

  let gotPopup = false;
  let gotNavigation = false;
  try {
    await Promise.race([
      page.waitForSelector('app-control-chart-dialog, .control-chart-dialog-container', {
        state: 'visible', timeout: 30_000,
      }).then(() => { gotPopup = true; }),
      page.waitForURL(u => u.toString() !== urlBefore, { timeout: 30_000 })
        .then(() => { gotNavigation = true; }),
    ]);
  } catch {
    gotNavigation = page.url() !== urlBefore;
    gotPopup = await page.evaluate(
      () => !!document.querySelector('app-control-chart-dialog, .control-chart-dialog-container')
    ).catch(() => false);
  }

  if (gotPopup) {
    console.log(`    ✅ Control chart dialog appeared`);
    try {
      await page.waitForFunction(() => {
        const dialog = document.querySelector('app-control-chart-dialog, .control-chart-dialog-container, mat-dialog-container');
        if (!dialog) return false;
        const spinner = dialog.querySelector('mat-spinner, .loader, .mat-progress-spinner');
        if (spinner && (spinner as HTMLElement).offsetHeight > 0) return false;
        const svg = dialog.querySelector('svg');
        return !!svg && svg.children.length > 0;
      }, { timeout: 25_000, polling: 500 });
      console.log(`    ✅ Chart rendered`);
    } catch {
      console.warn(`    ⚠ Chart render timeout — closing anyway`);
    }
    await page.waitForTimeout(2_000);
    setContext({ module: "Operations", dashboard: label, tab: "popup" });
    await captureKPIWidgets(page);
    await closePopup(page);
    return false; // popup handled, same page
  } else if (gotNavigation) {
    console.log(`    ✅ Navigated to details page`);
    await page.waitForTimeout(5_000);
    setContext({ module: "Operations", dashboard: label, tab: "details" });
    await captureKPIWidgets(page);
    return true; // navigated away — caller should NOT continue on this page
  } else {
    console.warn(`    ⚠ Neither popup nor navigation after dblclick`);
    return false;
  }
}

// ── SIMPLE EXPAND for History (no heatmap cell wait — avoids 30s hang) ────

async function simpleExpandGrid(page: Page, label: string): Promise<void> {
  // Try clicking expand icon via JS
  try {
    const clicked = await page.evaluate(() => {
      const icons = Array.from(document.querySelectorAll('[data-mat-icon-name="gridload_circle"]'));
      for (const raw of icons) {
        const icon = raw as HTMLElement;
        icon.click();
        icon.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
      }
      return icons.length > 0;
    });
    if (clicked) {
      console.log(`    🔲 Expand icon clicked [${label}]`);
      await page.waitForTimeout(2_000);
    }
  } catch {}

  // Also try expanding ag-grid contracted rows
  const rows = await page.locator('.ag-row-group-contracted').count();
  if (rows > 0) {
    console.log(`    Expanding ${rows} ag-grid row(s) [${label}]`);
    for (let i = 0; i < Math.min(rows, 10); i++) {
      try {
        await page.locator('.ag-row-group-contracted').first().click({ force: true });
        await page.waitForTimeout(400);
      } catch {}
    }
    await page.waitForTimeout(1_000);
  }

  await captureKPIWidgets(page);
  console.log(`    ✅ Expand done [${label}]`);
}

// ── SOURCE FILTER: LOOPBACK ──────────────────────────────────────────────

async function selectSourceLoopback(page: Page): Promise<void> {
  console.log(`  ℹ Source filter skipped (default source)`);
  return;

  console.log(`  🔄 Switching source → LOOPBACK`);

  // Step 1: Click the Source chip trigger (exact text match "Source")
  let opened = false;
  try {
    opened = await page.evaluate(() => {
      const chips = Array.from(document.querySelectorAll('span.chipsTag'));
      for (const chip of chips) {
        const trigger = chip.querySelector('span.cdk-menu-trigger, span[role="button"]') as HTMLElement | null;
        if (!trigger) continue;
        // Get text from the inner span (not the badge count)
        const spans = trigger.querySelectorAll('span');
        for (const s of Array.from(spans)) {
          if ((s.textContent || "").trim() === "Source") {
            trigger.click();
            return true;
          }
        }
      }
      return false;
    });
  } catch {}

  if (!opened) { console.warn(`  ⚠ Source filter chip not found`); return; }
  await page.waitForTimeout(1_500);
  console.log(`  ✅ Source dropdown opened`);

  // Step 2: Uncheck Select All — click the INPUT checkbox directly
  // DOM: div.select-all-container > input[type="checkbox"]
  try {
    await page.evaluate(() => {
      const cb = document.querySelector('div.select-all-container input[type="checkbox"]') as HTMLInputElement | null;
      if (cb && cb.checked) {
        cb.click();
      }
    });
    await page.waitForTimeout(800);
    console.log(`  ✅ Deselected all`);
  } catch {}

  // Step 3: Check LOOPBACK — click the INPUT checkbox inside LOOPBACK option
  // DOM: div.du-badge-option containing span with "LOOPBACK" text
  try {
    await page.evaluate(() => {
      const options = Array.from(document.querySelectorAll('div.du-badge-option'));
      for (const opt of options) {
        const spans = opt.querySelectorAll('span');
        for (const s of Array.from(spans)) {
          if ((s.textContent || "").trim() === "LOOPBACK") {
            const cb = opt.querySelector('input[type="checkbox"]') as HTMLInputElement | null;
            if (cb && !cb.checked) {
              cb.click();
            }
            return;
          }
        }
      }
    });
    await page.waitForTimeout(500);
    console.log(`  ✅ LOOPBACK checked`);
  } catch {}

  // Step 4: Click Include button
  // DOM: button[mattooltip="Include"] with classes btn.include
  try {
    await page.evaluate(() => {
      const btn = document.querySelector('button[mattooltip="Include"]') as HTMLElement | null;
      if (btn) { btn.click(); return; }
      // Fallback: find by class
      const btn2 = document.querySelector('button.btn.include') as HTMLElement | null;
      if (btn2) { btn2.click(); return; }
      // Fallback: find by role+tooltip
      const buttons = Array.from(document.querySelectorAll('button[role="menuitem"]'));
      for (const b of buttons) {
        if ((b.getAttribute('mattooltip') || '').toLowerCase() === 'include') {
          (b as HTMLElement).click();
          return;
        }
      }
    });
    await page.waitForTimeout(500);
    console.log(`  ✅ Include clicked`);
  } catch {}

  await page.waitForTimeout(2_000);
  console.log(`  ✅ Source switched to LOOPBACK`);
}

// ── FFM: Click expand → click file type nodes → capture APIs ─────────────
// FFM uses duc-tree with div.node elements. No double-click needed.

async function handleFFM(page: Page, label: string): Promise<void> {
  // FFM tree nodes (HUB, SP, etc.) are already visible after page loads
  // Just click on them to expand and load data — no gridload_circle icon needed

  // Click on file type labels inside the duc-tree
  // DOM: div.node.enabled > div.node-content > span.label-wrapper > span.label
  try {
    const nodeCount = await page.evaluate(() => {
      // First try clicking the + expand triggers
      const triggers = Array.from(document.querySelectorAll('div.node.enabled .lead-container, div.node .ng-trigger'));
      let clicked = 0;
      for (const t of triggers) {
        const el = t as HTMLElement;
        if (el.offsetHeight > 0 && el.offsetWidth > 0) {
          el.click();
          clicked++;
        }
      }

      // Then click file type labels
      const labels = Array.from(document.querySelectorAll('div.node.enabled span.label-wrapper span.label, div.node.enabled span.label, div.node span.label'));
      for (const lbl of labels) {
        const el = lbl as HTMLElement;
        if (el.offsetHeight > 0 && el.offsetWidth > 0) {
          el.click();
          clicked++;
          if (clicked >= 5) break;
        }
      }

      // Fallback: click div.node elements directly
      if (clicked === 0) {
        const nodes = Array.from(document.querySelectorAll('div.node.enabled, div.node'));
        for (const node of nodes) {
          const el = node as HTMLElement;
          if (el.offsetHeight > 0 && el.offsetWidth > 0) {
            el.click();
            clicked++;
            if (clicked >= 3) break;
          }
        }
      }
      return clicked;
    });
    console.log(`    Clicked ${nodeCount} file type(s) [${label}]`);
    await page.waitForTimeout(2_000);
  } catch {
    console.warn(`    ⚠ Could not click file type nodes`);
  }

  await captureKPIWidgets(page);
}

// ── HANDLE DASHBOARD (Glaukos: Sanofi drill-downs, no source/LOOPBACK switch) ──

async function handleDashboard(page: Page, dashName: string, hist: boolean): Promise<void> {
  // ── DPM/DEM History: separate path — NO waitForHeatmapLoad (would hang 30s) ──
  if (isDpmOrDem(dashName) && hist) {
    await page.waitForTimeout(8_000);
    await page.waitForTimeout(GLAUKOS_POST_LOAD_MS);
    console.log(`\n  🔵 Default source (History)`);
    await captureKPIWidgets(page);
    await simpleExpandGrid(page, dashName);
    await page.waitForTimeout(5_000);
    await captureKPIWidgets(page);
    return;
  }

  // ── DPM iCare: default brand + source only, NO source switch ──
  if (isIcare(dashName)) {
    await waitForHeatmapLoad(page, dashName);
    await page.waitForTimeout(GLAUKOS_POST_LOAD_MS);
    await captureKPIWidgets(page);

    console.log(`\n  🔵 Default source only (iCare)`);
    const expanded = await clickExpandIcon(page);
    if (expanded) {
      await page.waitForTimeout(3_000);
      await dblclickOneCell(page, dashName);
    }
    return;
  }

  // ── Data Validation Monitor: 3-page drilldown, no source change ──
  // Page 1: click source in "Defect Records By Source" chart → Page 2
  // Page 2: click file type (Status/Dispense/etc.) → Page 3 (Error Details)
  // Then return
  if (isDVM(dashName)) {
    await page.waitForTimeout(8_000);
    await applyBrandFilter(page, BRAND_FILTER, dashName);
    await page.waitForTimeout(15_000);
    await captureKPIWidgets(page);

    console.log(`\n  🔵 DVM: 3-page drilldown`);

    // Page 1 → Page 2: Click any source label in the bar chart
    // DOM: text.rangeLabel with cursor:pointer (e.g., "Onco360", "Amber", "Biologics")
    console.log(`    📊 Page 1: Clicking source in chart...`);
    try {
      const clicked = await page.evaluate(() => {
        // Try clicking rangeLabel text elements (SVG bar chart labels)
        const labels = Array.from(document.querySelectorAll('text.rangeLabel'));
        for (const lbl of labels) {
          const el = lbl as SVGElement;
          const style = window.getComputedStyle(el);
          if (style.cursor === 'pointer' || el.getAttribute('cursor') === 'pointer') {
            el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
            return true;
          }
        }
        // Fallback: click any rangeLabel
        if (labels.length > 0) {
          (labels[0] as SVGElement).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
          return true;
        }
        // Fallback 2: click the range arrow (g.rangeArrow)
        const arrows = Array.from(document.querySelectorAll('g.rangeArrow'));
        if (arrows.length > 0) {
          (arrows[0] as SVGElement).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
          return true;
        }
        return false;
      });
      if (clicked) {
        console.log(`    ✅ Source clicked → navigating to Page 2`);
        await page.waitForTimeout(8_000);
        await captureKPIWidgets(page);
      }
    } catch {
      console.warn(`    ⚠ Could not click source`);
    }

    // Page 2 → Page 3: Click any file type row (Status, Dispense, Patient Demo, etc.)
    // DOM: ag-grid rows with file type names, or clickable labels
    console.log(`    📊 Page 2: Clicking file type...`);
    try {
      const clicked2 = await page.evaluate(() => {
        // Try ag-grid cell values
        const cells = Array.from(document.querySelectorAll('div.ag-cell-value span, span.song-name span, app-patient-value-getter span'));
        for (const cell of cells) {
          const text = (cell.textContent || '').trim();
          if (text && ['Status', 'Dispense', 'Inventory', 'Patient Demo'].some(t => text.includes(t))) {
            (cell as HTMLElement).click();
            return true;
          }
        }
        // Fallback: click first ag-row
        const rows = Array.from(document.querySelectorAll('.ag-row'));
        if (rows.length > 0) {
          (rows[0] as HTMLElement).click();
          return true;
        }
        return false;
      });
      if (clicked2) {
        console.log(`    ✅ File type clicked → navigating to Page 3 (Error Details)`);
        await page.waitForTimeout(8_000);
        await captureKPIWidgets(page);
      }
    } catch {
      console.warn(`    ⚠ Could not click file type`);
    }

    console.log(`    ✅ DVM drilldown complete`);
    return;
  }

  // ── Smoke Test Monitor: filter dates until data appears → click treemap → popup → expand → close ──
  if (isSTM(dashName)) {
    await page.waitForTimeout(8_000);
    await applyBrandFilter(page, BRAND_FILTER, dashName);
    await page.waitForTimeout(8_000);
    await captureKPIWidgets(page);

    console.log(`\n  🔵 STM: Finding date with data`);

    // Check if "no data" message is shown — if so, click back dates
    const stmHasWidgetData = async (): Promise<boolean> =>
      page.evaluate(() => {
        if (document.body.innerText.includes("There is no data for this time period")) return false;
        for (const r of Array.from(document.querySelectorAll("rect.treemap-rect"))) {
          const b = r.getBoundingClientRect();
          if (b.width > 5 && b.height > 5) return true;
        }
        for (const k of Array.from(document.querySelectorAll(".kpi_1_value, .kpi2Values, .kpi-value"))) {
          const t = (k.textContent || "").replace(/,/g, "").trim();
          if (t && t !== "0" && t !== "-" && t !== "") return true;
        }
        if (document.querySelectorAll(".ag-row .ag-cell-value").length > 3) return true;
        return false;
      });

    let hasData = await stmHasWidgetData();
    if (hasData) {
      console.log(`    ✅ STM widgets already loaded — skipping date search`);
    }

    for (let attempt = 0; attempt < 10 && !hasData; attempt++) {
      hasData = await stmHasWidgetData();

      if (hasData) {
        console.log(`    ✅ Data found on attempt ${attempt + 1}`);
        break;
      }

      console.log(`    📅 No data — clicking previous date (attempt ${attempt + 1})`);

      // Click the date filter chip to open calendar
      try {
        const dateOpened = await page.evaluate(() => {
          const chips = Array.from(document.querySelectorAll('span.chipsTag'));
          for (const chip of chips) {
            const trigger = chip.querySelector('span.cdk-menu-trigger, span[role="button"]') as HTMLElement | null;
            if (!trigger) continue;
            const chipText = (chip.textContent || "").trim().toLowerCase();
            // Skip non-date chips
            if (chipText.includes('brand') || chipText.includes('layer') ||
                chipText.includes('table') || chipText.includes('column') ||
                chipText.includes('defect')) continue;
            // Date chip has MM/DD/YY format only
            const triggerText = (trigger.textContent || "").trim();
            if (/\d{2}\/\d{2}\/\d{2}/.test(triggerText)) {
              trigger.click();
              return true;
            }
          }
          // Fallback: 3rd chip (index 2)
          if (chips.length >= 3) {
            const chip = chips[2];
            const t = (chip.textContent || "").trim().toLowerCase();
            if (!t.includes('brand') && !t.includes('layer')) {
              const trigger = chip.querySelector('span.cdk-menu-trigger, span[role="button"]') as HTMLElement | null;
              if (trigger) { trigger.click(); return true; }
            }
          }
          return false;
        });

        if (!dateOpened) {
          console.warn(`    ⚠ Could not open date filter`);
          break;
        }
        await page.waitForTimeout(1_000);

        // Click a previous date in the calendar
        const dateClicked = await page.evaluate(() => {
          const cells = Array.from(document.querySelectorAll('button.mat-calendar-body-cell:not([disabled])'));
          if (cells.length === 0) return false;
          const activeCell = document.querySelector('button.mat-calendar-body-cell.mat-calendar-body-active, button.mat-calendar-body-cell[aria-pressed="true"]');
          let clickIdx = -1;
          if (activeCell) {
            for (let i = 0; i < cells.length; i++) {
              if (cells[i] === activeCell) { clickIdx = i > 0 ? i - 1 : 0; break; }
            }
          }
          if (clickIdx < 0) clickIdx = Math.max(0, cells.length - 3);
          (cells[clickIdx] as HTMLElement).click();
          return true;
        });

        if (dateClicked) {
          await page.waitForTimeout(500);
          // Click Apply button (calendar doesn't auto-close on STM)
          await page.evaluate(() => {
            const b1 = document.querySelector('button.btn.apply') as HTMLElement | null;
            if (b1 && b1.offsetHeight > 0) { b1.click(); return; }
            const b2 = document.querySelector('button[mattooltip="Apply Selection"]') as HTMLElement | null;
            if (b2 && b2.offsetHeight > 0) { b2.click(); return; }
            const all = Array.from(document.querySelectorAll('button'));
            for (const b of all) {
              if (((b as HTMLElement).textContent || '').trim() === 'Apply' && (b as HTMLElement).offsetHeight > 0)
                { (b as HTMLElement).click(); return; }
            }
          });
          // Close calendar if still open
          await page.waitForTimeout(1_000);
          const calOpen = await page.evaluate(() => document.querySelectorAll('button.mat-calendar-body-cell').length > 0).catch(() => false);
          if (calOpen) await page.keyboard.press('Escape').catch(() => {});
          await page.waitForTimeout(5_000);
          await captureKPIWidgets(page);
        }
      } catch (err) {
        console.warn(`    ⚠ Date navigation error: ${(err as Error).message}`);
        break;
      }
    }

    if (!hasData) {
      console.warn(`    ⚠ Could not find date with data after 10 attempts`);
      return;
    }

    // Click on treemap cell to open popup
    console.log(`    📊 Clicking treemap cell...`);
    try {
      const treemapClicked = await page.evaluate(() => {
        const rects = Array.from(document.querySelectorAll('rect.treemap-rect'));
        for (const rect of rects) {
          const el = rect as SVGElement;
          const b = el.getBoundingClientRect();
          if (b.width > 10 && b.height > 10) {
            el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window, clientX: b.left + b.width / 2, clientY: b.top + b.height / 2 }));
            return true;
          }
        }
        return false;
      });

      if (treemapClicked) {
        console.log(`    ✅ Treemap cell clicked — waiting for popup...`);
        await page.waitForTimeout(10_000);
        await captureKPIWidgets(page);

        // Expand dropdown / row groups inside popup
        try {
          const expanded = await page.evaluate(() => {
            let clicked = 0;
            const expandIcon = document.querySelector(
              'mat-icon[data-mat-icon-name="gridload_circle"], mat-icon[data-mat-icon-name="expand_more"]'
            ) as HTMLElement | null;
            if (expandIcon) { expandIcon.click(); clicked++; }
            for (const row of Array.from(document.querySelectorAll("span.ag-group-contracted, .ag-row-group-contracted"))) {
              (row as HTMLElement).click();
              clicked++;
              if (clicked >= 4) break;
            }
            return clicked;
          });
          if (expanded > 0) {
            console.log(`    ✅ Expanded ${expanded} dropdown/row(s) in popup`);
            await page.waitForTimeout(5_000);
            await captureKPIWidgets(page);
          }
        } catch {}

        await closePopup(page);
      }
    } catch (err) {
      console.warn(`    ⚠ Treemap click error: ${(err as Error).message}`);
    }

    console.log(`    ✅ STM validation complete`);
    return;
  }

  // ── Fix Files Monitor: expand → click file types → no source switch ──
  if (isFFM(dashName)) {
    await page.waitForTimeout(15_000);
    await applyBrandFilter(page, BRAND_FILTER, dashName);
    await page.waitForTimeout(15_000);
    await captureKPIWidgets(page);

    console.log(`\n  🔵 Default source only (FFM)`);
    await handleFFM(page, dashName);
    return;
  }

  // ── Patient Mastering: brand → click source → P2 → click patient ID → P3 → done ──
  if (isPatientMastering(dashName)) {
    await page.waitForTimeout(8_000);
    await applyBrandFilter(page, BRAND_FILTER, dashName);
    await page.waitForTimeout(8_000);
    await captureKPIWidgets(page);

    console.log(`\n  🔵 Patient Mastering: 3-page drilldown`);
    console.log(`    📊 P1: Clicking source label...`);
    try {
      const clicked = await page.evaluate(() => {
        const labels = Array.from(document.querySelectorAll('text.rangeLabel'));
        for (const lbl of labels) {
          const el = lbl as SVGElement;
          if (el.getAttribute('cursor') === 'pointer') {
            el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
            return true;
          }
        }
        if (labels.length > 0) {
          (labels[0] as SVGElement).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
          return true;
        }
        const arrows = Array.from(document.querySelectorAll('g.rangeArrow'));
        if (arrows.length > 0) {
          (arrows[0] as SVGElement).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
          return true;
        }
        return false;
      });
      if (clicked) {
        console.log(`    ✅ Source clicked`);
        await page.waitForTimeout(10_000);
        await captureKPIWidgets(page);
      }
    } catch { console.warn(`    ⚠ Could not click source`); }

    // P2 → P3: Click patient ID or > arrow in ag-grid
    // Use Playwright dispatchEvent (bypasses aria-hidden) for Angular navigation
    console.log(`    📊 P2: Clicking patient ID...`);
    await page.waitForTimeout(5_000); // settle for ag-grid rows
    try {
      let clicked2 = false;
      // Strategy 1: > arrow via Playwright dispatchEvent
      const arrowCount = await page.locator('mat-icon[data-mat-icon-name="greater_than"]').count();
      if (arrowCount > 0) {
        await page.locator('mat-icon[data-mat-icon-name="greater_than"]').first().dispatchEvent('click');
        clicked2 = true;
        console.log(`    ✅ Clicked > arrow`);
      }
      // Strategy 2: first ag-row click
      if (!clicked2) {
        const rowCount = await page.locator('.ag-row').count();
        if (rowCount > 0) {
          await page.locator('.ag-row').first().click({ timeout: 5_000 }).catch(() => {});
          clicked2 = true;
          console.log(`    ✅ Clicked first ag-row`);
        }
      }
      if (clicked2) {
        await page.waitForTimeout(10_000);
        await captureKPIWidgets(page);
      } else {
        console.warn(`    ⚠ No clickable element found on P2`);
      }
    } catch { console.warn(`    ⚠ Could not click patient ID`); }

    console.log(`    ✅ Patient Mastering complete`);
    return;
  }

  // ── DEM Summary: brand → capture → done ──
  if (isDEMSummary(dashName)) {
    await page.waitForTimeout(8_000);
    await applyBrandFilter(page, BRAND_FILTER, dashName);
    await page.waitForTimeout(8_000);
    await captureKPIWidgets(page);
    console.log(`    ✅ DEM Summary complete`);
    return;
  }

  // ── DEM Internal Only Live: expand → dblclick → capture details → done ──
  // Separate handler because dblclick navigates to details page (not popup).
  // After capturing details page, just return — NO LOOPBACK, NO goBack.
  if (isDEMInternalOnly(dashName) && !hist) {
    await waitForHeatmapLoad(page, dashName);
    await page.waitForTimeout(GLAUKOS_POST_LOAD_MS);
    await captureKPIWidgets(page);

    console.log(`\n  🔵 DEM Internal Only: expand → dblclick → details → done`);
    const expanded = await clickExpandIcon(page);
    if (expanded) {
      const navigated = await dblclickOneCell(page, dashName);
      if (navigated) {
        console.log(`    ✅ DEM Internal Only complete (on details page)`);
        return; // on details page — just move to next dashboard
      }
    }
    console.log(`    ✅ DEM Internal Only complete`);
    return;
  }

  // ── Dispense Trend: brand → click each tab manually → done ──
  // navigateTabs hangs on this dashboard (waitForDashboardLoad inside it),
  // so we click tabs directly with fixed waits.
  if (isDispenseTrend(dashName)) {
    console.log(`\n  🔵 Dispense Trend: brand → tabs`);
    await page.waitForTimeout(8_000);
    await applyBrandFilter(page, BRAND_FILTER, dashName);
    await page.waitForTimeout(8_000);
    await captureKPIWidgets(page);

    // Click each tab manually
    const tabCount = await page.locator('.mat-tab-label').count();
    console.log(`    📑 Found ${tabCount} tabs`);
    for (let t = 0; t < tabCount; t++) {
      try {
        const tabLabel = await page.locator('.mat-tab-label').nth(t).innerText({ timeout: 3_000 }).catch(() => `Tab ${t}`);
        console.log(`    📑 Clicking tab: "${tabLabel.trim()}"`);
        await page.locator('.mat-tab-label').nth(t).click({ timeout: 5_000 });
        await page.waitForTimeout(10_000);
        await captureKPIWidgets(page);
      } catch {
        console.warn(`    ⚠ Could not click tab ${t}`);
      }
    }
    console.log(`    ✅ Dispense Trend complete`);
    return;
  }

  // ── Missing Token ID's: brand → capture → done ──
  if (isMissingToken(dashName)) {
    await page.waitForTimeout(8_000);
    await applyBrandFilter(page, BRAND_FILTER, dashName);
    await page.waitForTimeout(8_000);
    await captureKPIWidgets(page);
    console.log(`    ✅ Missing Token ID's complete`);
    return;
  }

  // ── Outstanding Defects (Glaukos): capture only — no drill-downs ──
  if (isOutstandingDefects(dashName)) {
    await page.waitForTimeout(5_000);
    await captureKPIWidgets(page);
    console.log(`    ✅ Outstanding Defects captured — next dashboard`);
    return;
  }

  // ── DPM/DEM Live: heatmap settle → capture → expand → dblclick → popup (no source switch) ──
  if (isDpmOrDem(dashName)) {
    await waitForHeatmapLoad(page, dashName);
    await page.waitForTimeout(GLAUKOS_POST_LOAD_MS);
    console.log(`  ⏳ Post-load settle done (${GLAUKOS_POST_LOAD_MS / 1000}s)`);
    await captureKPIWidgets(page);

    console.log(`\n  🔵 Default source — expand + dblclick`);
    const expanded = await clickExpandIcon(page);
    if (expanded) {
      await page.waitForTimeout(3_000);
      await dblclickOneCell(page, dashName);
    }
    return;
  }

  // ── All other dashboards: wait → brand → navigateTabs + source switch ──
  try {
    await page.waitForFunction(() => {
      const p = document.querySelector("div#pause") as HTMLElement | null;
      if (!p) return true;
      const s = window.getComputedStyle(p);
      return s.display === "none" || s.opacity === "0" || p.offsetHeight === 0;
    }, { timeout: 10_000, polling: 300 });
  } catch {}
  await page.waitForTimeout(500);
  await applyBrandFilter(page, BRAND_FILTER, dashName);
  await captureKPIWidgets(page);

  const ctx = hist ? `${dashName} > History` : dashName;

  await page.waitForTimeout(GLAUKOS_POST_LOAD_MS);

  console.log(`\n  🔵 Default source`);
  try { await navigateTabs(page, ctx); }
  catch (err) {
    if (err instanceof ProceedToNextDashboard) console.log(`  ⏭  Done (default)`);
    else console.error(`  ❌ Default: ${(err as Error).message}`);
  }
}

// ════════════════════════════════════════════════════════════════════════
// MODULE ENTRY POINT
// ════════════════════════════════════════════════════════════════════════

export async function exploreOperations(page: Page): Promise<void> {
  console.log("\n╔══════════════════════════╗\n║  MODULE: Operations       ║\n╚══════════════════════════╝");

  const opened = await openModule(page, MOD);
  if (!opened) { console.warn("⏭ Cannot open Operations"); return; }

  await maximizeBrowser(page);

  let btnCount = 0;
  try {
    await page.waitForSelector(ALL_OPEN_BTNS, { timeout: 15_000 });
    btnCount = await page.locator(ALL_OPEN_BTNS).count();
  } catch { console.warn("  ⚠ No dashboard buttons"); return; }
  console.log(`  📋 ${btnCount} dashboard(s)`);

  for (let d = 0; d < btnCount; d++) {
    if (d > 0) {
      const ok = await openModule(page, MOD);
      if (!ok) break;
      await page.waitForSelector(ALL_OPEN_BTNS, { timeout: 10_000 }).catch(() => {});
    }

    const cur = await page.locator(ALL_OPEN_BTNS).count();
    if (d >= cur) { console.warn(`  ⚠ Dashboard ${d + 1} not found`); break; }

    let dashName = await getDashboardName(page, d);
    const btn = page.locator(ALL_OPEN_BTNS).nth(d);
    const btnText = await btn.innerText({ timeout: 2_000 }).catch(() => "");
    const hist = isHistoryDash(dashName, btnText);

    try {
      await btn.scrollIntoViewIfNeeded();
      await btn.waitFor({ state: "visible", timeout: 5_000 });
      await btn.click({ force: true });
    } catch (err) {
      console.error(`  ❌ Cannot open ${d + 1}: ${(err as Error).message}`);
      continue;
    }

    // Wait for dashboard to load after clicking button
    try {
      await waitForDashboardLoad(page, `Dashboard_${d + 1}`);
    } catch {
      await page.waitForTimeout(3_000);
    }

    const realName = await getCurrentDashboardName(page);
    if (realName) dashName = realName;

    if (isExcludedDashboard(dashName)) {
      console.log(`  ⏭  Skipping excluded: "${dashName}"`);
      continue;
    }

    // Detect History reliably: check URL for hist_flg, button text, and dashboard name
    const currentUrl = page.url();
    const isHist = currentUrl.includes('hist_flg=') 
      || isHistoryDash(dashName, btnText)
      || currentUrl.includes('hist_flg');

    console.log(`\n  🖥  [${d + 1}/${btnCount}] "${dashName}" ${isHist ? '(HISTORY)' : ''} [url: ${currentUrl.includes('hist_flg') ? 'has hist_flg' : 'no hist_flg'}]`);
    setContext({ module: MOD.name, dashboard: dashName, tab: "—" });

    try {
      await guardStageDashboardLanding(page, { module: MOD.name, dashboard: dashName });
      await handleDashboard(page, dashName, isHist);
    } catch (err) {
      if (err instanceof ProceedToNextDashboard) {
        console.log("  ⏭  Next dashboard");
      } else {
        console.error(`  ❌ "${dashName}": ${(err as Error).message}`);
      }
      try { await page.keyboard.press('Escape'); } catch {}
    }

    console.log(`\n  ↩  Done with "${dashName}"`);
  }

  console.log("\n✅ Operations done");
}