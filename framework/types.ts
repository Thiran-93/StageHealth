export interface ModuleConfig {
  name:         string;
  menuSelector: string;
}

export interface ApiResult {
  module:    string;
  dashboard: string;
  tab:       string;
  endpoint:  string;
  method:    string;
  status:    number;
  apiKey?:       string;
  /** Primary numeric count from response body (first extracted value) */
  count?:        number;
  /**
   * Human-readable label(s) for what was captured.
   * Single value  → "patientCount"
   * Multiple flat → "sent=61, expected=74, interim=0"
   */
  capturedKeys?: string;
  category:  "PASSED" | "FAILED" | "NO_DATA";
  preview:   string;
  /** Plain-language explanation of why the API was marked FAILED */
  failureReason?: string;
  /** Technical error excerpt from the response body (ORA code, exception snippet, etc.) */
  errorMessage?: string;
  /** Breadcrumb: Module → Dashboard → Tab */
  navigationPath?: string;
  /** Numbered steps to manually reproduce the failure */
  reproSteps?: string;
  /** Absolute path to JPEG screenshot captured at failure time */
  screenshotPath?: string;
  /** Basename key for lookup in scraii_screenshots.js */
  screenshotId?: string;
  /** REAL_FAILURE | AUTOMATION_GLITCH */
  failureType?: string;
  /** Truncated request POST body sent with the API call */
  requestBody?: string;
}