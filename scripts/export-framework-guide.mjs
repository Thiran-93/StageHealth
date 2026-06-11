/**
 * Export FRAMEWORK_GUIDE.md → HTML + PDF (downloadable formats)
 * Usage: node scripts/export-framework-guide.mjs
 */

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { chromium } from "playwright";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const DOCS = path.join(ROOT, "docs");
const MD_PATH = path.join(DOCS, "FRAMEWORK_GUIDE.md");
const HTML_PATH = path.join(DOCS, "FRAMEWORK_GUIDE.html");
const PDF_PATH = path.join(DOCS, "FRAMEWORK_GUIDE.pdf");

function escapeHtml(s) {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function mdToHtml(md) {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const out = [];
  let inCode = false;
  let codeLang = "";
  let inTable = false;
  let tableRows = [];

  const flushTable = () => {
    if (!tableRows.length) return;
    out.push("<table>");
    tableRows.forEach((row, i) => {
      const tag = i === 0 ? "th" : "td";
      const cells = row.split("|").slice(1, -1).map(c => c.trim());
      if (cells.every(c => /^[-:]+$/.test(c))) return;
      out.push("<tr>" + cells.map(c => `<${tag}>${inline(c)}</${tag}>`).join("") + "</tr>");
    });
    out.push("</table>");
    tableRows = [];
    inTable = false;
  };

  const inline = (text) => {
    let s = escapeHtml(text);
    s = s.replace(/`([^`]+)`/g, "<code>$1</code>");
    s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    s = s.replace(/\*([^*]+)\*/g, "<em>$1</em>");
    return s;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    if (line.startsWith("```")) {
      if (!inCode) {
        flushTable();
        inCode = true;
        codeLang = line.slice(3).trim();
        out.push(`<pre><code class="lang-${codeLang || "text"}">`);
      } else {
        out.push("</code></pre>");
        inCode = false;
      }
      continue;
    }

    if (inCode) {
      out.push(escapeHtml(line));
      continue;
    }

    if (line.trim().startsWith("|")) {
      inTable = true;
      tableRows.push(line);
      continue;
    } else if (inTable) {
      flushTable();
    }

    if (line === "---") {
      out.push("<hr>");
      continue;
    }

    const h = line.match(/^(#{1,6})\s+(.+)$/);
    if (h) {
      const level = h[1].length;
      out.push(`<h${level}>${inline(h[2])}</h${level}>`);
      continue;
    }

    if (line.startsWith("> ")) {
      out.push(`<blockquote><p>${inline(line.slice(2))}</p></blockquote>`);
      continue;
    }

    if (/^\d+\.\s/.test(line)) {
      out.push(`<li>${inline(line.replace(/^\d+\.\s+/, ""))}</li>`);
      continue;
    }

    if (line.startsWith("- ")) {
      out.push(`<li>${inline(line.slice(2))}</li>`);
      continue;
    }

    if (line.trim() === "") {
      out.push("");
      continue;
    }

    out.push(`<p>${inline(line)}</p>`);
  }

  flushTable();
  if (inCode) out.push("</code></pre>");

  let html = out.join("\n");
  html = html.replace(/(<li>[\s\S]*?<\/li>\n?)+/g, m => `<ul>${m}</ul>`);
  return html;
}

function wrapHtml(body) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Glaukos SCRAII API Health Framework — Guide</title>
  <style>
    :root { --text: #1a1a2e; --muted: #555; --border: #dde3ee; --code-bg: #f4f6fa; --accent: #2563eb; }
    * { box-sizing: border-box; }
    body {
      font-family: "Segoe UI", system-ui, -apple-system, sans-serif;
      line-height: 1.6;
      color: var(--text);
      max-width: 900px;
      margin: 0 auto;
      padding: 2rem 2.5rem 4rem;
      background: #fff;
    }
    h1 { font-size: 1.85rem; border-bottom: 3px solid var(--accent); padding-bottom: 0.5rem; margin-top: 0; }
    h2 { font-size: 1.35rem; margin-top: 2.2rem; color: #0f172a; border-bottom: 1px solid var(--border); padding-bottom: 0.35rem; }
    h3 { font-size: 1.1rem; margin-top: 1.5rem; color: #334155; }
    h4 { font-size: 1rem; margin-top: 1.2rem; }
    p { margin: 0.65rem 0; }
    blockquote {
      margin: 1rem 0;
      padding: 0.75rem 1rem;
      border-left: 4px solid var(--accent);
      background: #f0f7ff;
      color: #1e3a5f;
    }
    code {
      font-family: Consolas, "Courier New", monospace;
      font-size: 0.88em;
      background: var(--code-bg);
      padding: 0.15em 0.4em;
      border-radius: 4px;
    }
    pre {
      background: #1e293b;
      color: #e2e8f0;
      padding: 1rem 1.2rem;
      border-radius: 8px;
      overflow-x: auto;
      font-size: 0.82rem;
      line-height: 1.5;
      margin: 1rem 0;
    }
    pre code { background: none; padding: 0; color: inherit; }
    table {
      width: 100%;
      border-collapse: collapse;
      margin: 1rem 0;
      font-size: 0.92rem;
    }
    th, td {
      border: 1px solid var(--border);
      padding: 0.55rem 0.75rem;
      text-align: left;
      vertical-align: top;
    }
    th { background: #f1f5f9; font-weight: 600; }
    tr:nth-child(even) td { background: #fafbfc; }
    ul { margin: 0.5rem 0 0.75rem 1.25rem; padding: 0; }
    li { margin: 0.25rem 0; }
    hr { border: none; border-top: 1px solid var(--border); margin: 2rem 0; }
    .footer { margin-top: 3rem; font-size: 0.85rem; color: var(--muted); font-style: italic; }
    @media print {
      body { padding: 1rem; max-width: 100%; }
      pre { white-space: pre-wrap; word-break: break-word; }
      h2 { page-break-after: avoid; }
      table, pre { page-break-inside: avoid; }
    }
  </style>
</head>
<body>
${body}
<p class="footer">Generated from FRAMEWORK_GUIDE.md — Glaukos SCRAII API Health Framework</p>
</body>
</html>`;
}

async function main() {
  if (!fs.existsSync(MD_PATH)) {
    console.error("Missing:", MD_PATH);
    process.exit(1);
  }

  const md = fs.readFileSync(MD_PATH, "utf8");
  const body = mdToHtml(md);
  const html = wrapHtml(body);
  fs.writeFileSync(HTML_PATH, html, "utf8");
  console.log("✅ HTML:", HTML_PATH);

  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  await page.goto(`file:///${HTML_PATH.replace(/\\/g, "/")}`, { waitUntil: "networkidle" });
  await page.pdf({
    path: PDF_PATH,
    format: "A4",
    margin: { top: "18mm", bottom: "18mm", left: "16mm", right: "16mm" },
    printBackground: true,
  });
  await browser.close();
  console.log("✅ PDF:", PDF_PATH);
}

main().catch(err => {
  console.error("Export failed:", err);
  process.exit(1);
});
