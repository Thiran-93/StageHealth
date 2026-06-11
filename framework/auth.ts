import { Page } from "@playwright/test";
import "dotenv/config";

const BASE_URL = process.env.BASE_URL ?? "https://stage.scraii.com";
const CLIENT   = process.env.SC_RAII_CLIENT ?? "Glaukos";

export async function loginWithMFA(page: Page) {
  const USER = process.env.SC_RAII_USER;
  const PASS = process.env.SC_RAII_PASS;

  if (!USER || !PASS) {
    throw new Error(
      "❌ Missing environment variables. Set SC_RAII_USER and SC_RAII_PASS"
    );
  }

  page.on("dialog", async d => await d.accept());

  await page.context().grantPermissions(["geolocation"], {
    origin: BASE_URL,
  });

  await page.goto(`${BASE_URL}/login`, {
    waitUntil: "domcontentloaded",
  });

  await page.fill('input[placeholder="Enter your email address"]', USER);
  await page.fill('input[placeholder="Enter password"]', PASS);
  await page.click('button[type="submit"]');

  const mfaInput = page.locator('input[name="verificationCode"]');
  await mfaInput.waitFor({ timeout: 90000 });

  console.log("🔐 Enter MFA in browser, then click ▶ Resume");
  await page.pause();

  await mfaInput.focus();
  await page.keyboard.press("End");

  const verifyBtn = page.locator(
    'button[type="submit"]:not([disabled])'
  );
  await verifyBtn.waitFor({ timeout: 30000 });
  await verifyBtn.click({ force: true });

  const clientDropdown = page.locator("mat-select");
  await clientDropdown.waitFor({ timeout: 120000 });

  console.log("✅ MFA verified, client popup visible");

  await clientDropdown.click({ force: true });

  const clientOption = page.locator(".mat-option-text", { hasText: CLIENT });
  await clientOption.waitFor();
  await clientOption.click();
  console.log(`✅ Selected: ${CLIENT}`);

  const confirmBtn = page.locator('.confirmBtnHomePopups, button:has-text("Confirm")').first();
  await confirmBtn.waitFor();
  await confirmBtn.click();

  // Optional second popup: Select Config (S3 / DB) — present on some environments
  try {
    const configDropdown = page.locator("mat-select").first();
    await configDropdown.waitFor({ timeout: 8_000 });
    const configLabel = await page.locator("h5, .offcanvas-title, mat-dialog-title")
      .filter({ hasText: /select config/i })
      .count();
    if (configLabel > 0 || await configDropdown.isVisible()) {
      await configDropdown.click({ force: true });
      const s3 = page.locator(".mat-option-text", { hasText: "S3" });
      if (await s3.isVisible({ timeout: 5_000 }).catch(() => false)) {
        await s3.click();
        const confirmConfig = page.locator('button:has-text("Confirm")').first();
        await confirmConfig.click({ force: true });
        console.log("✅ Config confirmed: S3");
      }
    }
  } catch {
    console.log("ℹ No config popup — continuing");
  }

  try {
    await page.waitForSelector(
      '.mat-card, span.nameOfThePage, span.nameOfThePageIN, .du-header-font-size, mat-card',
      { timeout: 30_000 }
    );
  } catch {
    await page.waitForTimeout(5_000);
  }
  console.log(`🏢 ${CLIENT} selected, dashboard loaded`);

  // Refresh once so the app shell is fully settled before module navigation
  await page.reload({ waitUntil: "domcontentloaded" });
  try {
    await page.waitForSelector(
      '.mat-card, div.sidebar [id="100101"], div.sidebar .sideNavClassHover, span.nameOfThePageIN',
      { timeout: 30_000 }
    );
  } catch {
    await page.waitForTimeout(5_000);
  }
  await page.waitForTimeout(4_000);
  console.log("🔄 Page refreshed after login");
}
