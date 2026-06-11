// ============================================================
// aiEngine.ts — Optional local AI via Ollama
// Falls back gracefully if Ollama is not running
// ============================================================

const OLLAMA_URL = "http://localhost:11434/api/generate";
const MODEL = "llama3";
const OLLAMA_TIMEOUT_MS = 10_000;

async function askAI(prompt: string): Promise<string> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), OLLAMA_TIMEOUT_MS);

    const res = await fetch(OLLAMA_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: MODEL, prompt, stream: false }),
      signal: controller.signal,
    });

    clearTimeout(timer);

    if (!res.ok) return "";
    const json: any = await res.json();
    return json.response || "";

  } catch {
    // Ollama not running — silently skip AI features
    return "";
  }
}

/**
 * Uses AI to suggest a logical tab visit order.
 * Falls back to original order if AI is unavailable.
 */
export async function aiOrderTabs(tabNames: string[]): Promise<string[]> {
  if (tabNames.length <= 1) return tabNames;

  const prompt = `
You are a QA automation planner.
Given these dashboard tab names:
${tabNames.join("\n")}

Return a JSON array of the same names in the best order to test them.
Return ONLY the JSON array, no other text.
`;

  try {
    const txt = await askAI(prompt);
    const parsed = JSON.parse(txt);
    if (Array.isArray(parsed) && parsed.length === tabNames.length) {
      return parsed;
    }
  } catch {}

  return tabNames; // fallback
}

/**
 * Generates high-level test scenarios from a list of dashboard names.
 * Returns empty array if AI is unavailable.
 */
export async function generateDashboardScenarios(
  dashboardNames: string[]
): Promise<string[]> {
  if (dashboardNames.length === 0) return [];

  const prompt = `
You are a senior QA engineer.
Given these dashboard names from a pharma analytics platform:
${dashboardNames.join("\n")}

Generate concise edge-case test scenarios for each.
Focus on: filters, empty states, drilldowns, tabs, data counts, API errors.
Return a bullet list.
`;

  try {
    const txt = await askAI(prompt);
    return txt
      .split("\n")
      .map((l: string) => l.trim())
      .filter((l: string) => l.startsWith("-") || l.startsWith("•") || l.startsWith("*"));
  } catch {}

  return [];
}