# Glaukos SCRAII Stage API Health Framework — Overview & Guide

> **Environment:** **Stage** — `https://stage.scraii.com`  
> **Project path:** `c:\Users\Thiranr\Desktop\StageHealth`  
> **Purpose of this document:** Share this with an AI assistant (or teammate) to quickly understand what this automation framework does, how it is structured, and what Glaukos-specific behavior has been implemented.  
> **Last updated:** June 2026

---

## 1. What This Project Does

This is a **Playwright + TypeScript** automation framework that logs into **SCRAII Stage** (`stage.scraii.com`), navigates every configured dashboard under the **Glaukos** client, performs UI interactions (tabs, drill-downs, expand icons, map clicks, etc.), and **captures API responses** triggered by those interactions.

Each captured API is classified as:

| Category | Meaning |
|----------|---------|
| **PASSED** | HTTP 2xx and response body looks healthy |
| **FAILED** | HTTP error or Oracle/SQL error in body |
| **NO_DATA** | API returned empty / zero rows |

At the end of a run, an **Excel report** is written to `/reports` and an HTML dashboard may open automatically.

This project is modeled on the **Sanofi** framework but lives in a **separate folder** with Glaukos-specific adaptations.

---

## 2. Project Isolation (Important)

| | **Glaukos Stage (this project)** | **Glaukos Prod** | **Sanofi (reference)** |
|---|-----------------------------------|------------------|------------------------|
| **Path** | `c:\Users\Thiranr\Desktop\StageHealth` | `c:\Users\Thiranr\Desktop\ProdHealth` | `c:\Users\Thiranr\Desktop\Projects\ApiTesting\ProdHealth` |
| **URL** | `https://stage.scraii.com` | `https://www.scraii.com` | Prod Sanofi |
| **Client** | Glaukos | Glaukos | Sanofi |
| **Brand filter** | Skipped — uses app default | Skipped | Switches to Rezurock |
| **Source filter (LOOPBACK)** | Skipped — uses default source | Skipped | Switches to LOOPBACK |
| **Data Quality** | DQM-New skipped (not configured) | DQM-New skipped | Full DQM-New |
| **FRM dashboards** | 5 Glaukos-specific dashboards | 5 Glaukos dashboards | Full Sanofi FRM/Sales set |

**Rule:** Only edit files under `Desktop\StageHealth` for stage work. Prod changes go in `Desktop\ProdHealth`. Never modify Sanofi `ApiTesting\ProdHealth`.

---

## 3. Tech Stack

- **Playwright** (`@playwright/test`) — browser automation
- **TypeScript** — framework code
- **dotenv** — credentials from `.env`
- **xlsx** — Excel report generation

---

## 4. Project Structure

```
StageHealth/
├── .env                          # SC_RAII_USER, SC_RAII_PASS, optional overrides
├── playwright.config.ts          # Headed, no timeouts, 1 worker, sequential
├── package.json                  # npm run test:* scripts
├── docs/
│   └── FRAMEWORK_GUIDE.md        # ← this file
├── tests/
│   ├── allModules.spec.ts        # Full scan: Ops → Inv → DQ → FRM
│   ├── operations.spec.ts
│   ├── inventory.spec.ts
│   ├── dataQuality.spec.ts
│   └── frm.spec.ts
├── framework/
│   ├── auth.ts                   # Login + MFA + Glaukos client selection
│   ├── apiListener.ts            # Intercepts & classifies API calls
│   ├── navigator.ts              # Shared navigation helpers (open module, tabs, expand, etc.)
│   ├── dashboardWait.ts          # Spinner/heatmap/content readiness waits
│   ├── excelReporter.ts          # Writes Excel + opens HTML dashboard
│   ├── types.ts                  # ApiResult, ModuleConfig interfaces
│   ├── index.ts                  # exploreAllModules() orchestrator
│   ├── modules/                  # Thin re-exports to navigators
│   │   ├── operations.ts
│   │   ├── inventory.ts
│   │   ├── dataQuality.ts
│   │   └── frm.ts
│   └── navigators/               # Per-module dashboard logic
│       ├── operationsNavigator.ts
│       ├── inventoryNavigator.ts
│       ├── dataQualityNavigator.ts
│       ├── frmNavigator.ts
│       └── frmSalesNavigator.ts  # Shared FRM navigation (also used by Sanofi pattern)
└── reports/                      # Generated Excel health reports
```

---

## 5. End-to-End Test Flow

```
┌─────────────┐    ┌──────────────┐    ┌─────────────────────┐    ┌──────────────┐
│ loginWithMFA│ →  │ attachApi    │ →  │ explore<Module>()   │ →  │ generateExcel│
│ (auth.ts)   │    │ Listener     │    │ per module navigator│    │ (reports/)   │
└─────────────┘    └──────────────┘    └─────────────────────┘    └──────────────┘
```

### Per-module loop (same pattern everywhere)

1. `openModule(page, { name, menuSelector })` — click sidebar menu item
2. Count **View** buttons on module landing page
3. For each dashboard button:
   - Click **View** → wait for dashboard load
   - `setContext({ module, dashboard, tab })` — tag APIs in report
   - `captureKPIWidgets(page)` — settle + let APIs fire
   - Run dashboard-specific drill-down logic
   - Return to module list (or go back) → next dashboard

### API labeling

`setContext()` in `apiListener.ts` stamps every intercepted API with:

- `module` — e.g. Operations, FRM
- `dashboard` — e.g. Patient List, SOC List
- `tab` — e.g. `ShowBy[State] > Sites List > Expand`

---

## 6. Environment & Configuration

### Required `.env` variables

```env
SC_RAII_USER=your@email.com
SC_RAII_PASS=yourpassword
```

### Optional overrides

```env
BASE_URL=https://stage.scraii.com
SC_RAII_CLIENT=Glaukos
SC_RAII_BRAND=Rezurock          # Ignored for Glaukos (brand filter is skipped)
OPEN_DASHBOARD=false            # Skip auto-opening HTML dashboard after report
```

### Playwright config highlights

- `timeout: 0` — full scan can take 15–20+ minutes
- `workers: 1` — single browser session
- `headless: false` by default — MFA requires headed mode
- Screenshots/video on failure; trace on first retry

---

## 7. Authentication (`framework/auth.ts`)

1. Navigate to `/login`, fill email/password
2. Wait for MFA input → **`page.pause()`** — human enters MFA code in browser, clicks **Resume** in Playwright Inspector
3. Click Verify
4. Select client **Glaukos** from `mat-select`
5. Confirm popup
6. Optionally handle **Select Config → S3** popup (if present)
7. `page.reload()` + settle — ensures app shell is ready before module navigation

**Note:** Auth state is not persisted between runs. Each run requires manual MFA unless that is added later.

---

## 8. API Capture (`framework/apiListener.ts`)

### What gets tracked

Regex matches paths like:

```
/PSS/ | /FRM/ | /DQM/ | /Sales/ | /Operations/
get-pss-data | get-patient-list | get-frm | get-dqm
-filter | execution
```

### Classification rules

- **FAILED** if HTTP status ≥ 400, or body contains `ORA-`, `oracle error`, `exception`, etc.
- **NO_DATA** if body contains `no data`, `no records`, `0 rows`, etc.
- **PASSED** otherwise, with optional numeric `count` extracted from JSON body

### Key function for navigators

```typescript
setContext({ module?: string; dashboard?: string; tab?: string })
captureKPIWidgets(page)  // from navigator.ts — triggers settle + API capture window
```

---

## 9. Reporting (`framework/excelReporter.ts`)

Output: `reports/SCRAII_Stage_Health_<timestamp>.xlsx`

| Sheet | Contents |
|-------|----------|
| SUMMARY | Pass/fail/no-data counts per module |
| PASSED_APIS | Healthy APIs with counts |
| FAILED_APIS | HTTP/body errors |
| NO_DATA_APIS | Empty responses |
| ERROR_DETAIL | Full error previews |

Console also prints per-module totals at end of `allModules.spec.ts`.

---

## 10. Shared Navigation (`framework/navigator.ts`)

Key exported helpers used across all modules:

| Function | Purpose |
|----------|---------|
| `openModule()` | Open sidebar module by menu ID |
| `getDashboardName()` | Read dashboard title from View button card |
| `applyBrandFilter()` | **Glaukos: no-op** (logs skip) |
| `captureKPIWidgets()` | Wait for content + capture APIs |
| `navigateTabs()` | Click all `.mat-tab-label` tabs |
| `drillAgGrid()` | Expand `gridload_circle` + dblclick heatmap cells |
| `clickBackArrow()` | Navigate back after drill-down |
| `waitForDashboardLoad()` | Spinner + content ready (in `dashboardWait.ts`) |

### Common selectors

```typescript
ALL_OPEN_BTNS     = 'button:has-text("View")'   // dashboard open buttons
EXPAND_ICON       = '[data-mat-icon-name="gridload_circle"]'
TAB_SEL           = '.mat-tab-label'
SHOW_BY_SELECT    = 'mat-select.sort_by_select' / 'select.sort_by_select'
BRAND_FILTER      = env SC_RAII_BRAND or "Rezurock" (skipped for Glaukos)
```

### Glaukos timing constant (Operations)

```typescript
GLAUKOS_POST_LOAD_MS = 12_000  // extra settle after heatmap/spinner clears
```

---

## 11. Module Reference

### 11.1 Operations — `[id="100101"]`

**File:** `framework/navigators/operationsNavigator.ts`

Most dashboards reuse Sanofi drill-down logic **without LOOPBACK source switching**.

| Dashboard / Pattern | Glaukos Behavior |
|---------------------|------------------|
| **DPM / DEM Live** | Wait for heatmap → 12s settle → capture → expand icon → dblclick cell → control chart popup → close |
| **DPM / DEM History** | Capture → simple ag-grid expand (no dblclick) |
| **DPM iCare** | Default source only, expand + dblclick |
| **Data Validation Monitor (DVM)** | 3-page drill: source chart → file type row → error details |
| **Smoke Test Monitor (STM)** | Skip date cycling if widgets already have data → click treemap → 10s popup wait → expand dropdown/`gridload_circle` → capture → close popup |
| **Outstanding Defects** | **Capture only** — no expand/customLinkLabel/back/Defects tab drill-downs |
| **Dispense Trend (Ops)** | Tab clicks only |
| **Missing Token IDs** | Brand skip → capture |
| **Other dashboards** | `navigateTabs()` on default source |
| **Excluded** | Outstanding Defects-Ops, Inventory Reconciliation-Ops, Dispense Trend-Ops, non-internal Data Extract Monitor |

---

### 11.2 Inventory — `[id="100107"]`

**File:** `framework/navigators/inventoryNavigator.ts`

Sanofi IR flows restored, **no LOOPBACK** source switch.

| Dashboard | Behavior |
|-----------|----------|
| **IR Pre-ODS** | `drillIRPreODS()` — click difference cell → IR Details tab → expand icon → ShowBy options → row arrows |
| **IR Main** | `navigateIRMainTabs()` — IR Summary + Inventory Reconciliation tabs → ShowBy + row arrows + IR-SP column headers |
| **After drill** | `navigateBackToFirst()` — click back arrow until at landing |

---

### 11.3 Data Quality — `[id="100108"]`

**File:** `framework/navigators/dataQualityNavigator.ts`

| Dashboard | Glaukos Behavior |
|-----------|------------------|
| **Dispense Trend** | Click each tab → capture (no heatmap drill) |
| **Data Quality Monitor (DQM)** | Capture only |
| **Data Quality Monitor - New** | **Skipped** — not configured for Glaukos yet |

---

### 11.4 FRM — `[id="100110"]`

**Files:** `frmNavigator.ts` → `frmSalesNavigator.ts`

Glaukos has **5 dashboards** (View buttons on FRM landing page):

| # | Dashboard | Behavior |
|---|-----------|----------|
| 1 | **Patient Awaiting Therapy** | ShowBy loop → click `circle.treeCircle` → wait 12s for popup → expand dropdown icon → click "Patients" link → Patient List → Patient Card → back |
| 2 | **Patient List** | Click numeric Patient ID (skip header "DU Patient ID") → Patient Card → highlighted gantt bar → TX popup → capture → close → back |
| 3 | **SOC List** | See detailed flow below |
| 4 | **Prescriber List** | Click prescriber name → Prescriber Card → Patient List → Patient Card (highlighted bar) → back chain |
| 5 | **SOC Patient List** | **Capture only** after dashboard loads — no drill-down |

#### SOC List detailed flow (`handleSocList`)

**ShowBy: State (default)**
1. Capture APIs after map loads (`duc-us-map#territory-map`)
2. Click a dark-blue / high-value state (e.g. IL 228)
3. Page scrolls to **Sites List** grid
4. Click **Expand All** (`gridload_circle`) → capture
5. Click expand again to minimize

**ShowBy: SOC**
1. Select SOC from dropdown
2. Click highest-value bubble on map (e.g. 31, 22)
3. Wait for Sites List grid
4. Expand → capture → minimize
5. Next dashboard

#### Patient Card gantt interaction (shared across PAT, Patient List, Prescriber List)

1. Navigate all Patient Card tabs → capture
2. Click **Expand All** gantt icon (`gridload_circle`)
3. Click **highlighted/bold** `path.timeRect` bar aligned with bold tree row (e.g. orange "ENROLLMENT RECEIVED")
4. Wait for `app-transaction-detail-popup` (15s timeout)
5. Expand accordion sections → capture
6. Close popup → back

#### Patient ID click rules

Skips header cells and non-numeric text. Only clicks values matching numeric Patient IDs (3+ digits).

---

## 12. Run Commands

```bash
cd c:\Users\Thiranr\Desktop\StageHealth

# Install dependencies (first time)
npm install
npm run install:browsers

# Full scan (all 4 modules, ~15–20 min)
npm run test:all

# Individual modules
npm run test:ops
npm run test:inv
npm run test:dq
npm run test:frm

# View last Playwright HTML report
npm run report
```

### Typical headed workflow

1. Run `npm run test:all` (or a single module)
2. Browser opens → enter MFA when paused
3. Click **Resume** in Playwright Inspector
4. Watch console logs for dashboard-by-dashboard progress
5. Check `reports/` for Excel output when done

---

## 13. Debugging Tips

### When a dashboard misbehaves

1. Run single module: `npm run test:frm` (faster iteration)
2. Use Playwright Inspector during `page.pause()` at MFA, or add temporary `page.pause()` in navigator
3. Check `playwright-report/` and `test-results/` for screenshots/video on failure
4. Share with AI:
   - Dashboard name + module
   - Console log snippet
   - Playwright Inspector locator that failed
   - Screenshot of target element (with DevTools attributes)

### Common Glaukos issues already addressed

| Issue | Fix applied |
|-------|-------------|
| Heatmap clicked before data loaded | `GLAUKOS_POST_LOAD_MS = 12s` + `waitForHeatmapLoad()` |
| STM kept cycling dates despite loaded widgets | `stmHasWidgetData()` checks treemap rects, KPIs, grid rows |
| Outstanding Defects hung on expand/customLinkLabel | Changed to capture-only |
| SOC Patient List clicked "DU Patient ID" header | Dedicated capture-only handler |
| Patient Card clicked wrong gantt bar | `clickHighlightedGanttBar()` targets bold tree row + aligned bar |
| IR dashboards did nothing | Restored `drillIRPreODS` / `navigateIRMainTabs` without LOOPBACK |

---

## 14. Key Design Principles

1. **Minimize scope** — Glaukos differences are isolated in navigator `if` blocks; shared Sanofi logic is reused where behavior matches.
2. **API context tagging** — Every `setContext()` call ensures report rows are traceable to exact UI state.
3. **No brand/source switching** — Glaukos uses app defaults throughout.
4. **Sequential single session** — One login, one browser, all modules in order.
5. **Human MFA gate** — Auth pauses for manual MFA entry; not yet automated.

---

## 15. Known Constraints & Future Work

| Item | Status |
|------|--------|
| DQM-New dashboard | Not configured for Glaukos — skipped |
| Auth state reuse | Not implemented — MFA every run |
| SOC List | Implemented (State + SOC ShowBy flows) |
| KPI Dashboard / Extracts / Loopback in FRM | Code exists in `frmSalesNavigator.ts` but Glaukos FRM only has 5 dashboards |
| Field Sales module | Not in Glaukos scope yet |

---

## 16. How to Use This Doc with AI

When starting a new AI session for this project, share:

1. **This file** (`docs/FRAMEWORK_GUIDE.md`)
2. **The specific issue** — module, dashboard name, what happened vs. expected
3. **Constraint** — only edit `c:\Users\Thiranr\Desktop\StageHealth` for stage; prod is `Desktop\ProdHealth`; never Sanofi `ApiTesting\ProdHealth`
4. **Screenshot or Inspector log** if debugging a selector

### Example prompt

> Read `docs/FRAMEWORK_GUIDE.md`. In Glaukos FRM → SOC List, the State click works but the expand icon is not found after scroll. Fix only `frmSalesNavigator.ts` without affecting other dashboards.

### Files AI will most often edit

| Task | Primary file(s) |
|------|-----------------|
| Login / client selection | `framework/auth.ts` |
| Shared helpers / brand skip | `framework/navigator.ts` |
| Operations dashboard logic | `framework/navigators/operationsNavigator.ts` |
| Inventory IR flows | `framework/navigators/inventoryNavigator.ts` |
| Data Quality | `framework/navigators/dataQualityNavigator.ts` |
| FRM / SOC / Patient Card | `framework/navigators/frmSalesNavigator.ts` |
| Wait timing | `framework/dashboardWait.ts` |
| API tracking rules | `framework/apiListener.ts` |

---

## 17. Quick Reference — Module Menu IDs

| Module | Sidebar selector |
|--------|-----------------|
| Operations | `[id="100101"]` |
| Inventory | `[id="100107"]` |
| Data Quality | `[id="100108"]` |
| FRM | `[id="100110"]` |

---

*This document reflects the framework state as of the Glaukos implementation phase. Update it when new modules, dashboards, or behavioral changes are added.*
