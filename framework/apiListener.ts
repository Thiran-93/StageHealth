// ============================================================
// apiListener.ts — Intercepts all tracked API calls
// Sets currentModule / currentDashboard / currentTab
// via setContext() called from navigator.ts
// ============================================================

import { Page } from "@playwright/test";
import path from "path";
import fs from "fs";
import { ApiResult } from "./types";

const TRACKED_API_REGEX =
  /(\/PSS\/|\/FRM\/|\/DQM\/|\/Sales\/|\/Operations\/|\/Inventory\/|get-pss-data|get-patient-list|get-frm|get-dqm|get-ir|get-brand|get-source|get-site|get-prescriber|-filter|filter-|execution)/i;

const STATIC_ASSET_REGEX =
  /\/assets\/|\.(?:svg|png|jpe?g|gif|webp|css|js|mjs|map|woff2?|ttf|eot|ico)(?:\?|$)/i;

/** Skip page shell navigations and static assets — not health-check APIs. */
function shouldTrackUrl(url: string, method: string): boolean {
  if (!TRACKED_API_REGEX.test(url)) return false;
  if (STATIC_ASSET_REGEX.test(url)) return false;
  if (/^https?:\/\/[^/]+\/dashboard\//i.test(url) && method === "GET") return false;
  return true;
}

const NO_DATA_BODY_REGEX =
  /(query not found|no data|no records|0 rows)/i;

export const QUERY_NOT_FOUND_REGEX = /query\s*not\s*found/i;

let _attachedResults: ApiResult[] = [];

export function getAttachedResults(): ApiResult[] {
  return _attachedResults;
}

export function isQueryNotFoundPreview(preview: string): boolean {
  return QUERY_NOT_FOUND_REGEX.test(preview || "");
}

let _currentModule    = "UNKNOWN";
let _currentDashboard = "UNKNOWN";
let _currentTab       = "—";
let _actionLog: string[] = [];
let _screenshotDir: string | null = null;

const SCREENSHOT_DEBOUNCE_MS = 4_000;
const _lastScreenshotAt = new Map<string, number>();

function isPlaceholder(v: string): boolean {
  return !v || v === "—" || v === "UNKNOWN";
}

function appendAction(action: string): void {
  const trimmed = action.trim();
  if (!trimmed) return;
  if (_actionLog.length > 0 && _actionLog[_actionLog.length - 1] === trimmed) return;
  _actionLog.push(trimmed);
}

function buildNavigationPath(): string {
  const parts: string[] = [];
  if (!isPlaceholder(_currentModule))    parts.push(_currentModule);
  if (!isPlaceholder(_currentDashboard)) parts.push(_currentDashboard);
  if (!isPlaceholder(_currentTab))       parts.push(_currentTab);
  return parts.length > 0 ? parts.join(" → ") : "Unknown location";
}

function isLoopbackContext(): boolean {
  return _currentDashboard.toLowerCase().includes("loopback");
}

function isBeforeTabSelection(): boolean {
  return _currentTab === "—" || _currentTab === "Default";
}

function buildEndpointTriggerStep(endpoint: string, method: string): string {
  const ep = endpoint.toLowerCase();

  if (ep.includes("get-execution-details")) {
    if (isLoopbackContext() && isBeforeTabSelection()) {
      return [
        `Stay on Loopback default view — do NOT click any tab yet`,
        `Open DevTools → Network → filter: get-execution-details`,
        `Look for HTTP 400 where request body has api_key as an object (not a number)`,
      ].join("\n   ");
    }
    return `Wait for heatmap/calendar widgets to load (auto-fires ${endpoint})`;
  }
  if (ep.includes("hub-reason-code-filter") || ep.includes("reason-code-filter")) {
    return `Prescriber Card loads filter dropdowns (fires ${endpoint})`;
  }
  if (ep.includes("-filter")) {
    return `Page loads filter dropdown data (fires ${endpoint})`;
  }
  if (ep.includes("get-pss-data") || ep.includes("get-patient-list")) {
    return `Grid data loads (fires ${endpoint})`;
  }
  return `API call completes: ${method} ${endpoint}`;
}

function buildReproSteps(endpoint: string, method: string): string {
  const steps: string[] = ["1. Login to SCRAII application"];
  let n = 2;

  for (const action of _actionLog) {
    steps.push(`${n++}. ${action}`);
  }
  const trigger = buildEndpointTriggerStep(endpoint, method);
  for (const line of trigger.split("\n   ")) {
    steps.push(`${n++}. ${line}`);
  }

  return steps.join("\n");
}

function extractApiKey(parsed: Record<string, unknown>): string | undefined {
  const raw = parsed.api_key ?? parsed.apiKey ?? parsed.token;
  if (raw === null || raw === undefined) return undefined;
  if (typeof raw === "string" || typeof raw === "number" || typeof raw === "boolean") {
    return String(raw);
  }
  if (typeof raw === "object") {
    return JSON.stringify(raw);
  }
  return String(raw);
}

function isBodyError(preview: string, status: number): boolean {
  if (status >= 400) return true;
  if (status < 200 || status >= 300) return false;

  if (/ORA-\d+/i.test(preview)) return true;
  if (/oracle error/i.test(preview)) return true;
  if (/sql error/i.test(preview)) return true;
  if (/execution error/i.test(preview)) return true;
  if (/stacktrace/i.test(preview)) return true;
  if (/"\s*error\s*"\s*:\s*\{/i.test(preview)) return true;
  if (/"\s*errorMessage\s*"\s*:\s*"[^"]*(?:ORA-|exception|error)/i.test(preview)) return true;
  if (/hub_status_reason_code|reason_code_desc/i.test(preview)) return false;
  if (/EXCEPTION DENIED|COVERAGE-DENIED|ENROLL-ENROLL/i.test(preview)) return false;
  if (/"(?:message|detail)"\s*:\s*"[^"]*(?:Exception:|exception occurred|unhandled exception)/i.test(preview)) {
    return true;
  }
  return false;
}

function isAutomationGlitch(
  status: number,
  preview: string,
  apiKey?: string,
  requestBody?: string
): boolean {
  if (status !== 400) return false;

  const hay = `${preview} ${requestBody ?? ""} ${apiKey ?? ""}`;
  if (/Path 'api_key'|Unexpected character.*api_key/i.test(hay)) return true;
  if (apiKey && (apiKey.startsWith("{") || apiKey.startsWith("["))) return true;

  return false;
}

export function setContext(opts: {
  module?:    string;
  dashboard?: string;
  tab?:       string;
  action?:    string;
}): void {
  if (opts.module !== undefined) {
    _currentModule = opts.module;
    if (!isPlaceholder(opts.module)) {
      _actionLog = [`Sidebar → ${opts.module}`];
    }
  }
  if (opts.dashboard !== undefined) _currentDashboard = opts.dashboard;
  if (opts.tab !== undefined) _currentTab = opts.tab;
  if (opts.action) appendAction(opts.action);
}

function ensureScreenshotDir(): string {
  if (!_screenshotDir) {
    _screenshotDir = path.join(process.cwd(), "reports", "screenshots");
    fs.mkdirSync(_screenshotDir, { recursive: true });
  }
  return _screenshotDir;
}

export async function captureFailureScreenshot(
  page: Page,
  endpoint: string,
  navPath: string
): Promise<{ path: string; id: string } | undefined> {
  const key = `${navPath}|${endpoint}`;
  const now = Date.now();
  const last = _lastScreenshotAt.get(key) ?? 0;
  if (now - last < SCREENSHOT_DEBOUNCE_MS) return undefined;
  _lastScreenshotAt.set(key, now);

  try {
    const dir = ensureScreenshotDir();
    const slug = endpoint.replace(/[^a-z0-9]+/gi, "_").replace(/^_+|_+$/g, "").slice(0, 48);
    const id = `fail_${Date.now()}_${slug || "api"}`;
    const file = path.join(dir, `${id}.png`);
    await page.screenshot({ path: file, type: "png", fullPage: false });
    return { path: file, id };
  } catch {
    return undefined;
  }
}

interface CapturedValue {
  key:   string;
  value: number;
}

function extractSimpleValues(body: unknown): CapturedValue[] | null {
  if (typeof body === "number" && isFinite(body)) {
    return [{ key: "_root_", value: body }];
  }
  if (Array.isArray(body)) {
    return [{ key: "count", value: body.length }];
  }
  if (typeof body !== "object" || body === null) return null;

  const obj  = body as Record<string, unknown>;
  const keys = Object.keys(obj);
  if (keys.length === 0) return null;

  const numeric: CapturedValue[] = [];
  let hasNested = false;

  for (const k of keys) {
    const v = obj[k];
    if (typeof v === "number" && isFinite(v)) {
      numeric.push({ key: k, value: v });
    } else if (typeof v === "object" && v !== null) {
      hasNested = true;
    }
  }

  if (numeric.length === 0) return null;
  if (numeric.length === 1) return numeric;
  if (!hasNested && numeric.length <= 8) return numeric;
  return null;
}

function extractErrorDetail(preview: string): string | undefined {
  const validation = preview.match(/"api_key"\s*:\s*\[\s*"([^"]{10,200})"/i);
  if (validation) return validation[1].trim();

  const patterns = [
    /ORA-\d+[^"]{0,200}/i,
    /oracle error[^"]{0,200}/i,
    /sql error[^"]{0,200}/i,
    /execution error[^"]{0,200}/i,
    /stacktrace[^"]{0,200}/i,
    /"(?:message|errors|title)"\s*:\s*"([^"]{0,200})"/i,
  ];
  for (const pattern of patterns) {
    const match = preview.match(pattern);
    if (match) {
      const text = (match[1] ?? match[0]).trim();
      if (!/EXCEPTION DENIED|reason_code/i.test(text)) return text;
    }
  }
  return undefined;
}

function buildFailureReason(
  status: number,
  preview: string,
  failureType?: string,
  apiKey?: string
): string {
  if (failureType === "AUTOMATION_GLITCH") {
    return `Automation timing issue (HTTP 400) — api_key sent as object instead of number: ${apiKey ?? "invalid"}`;
  }
  if (status === 0) return "Network error — the request did not complete";
  if (status === 401) return "Unauthorized (HTTP 401) — session may have expired during the scan";
  if (status === 403) return "Forbidden (HTTP 403) — user does not have access to this API";
  if (status === 404) return "Not found (HTTP 404) — endpoint or resource is missing";
  if (status === 408) return "Request timeout (HTTP 408)";
  if (status === 429) return "Rate limited (HTTP 429) — too many requests";
  if (status >= 500) return `Server error (HTTP ${status}) — backend failed to process the request`;
  if (status >= 400) return `Client error (HTTP ${status}) — request was rejected by the server`;
  if (/ORA-\d+/.test(preview)) return "Oracle database error in response body";
  if (/oracle error/i.test(preview)) return "Oracle error reported in the API response";
  if (/sql error/i.test(preview)) return "SQL error reported in the API response";
  if (/stacktrace/i.test(preview)) return "Application exception with stack trace in response body";
  if (/execution error/i.test(preview)) return "Execution error reported in the API response";
  if (/"\s*error\s*"\s*:\s*\{/i.test(preview)) return "API returned a structured error object";
  return "API failed — expand Detail to inspect the response body";
}

/** Attach landing-page screenshot to query-not-found API rows (StageHealth guard). */
export async function attachQueryNotFoundScreenshot(
  page: Page,
  module: string,
  dashboard: string,
  navPath: string
): Promise<void> {
  const matches = _attachedResults.filter(r =>
    r.module === module &&
    r.dashboard === dashboard &&
    isQueryNotFoundPreview(r.preview ?? "")
  );

  const shot = await captureFailureScreenshot(page, "landing-query-not-found", navPath);
  if (!shot) return;

  if (matches.length === 0) {
    _attachedResults.push({
      module,
      dashboard,
      tab: "Landing",
      endpoint: "(dashboard landing — query not found)",
      method: "GET",
      status: 200,
      category: "NO_DATA",
      preview: "Query Not Found",
      failureReason: "Query not found on dashboard landing page (stage)",
      navigationPath: navPath,
      reproSteps: "Dashboard opened on stage — primary data API returned Query Not Found",
      screenshotPath: shot.path,
      screenshotId: shot.id,
      failureType: "REAL_FAILURE",
    });
    console.log(`  📷 Query-not-found landing screenshot saved (${shot.id}.png)`);
    return;
  }

  for (const r of matches) {
    if (!r.screenshotPath) {
      r.screenshotPath = shot.path;
      r.screenshotId   = shot.id;
    }
    r.failureReason = r.failureReason || "Query not found on dashboard landing page (stage)";
  }
  console.log(`  📷 Screenshot attached to ${matches.length} query-not-found API(s)`);
}

export function attachApiListener(page: Page, results: ApiResult[]): void {
  _actionLog = [];
  _attachedResults = results;

  page.on("response", async (response) => {
    const url = response.url();
    const method = response.request().method();
    if (!shouldTrackUrl(url, method)) return;

    const status = response.status();

    let apiKey:         string | undefined;
    let requestBody:    string | undefined;
    let count:          number | undefined;
    let capturedKeys:   string | undefined;
    let preview        = "";
    let failureReason: string | undefined;
    let errorMessage:  string | undefined;
    let failureType:     string | undefined;
    let screenshotPath: string | undefined;
    let screenshotId:   string | undefined;

    try {
      const postData = response.request().postData();
      if (postData) {
        requestBody = postData.length > 2000 ? postData.substring(0, 2000) + "…" : postData;
        const parsed = JSON.parse(postData) as Record<string, unknown>;
        apiKey = extractApiKey(parsed);
      }
    } catch { /* no body or non-JSON */ }

    try {
      const parsedUrl = new URL(url);
      const qKey = parsedUrl.searchParams.get("api_key")
        ?? parsedUrl.searchParams.get("apiKey")
        ?? parsedUrl.searchParams.get("token");
      if (qKey && !apiKey) apiKey = qKey;
    } catch { /* relative URL */ }

    try {
      const raw = await response.text();
      const previewLimit = status >= 400 || isBodyError(raw, status) ? 12_000 : 3000;
      preview = raw.length > previewLimit ? raw.substring(0, previewLimit) + "…" : raw;

      if (status >= 200 && status < 300) {
        const trimmed = raw.trim();
        if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
          try {
            const parsed = JSON.parse(raw);
            const simple = extractSimpleValues(parsed);
            if (simple !== null && simple.length > 0) {
              count = simple[0].value;
              capturedKeys = simple.length === 1
                ? simple[0].key
                : simple.map(e => `${e.key}=${e.value}`).join(", ");
            } else {
              const fallback = raw.match(
                /"(?:count|total|patientCount|recordCount|rowCount|size|length)"\s*:\s*(\d+)/i
              );
              if (fallback) count = Number(fallback[1]);
            }
          } catch { /* invalid JSON */ }
        }
      }
    } catch {
      preview = `[Body unreadable — HTTP ${status}]`;
    }

    let category: ApiResult["category"];
    if (isBodyError(preview, status)) {
      category = "FAILED";
    } else if (NO_DATA_BODY_REGEX.test(preview) || count === 0) {
      category = "NO_DATA";
    } else {
      category = "PASSED";
    }

    let endpoint = url;
    try { endpoint = new URL(url).pathname; } catch {}

    const navigationPath = buildNavigationPath();
    const reproSteps     = buildReproSteps(endpoint, method);

    // Never log rows without a resolved module + dashboard (sidebar icons, pre-navigation noise).
    if (isPlaceholder(_currentModule) || isPlaceholder(_currentDashboard)) return;

    const isQueryNotFound = isQueryNotFoundPreview(preview);

    if (category === "FAILED") {
      if (isAutomationGlitch(status, preview, apiKey, requestBody)) {
        failureType = "AUTOMATION_GLITCH";
      } else {
        failureType = "REAL_FAILURE";
      }
      failureReason = buildFailureReason(status, preview, failureType, apiKey);
      errorMessage  = extractErrorDetail(preview);

      const shot = await captureFailureScreenshot(page, endpoint, navigationPath);
      if (shot) {
        screenshotPath = shot.path;
        screenshotId   = shot.id;
      }
    } else if (category === "NO_DATA" && isQueryNotFound) {
      failureReason = "Query not found in API response (stage)";
      failureType   = "REAL_FAILURE";
      errorMessage  = extractErrorDetail(preview) ?? "Query Not Found";

      const shot = await captureFailureScreenshot(page, endpoint, navigationPath);
      if (shot) {
        screenshotPath = shot.path;
        screenshotId   = shot.id;
      }
    }

    const entry: ApiResult = {
      module:    _currentModule,
      dashboard: _currentDashboard,
      tab:       _currentTab,
      endpoint,
      method,
      status,
      apiKey,
      count,
      capturedKeys,
      category,
      preview,
      failureReason,
      errorMessage,
      navigationPath,
      reproSteps,
      screenshotPath,
      screenshotId,
      failureType,
      requestBody,
    };

    results.push(entry);

    const glitchTag = failureType === "AUTOMATION_GLITCH" ? " | ⚡ glitch" : "";
    const countPart = capturedKeys
      ? ` | ${capturedKeys}`
      : count !== undefined ? ` | count: ${count}` : "";
    const failPart = category === "FAILED" && failureReason ? ` | ${failureReason}` : "";
    const locPart  = navigationPath !== "Unknown location" ? ` | @ ${navigationPath}` : "";
    const shotPart = screenshotPath ? " | 📷" : "";

    console.log(
      `  📡 [${category}] ${method} ${endpoint}` +
      ` — HTTP ${status}` +
      (apiKey ? ` | key: ${apiKey}` : "") +
      countPart + locPart + failPart + glitchTag + shotPart
    );
  });
}
