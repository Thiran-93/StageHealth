# StageHealth — Glaukos SCRAII Stage API Health Framework

Playwright + TypeScript automation for **stage.scraii.com** (Glaukos client).

This is a **stage clone** of the Prod framework (`ProdHealth`). Same navigators, drill-downs, and modules — only the environment URL and report naming differ.

## Environment

| Setting | Value |
|---------|-------|
| **URL** | `https://stage.scraii.com` |
| **Client** | Glaukos |
| **Credentials** | Same as Prod (`SC_RAII_USER` / `SC_RAII_PASS` in `.env`) |

## Project layout

Mirrors ProdHealth:

```
Desktop/
├── ApiTesting/             # Sanofi / shared reference
├── ProdHealth/             # Production (www.scraii.com)
└── StageHealth/            # ← this project (stage.scraii.com)
    ├── .env
├── framework/              # Auth, navigators, API listener, reporters
├── tests/                  # Playwright specs (ops, inv, dq, frm, all)
├── reports/                # Excel output: SCRAII_Stage_Health_*.xlsx
└── docs/FRAMEWORK_GUIDE.md # Full framework documentation (update paths for Stage)
```

## Setup

```bash
cd c:\Users\Thiranr\Desktop\StageHealth
npm install
npm run install:browsers
```

Copy `.env.example` to `.env` if needed and set credentials.

## Run

```bash
npm run test:all    # Full scan: Operations → Inventory → Data Quality → FRM
npm run test:ops
npm run test:inv
npm run test:dq
npm run test:frm
```

MFA: browser pauses at login — enter code manually, click **Resume** in Playwright Inspector.

## Prod vs Stage

| | **ProdHealth** | **StageHealth** |
|---|----------------|-----------------|
| Path | `Desktop\ProdHealth\` | `Desktop\StageHealth\` |
| URL | `https://www.scraii.com` | `https://stage.scraii.com` |
| Report files | `SCRAII_Health_*.xlsx` | `SCRAII_Stage_Health_*.xlsx` |
| Client | Glaukos | Glaukos |

## Modules (Glaukos)

- **Operations** `[id="100101"]`
- **Inventory** `[id="100107"]`
- **Data Quality** `[id="100108"]` — DQM-New skipped
- **FRM** `[id="100110"]` — 5 dashboards (PAT, Patient List, SOC List, Prescriber List, SOC Patient List)

See `docs/FRAMEWORK_GUIDE.md` for full dashboard flows and Glaukos-specific behavior.
