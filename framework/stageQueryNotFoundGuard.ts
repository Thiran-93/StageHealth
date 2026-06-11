// ============================================================
// stageQueryNotFoundGuard.ts — StageHealth only
//
// When a dashboard's landing page returns "Query Not Found"
// (plain-text body or UI JSON parse error), wait for filter
// APIs to finish, capture screenshot + responses, then skip
// to the next dashboard without hanging on drill-downs.
// ============================================================

import { Page } from "@playwright/test";
import { ProceedToNextDashboard } from "./navigator";
import {
  attachQueryNotFoundScreenshot,
  getAttachedResults,
  isQueryNotFoundPreview,
  setContext,
} from "./apiListener";

const FILTER_API_REGEX =
  /-filter|filter-|get-brand|get-source|get-site|get-prescriber|get-pss-data|get-ir|\/Inventory\//i;

const FILTER_SETTLE_MS     = 8_000;
const FILTER_QUIET_MS      = 1_200;
const FILTER_MAX_WAIT_MS   = 12_000;

async function waitForLandingFilterApis(page: Page): Promise<void> {
  let lastFilterAt = Date.now();
  const start = Date.now();

  const onResponse = (response: { url: () => string }) => {
    if (FILTER_API_REGEX.test(response.url())) {
      lastFilterAt = Date.now();
    }
  };

  page.on("response", onResponse);
  try {
    await page.waitForTimeout(1_500);

    await Promise.race([
      page.waitForLoadState("networkidle", { timeout: FILTER_SETTLE_MS }),
      page.waitForTimeout(FILTER_SETTLE_MS),
    ]).catch(() => {});

    while (Date.now() - start < FILTER_MAX_WAIT_MS) {
      if (Date.now() - lastFilterAt >= FILTER_QUIET_MS) break;
      await page.waitForTimeout(300);
    }
  } finally {
    page.off("response", onResponse);
  }

  console.log(`  ✅ Filter API settle complete (${Math.min(Date.now() - start, FILTER_MAX_WAIT_MS)}ms)`);
}

export async function isQueryNotFoundVisible(page: Page): Promise<boolean> {
  try {
    return await page.evaluate(() => {
      const text = document.body?.innerText || "";
      if (/query\s*not\s*found/i.test(text)) return true;
      if (/unexpected token/i.test(text) && /query not/i.test(text)) return true;

      const nodes = document.querySelectorAll(
        "mat-card, mat-card-title, .card-title, .widget, .ag-overlay-no-rows-center, .error-message, pre"
      );
      for (const node of Array.from(nodes)) {
        const t = node.textContent || "";
        if (/query\s*not\s*found/i.test(t)) return true;
        if (/unexpected token/i.test(t) && /query not/i.test(t)) return true;
      }
      return false;
    });
  } catch {
    return false;
  }
}

function hasQueryNotFoundApis(module: string, dashboard: string): boolean {
  return getAttachedResults().some(r =>
    r.module === module &&
    r.dashboard === dashboard &&
    isQueryNotFoundPreview(r.preview ?? "")
  );
}

function countFilterApis(module: string, dashboard: string): number {
  return getAttachedResults().filter(r =>
    r.module === module &&
    r.dashboard === dashboard &&
    FILTER_API_REGEX.test(r.endpoint)
  ).length;
}

/**
 * Call immediately after a dashboard opens and initial load completes.
 * Throws ProceedToNextDashboard when landing page has query-not-found.
 */
export async function guardStageDashboardLanding(
  page: Page,
  opts: { module: string; dashboard: string }
): Promise<void> {
  const navPath = [opts.module, opts.dashboard, "Landing"].join(" → ");
  setContext({ module: opts.module, dashboard: opts.dashboard, tab: "Landing" });

  console.log(`  🔍 Stage guard: waiting for filter + landing APIs...`);
  await waitForLandingFilterApis(page);

  const filterCount = countFilterApis(opts.module, opts.dashboard);
  console.log(`  📡 Filter-related API responses captured: ${filterCount}`);

  const uiHit  = await isQueryNotFoundVisible(page);
  const apiHit = hasQueryNotFoundApis(opts.module, opts.dashboard);

  if (!uiHit && !apiHit) {
    console.log(`  ✅ Stage guard: landing page OK — continuing`);
    setContext({ tab: "—" });
    return;
  }

  console.warn(
    `  ⚠ Query Not Found on "${opts.dashboard}"` +
    ` (ui=${uiHit}, api=${apiHit}) — screenshot + skip`
  );

  await attachQueryNotFoundScreenshot(page, opts.module, opts.dashboard, navPath);
  setContext({ tab: "—" });
  throw new ProceedToNextDashboard();
}
