# AGENTS.md

## Cursor Cloud specific instructions

### What this repo is
`StageHealth` is a Playwright + TypeScript API health scanner (not a locally hosted app). It drives a real browser against the **remote** product `https://stage.scraii.com` (Glaukos client), intercepts backend API calls, classifies them PASSED/FAILED/NO_DATA, and writes an Excel report to `reports/SCRAII_Stage_Health_*.xlsx`. There is no local server, database, or Docker stack. See `README.md` and `docs/FRAMEWORK_GUIDE.md`.

### Standard commands
Run/lint/test commands live in `package.json` `scripts` (`test:all`, `test:ops`, `test:inv`, `test:dq`, `test:frm`, `test:ci`, `report`, `dashboard`). Use those rather than duplicating here. There is no dedicated lint script; `npx playwright test --list` (compiles/discovers all specs) is the fastest correctness check, and `npx tsc --noEmit` runs a strict typecheck.

### Non-obvious caveats
- **Credentials + MFA are required for any real scan.** The specs call `loginWithMFA` (`framework/auth.ts`), which needs `SC_RAII_USER` and `SC_RAII_PASS` (put them in `.env`, copied from `.env.example`) and then `page.pause()`es for a human to type the MFA code in the browser. Without these secrets and manual MFA, only the pre-login step (loading `stage.scraii.com/login`) and the report/interceptor plumbing can be exercised — the module deep-scan cannot run end to end.
- **Headed vs headless.** Package scripts use `--headed`; on this headless VM use `npm run test:ci` (or add `--headless`) for shell runs. Manual MFA obviously needs a visible browser (Desktop pane / headed).
- **`npx tsc --noEmit` reports one pre-existing error** in `framework/navigators/frmSalesNavigator.ts` (DOM `NodeListOf` iteration under ES2020). Playwright transpiles per-file and runs fine, so this does not block tests; do not "fix" it as part of unrelated work.
- **Auto-open dashboard.** `generateExcel` tries to launch Chrome to open `scraii_dashboard.html` at the end of a run. Set `OPEN_DASHBOARD=false` in headless/CI runs to skip it.
- **Optional Ollama AI** (`http://localhost:11434`, model `llama3`) is used for scenario suggestions and fails silently when absent — not needed for scans.
- Network egress to `stage.scraii.com` is available from the VM.
