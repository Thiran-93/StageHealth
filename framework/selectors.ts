// ============================================================
// selectors.ts — All CSS / text selectors in one place
// ============================================================

export const SEL = {
  // ── Login ──────────────────────────────────────────────────
  email:        'input[placeholder="Enter your email address"]',
  password:     'input[placeholder="Enter password"]',
  submitBtn:    'button[type="submit"]',
  mfaInput:     'input[name="verificationCode"]',

  // ── Client selection popup ─────────────────────────────────
  clientSelect:  "mat-select",
  clientOption:  ".mat-option-text",
  confirmBtn:    ".confirmBtnHomePopups",

  // ── Sidebar ────────────────────────────────────────────────
  sidebarIcon:   ".sidebar-icon, .mat-icon, [class*='sidebar']",

  // ── Dashboard list page ────────────────────────────────────
  dashboardCard: ".mat-card",
  // Buttons that open a dashboard — extend this list if your app has others
  openDashboardBtn: [
    'button:has-text("Live")',
    'button:has-text("History")',
    'button:has-text("View")',
    'button:has-text("Open")',
    'a:has-text("View")',
  ].join(", "),

  // ── Inside a dashboard ─────────────────────────────────────
  tabLabel:      "mat-tab-group .mat-tab-label",

  // ── Brand filter ──────────────────────────────────────────
  brandTrigger:  "span.cdk-menu-trigger",
  brandSearch:   "input[placeholder='Search...']",
  brandCheckbox: "div.cdk-menu-item input[type='checkbox']",
};