// ════════════════════════════════════════════════════════════════════════
// navigators/dataQualityNavigator.ts
//
// Data Quality module — only 3 dashboards:
//   1. Dispense Trend (brand → tabs)
//   2. Data Quality Monitor (TBD)
//   3. Data Quality Monitor - New (TBD — last dashboard, end session after)
// ════════════════════════════════════════════════════════════════════════

import { Page } from "@playwright/test";
import { waitForDashboardLoad } from "../dashboardWait";
import {
  applyBrandFilter, captureKPIWidgets,
  openModule, getDashboardName, getCurrentDashboardName,
  ALL_OPEN_BTNS, BRAND_FILTER, ProceedToNextDashboard,
} from "../navigator";
import { setContext } from "../apiListener";
import { guardStageDashboardLanding } from "../stageQueryNotFoundGuard";
import { ModuleConfig } from "../types";

const MOD: ModuleConfig = { name: "Data Quality", menuSelector: '[id="100108"]' };

// ── Dashboard matchers ──────────────────────────────────────────────────

function isDispenseTrend(name: string): boolean {
  return name.toLowerCase().includes("dispense trend");
}

function isDQM(name: string): boolean {
  const l = name.toLowerCase();
  return l.includes("data quality monitor") && !l.includes("new");
}

function isDQMNew(name: string): boolean {
  const l = name.toLowerCase();
  return l.includes("data quality monitor") && l.includes("new");
}

// Glaukos: Dispense Trend + DQM only (DQM-New not configured yet)
function isTargetDashboard(name: string): boolean {
  return isDispenseTrend(name) || isDQM(name);
}

// ── Helpers ──────────────────────────────────────────────────────────────

async function maximizeBrowser(page: Page): Promise<void> {
  try {
    // Use Chrome DevTools Protocol to maximize the actual browser window
    const session = await page.context().newCDPSession(page);
    const { windowId } = await session.send('Browser.getWindowForTarget');
    await session.send('Browser.setWindowBounds', {
      windowId,
      bounds: { windowState: 'maximized' },
    });
    console.log(`  🖥  Browser window maximized`);
  } catch {
    // Fallback: set viewport to large size
    try {
      await page.setViewportSize({ width: 1920, height: 1080 });
      console.log(`  🖥  Viewport set to 1920x1080`);
    } catch {}
  }
}

// ── Dashboard handlers ──────────────────────────────────────────────────

async function handleDashboard(
  page: Page,
  dashName: string,
): Promise<void> {
  setContext({ module: "Data Quality", dashboard: dashName, tab: "—" });

  // ── Dispense Trend: click each tab → capture APIs ──
  if (isDispenseTrend(dashName)) {
    console.log(`\n  🔵 Dispense Trend: tabs`);
    await page.waitForTimeout(8_000);
    await captureKPIWidgets(page);

    // Click each tab manually (navigateTabs hangs on this dashboard)
    const tabCount = await page.locator('.mat-tab-label').count();
    console.log(`    📑 Found ${tabCount} tabs`);
    for (let t = 0; t < tabCount; t++) {
      try {
        const tabLabel = await page.locator('.mat-tab-label').nth(t)
          .innerText({ timeout: 3_000 }).catch(() => `Tab ${t}`);
        console.log(`    📑 Clicking tab: "${tabLabel.trim()}"`);
        setContext({ module: "Data Quality", dashboard: dashName, tab: tabLabel.trim() });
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

  // ── Data Quality Monitor: capture only (no heatmap drill-down) ──
  if (isDQM(dashName)) {
    console.log(`\n  🔵 Data Quality Monitor: capture-only`);
    await page.waitForTimeout(8_000);
    await captureKPIWidgets(page);
    console.log(`    ✅ Data Quality Monitor complete`);
    return;
  }

  // ── Data Quality Monitor - New: brand → click bubble → control chart → back →
  //    lasso select → click heatmap icon → click heatmap cell → control chart → done ──
  if (isDQMNew(dashName)) {
    console.log(`\n  🔵 DQM-New: brand → bubble → control chart → lasso → heatmap drill`);
    await page.waitForTimeout(8_000);
    await applyBrandFilter(page, BRAND_FILTER, dashName);
    await page.waitForTimeout(10_000);
    await captureKPIWidgets(page);

    // Step 1: Click any bubble on the scatter/control board
    // DOM: circle.data_point inside svg#svg_scatterPlotChartDiv
    console.log(`    📊 Step 1: Clicking bubble on control board...`);
    try {
      const bubbleCoords = await page.evaluate(() => {
        const circles = Array.from(document.querySelectorAll('circle.data_point'));
        for (const c of circles) {
          const el = c as SVGCircleElement;
          const b = el.getBoundingClientRect();
          if (b.width > 5 && b.height > 5) {
            return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
          }
        }
        return null;
      });

      if (bubbleCoords) {
        await page.mouse.click(bubbleCoords.x, bubbleCoords.y);
        console.log(`    ✅ Bubble clicked → control chart`);
        await page.waitForTimeout(10_000);
        await captureKPIWidgets(page);

        // Navigate back
        console.log(`    ↩ Navigating back...`);
        await page.evaluate(() => {
          const back = document.querySelector(
            'mat-icon.arrow_back_css, mat-icon.du-topnav-arrow-back'
          ) as HTMLElement | null;
          if (back) back.click();
        });
        await page.waitForTimeout(8_000);

        // Wait for scatter chart bubbles to fully re-render before lasso
        console.log(`    ⏳ Waiting for bubbles to re-render...`);
        try {
          await page.waitForFunction(
            () => document.querySelectorAll('circle.data_point').length >= 3,
            { timeout: 15_000, polling: 500 }
          );
          console.log(`    ✅ Bubbles re-rendered`);
        } catch {
          console.warn(`    ⚠ Bubbles not found — continuing with lasso anyway`);
        }
        await page.waitForTimeout(3_000);
      } else {
        console.warn(`    ⚠ No bubble found`);
      }
    } catch {
      console.warn(`    ⚠ Bubble click failed`);
    }

    // Step 2: Lasso selection on the scatter chart
    // MUST start on chart background (rect.zeroBox), NOT on a bubble
    console.log(`    📊 Step 2: Performing lasso selection...`);
    try {
      const chartArea = await page.evaluate(() => {
        // rect.zeroBox is the chart background — lasso must start here
        const zeroBox = document.querySelector('rect.zeroBox') as SVGRectElement | null;
        if (zeroBox) {
          const b = zeroBox.getBoundingClientRect();
          if (b.width > 50 && b.height > 50) {
            return { x: b.left, y: b.top, w: b.width, h: b.height };
          }
        }
        // Fallback: svg#svg_scatterPlotChartDiv
        const svg = document.querySelector('svg[id*="scatterPlotChart"]') as SVGSVGElement | null;
        if (svg) {
          const b = svg.getBoundingClientRect();
          return { x: b.left, y: b.top, w: b.width, h: b.height };
        }
        return null;
      });

      if (chartArea) {
        // Start from top-left corner of chart background (empty area)
        // and drag to bottom-right to select all bubbles
        const startX = chartArea.x + 10;
        const startY = chartArea.y + 10;
        const endX   = chartArea.x + chartArea.w - 10;
        const endY   = chartArea.y + chartArea.h - 10;

        console.log(`    📊 Lasso: (${Math.round(startX)},${Math.round(startY)}) → (${Math.round(endX)},${Math.round(endY)})`);

        // Move to start position first (important for lasso registration)
        await page.mouse.move(startX, startY);
        await page.waitForTimeout(300);
        await page.mouse.down();
        await page.waitForTimeout(300);

        // Draw rectangle path: right → down → left → up (closed loop for lasso)
        const midX = (startX + endX) / 2;
        const midY = (startY + endY) / 2;
        // Right side
        await page.mouse.move(endX, startY, { steps: 5 });
        await page.waitForTimeout(100);
        // Bottom right
        await page.mouse.move(endX, endY, { steps: 5 });
        await page.waitForTimeout(100);
        // Bottom left
        await page.mouse.move(startX, endY, { steps: 5 });
        await page.waitForTimeout(100);
        // Back to start (close the loop)
        await page.mouse.move(startX, startY, { steps: 5 });
        await page.waitForTimeout(300);
        await page.mouse.up();

        console.log(`    ✅ Lasso selection done`);
        await page.waitForTimeout(5_000);
      } else {
        console.warn(`    ⚠ Chart area not found for lasso`);
      }
    } catch {
      console.warn(`    ⚠ Lasso selection failed`);
    }

    // Step 3: Click the "Send to Heatmap" icon (4-squares button)
    // DOM: button.heatmapIconBtn with title="Send to Heatmap"
    console.log(`    📊 Step 3: Clicking heatmap icon...`);
    try {
      const heatmapBtnClicked = await page.evaluate(() => {
        const btn = document.querySelector('button.heatmapIconBtn') as HTMLElement | null;
        if (btn && btn.offsetHeight > 0) { btn.click(); return true; }
        // Fallback: button with title "Send to Heatmap"
        const btns = Array.from(document.querySelectorAll('button[title="Send to Heatmap"]'));
        for (const b of btns) {
          if ((b as HTMLElement).offsetHeight > 0) { (b as HTMLElement).click(); return true; }
        }
        return false;
      });

      if (heatmapBtnClicked) {
        console.log(`    ✅ Heatmap icon clicked → generating heatmap`);
        await page.waitForTimeout(10_000);
        await captureKPIWidgets(page);
      } else {
        console.warn(`    ⚠ Heatmap icon not found`);
      }
    } catch {
      console.warn(`    ⚠ Heatmap icon click failed`);
    }

    // Step 4: Click a cell in the generated heatmap to drill to control chart
    // DOM: g.control-chart-button with cursor:pointer inside the heatmap widget
    console.log(`    📊 Step 4: Clicking heatmap drill cell...`);
    try {
      const drillCoords = await page.evaluate(() => {
        // Strategy 1: g.control-chart-button (the arrow button on each row)
        const buttons = Array.from(document.querySelectorAll('g.control-chart-button'));
        for (const btn of buttons) {
          const rect = btn.querySelector('rect') as SVGRectElement | null;
          if (rect) {
            const b = rect.getBoundingClientRect();
            if (b.width > 0 && b.height > 0) {
              return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
            }
          }
        }
        // Strategy 2: any rect with cursor:pointer inside heatmapContainer
        const container = document.querySelector('#heatmapContainer, div[id*="heatmap"]');
        if (container) {
          const rects = Array.from(container.querySelectorAll('rect[style*="cursor: pointer"]'));
          for (const r of rects) {
            const b = (r as SVGRectElement).getBoundingClientRect();
            if (b.width > 0 && b.height > 0) {
              return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
            }
          }
        }
        return null;
      });

      if (drillCoords) {
        await page.mouse.click(drillCoords.x, drillCoords.y);
        console.log(`    ✅ Heatmap drill clicked → control chart`);
        await page.waitForTimeout(10_000);
        await captureKPIWidgets(page);
      } else {
        console.warn(`    ⚠ No heatmap drill cell found`);
      }
    } catch {
      console.warn(`    ⚠ Heatmap drill click failed`);
    }

    console.log(`    ✅ Data Quality Monitor - New complete — ending session`);
    return;
  }
}

// ════════════════════════════════════════════════════════════════════════
// MODULE ENTRY POINT
// ════════════════════════════════════════════════════════════════════════

export async function exploreDataQuality(page: Page): Promise<void> {
  console.log("\n╔══════════════════════════╗\n║  MODULE: Data Quality     ║\n╚══════════════════════════╝");

  const opened = await openModule(page, MOD);
  if (!opened) { console.warn("⏭ Cannot open Data Quality"); return; }

  await maximizeBrowser(page);

  let btnCount = 0;
  try {
    await page.waitForSelector(ALL_OPEN_BTNS, { timeout: 15_000 });
    btnCount = await page.locator(ALL_OPEN_BTNS).count();
  } catch { console.warn("  ⚠ No dashboard buttons"); return; }
  console.log(`  📋 ${btnCount} dashboard button(s)`);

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

    // Skip non-target dashboards BEFORE clicking
    if (!isTargetDashboard(dashName)) {
      console.log(`  ⏭  Skipping non-target: "${dashName}" (btn: "${btnText.trim()}")`);
      continue;
    }

    console.log(`\n${"─".repeat(60)}\n  📂 [${d + 1}/${btnCount}] ${dashName}${btnText ? " (" + btnText.trim() + ")" : ""}\n${"─".repeat(60)}`);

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
      await waitForDashboardLoad(page, `DQ_${d + 1}`);
    } catch {
      await page.waitForTimeout(3_000);
    }

    const realName = await getCurrentDashboardName(page);
    if (realName) dashName = realName;

    // Post-navigation check — skip if not target
    if (!isTargetDashboard(dashName)) {
      console.log(`  ⏭  Skipping non-target (real name): "${dashName}"`);
      continue;
    }

    setContext({ module: MOD.name, dashboard: dashName, tab: "—" });

    try {
      await guardStageDashboardLanding(page, { module: MOD.name, dashboard: dashName });
      await handleDashboard(page, dashName);
    } catch (err) {
      if (err instanceof ProceedToNextDashboard) {
        console.log("  ⏭  Query not found — next dashboard");
      } else {
        console.error(`  ❌ ${dashName}: ${(err as Error).message}`);
      }
    }

  }

  console.log(`\n  ✅ Data Quality module complete`);
}