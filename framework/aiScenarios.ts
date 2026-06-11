import { Page } from "@playwright/test";

/**
 * Generate AI test scenarios from dashboard DOM
 * Uses Ollama via aiEngine internal model
 */
export async function generateAIScenarios(page: Page): Promise<string[]> {
  try {
    const html = await page.content();

    const prompt = `
You are a senior QA automation engineer.

From this dashboard HTML, generate concise edge test scenarios.
Focus on:
- filters
- pagination
- empty states
- drilldowns
- tabs
- charts
- data tables

Return bullet list.

HTML:
${html.substring(0, 12000)}
`;

    // We reuse browser-side LLM call via navigator AI engine
    const res = await page.evaluate(async (p) => {
      try {
        const r = await fetch("http://localhost:11434/api/generate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            model: "llama3",
            prompt: p,
            stream: false
          })
        });
        const j = await r.json();
        return j.response || "";
      } catch {
        return "";
      }
    }, prompt);

    return res
      .split("\n")
      .map((l: string) => l.trim())
      .filter((l: string) => l.length > 0);
  } catch {
    return [];
  }
}