// Standalone validation for the DASE settings webview (media/Settings.*). Loads the real
// Settings.js + Settings.css in headless Chrome, plays the host side (ready -> init with a
// catalog built from this extension's package.json, like OpenSettingsCommand.ts does), then
// asserts the DOM rendered, every section is reachable, writing a field posts a `set`, and
// the console stayed clean. Reuses the Cockpit CDP client (no dep added to DASE).
//
// Run (PowerShell, from DASE/): node scripts/verify-settings.mjs
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const CDP = "D:/Tootega/Source/Cockpit/Cockpit/scripts/screenshots/cdp.mjs";
const { launch, sleep } = await import(pathToFileURL(CDP).href);

const root = process.cwd();
const mediaDir = join(root, "media");
const css = readFileSync(join(mediaDir, "Settings.css"), "utf8");
const js = readFileSync(join(mediaDir, "Settings.js"), "utf8");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

// --- Replicate OpenSettingsCommand.Catalog() just enough to feed `init`. ---
const cfg = pkg.contributes.configuration;
const props = Array.isArray(cfg) ? Object.assign({}, ...cfg.map((c) => c.properties || {})) : cfg.properties;
const SECTIONS = [
  ["agentBridge", "bridge", "Agent bridge", ["agentBridge.enabled", "agentBridge.port"]],
  ["editor", "editor", "Editor", ["protectGeneratedFiles"]],
  ["advanced", "gear", "Advanced", []],
];
const fields = [];
const values = {};
const sections = [];
const seen = new Set();
const fieldFor = (full) => {
  const d = props[full];
  if (!d) return null;
  const short = full.replace(/^dase\./, "");
  const type = d.enum ? "enum" : d.type === "boolean" ? "boolean" : d.type === "number" ? "number" : "string";
  const f = {
    key: full, short, type,
    label: short.split(".").map((x) => x.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/^./, (c) => c.toUpperCase())).join(": "),
    description: d.markdownDescription ?? d.description ?? "",
    default: d.default, enum: d.enum,
    enumLabels: Array.isArray(d.enumDescriptions) ? d.enumDescriptions : undefined,
    min: d.minimum, max: d.maximum,
  };
  values[full] = d.default;
  return f;
};
for (const [id, icon, title, keys] of SECTIONS) {
  const list = [];
  for (const k of keys) { const f = fieldFor("dase." + k); if (f) { fields.push(f); list.push(f.key); seen.add(f.key); } }
  sections.push({ id, icon, title, subtitle: title + " section", keys: list });
}
for (const full of Object.keys(props)) if (!seen.has(full)) { const f = fieldFor(full); if (f) { fields.push(f); const a = sections.find((s) => s.id === "advanced"); if (a) a.keys.push(f.key); } }
// Drop empty sections (mirrors the host), so the nav never shows an empty Advanced.
for (let i = sections.length - 1; i >= 0; i--) if (sections[i].keys.length === 0) sections.splice(i, 1);

const initMsg = { type: "init", sections, fields, values };

let theme = "";
try { theme = readFileSync("D:/Tootega/Source/Cockpit/Cockpit/scripts/screenshots/theme.css", "utf8"); } catch {}

const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${theme}</style><style>${css}</style></head>
<body style="margin:0;padding:0"><div id="app"></div>
<script>
  const POSTED = []; window.__posted = POSTED;
  window.acquireVsCodeApi = () => ({ postMessage: (m) => { POSTED.push(m); if (m.type === 'ready') setTimeout(() => window.dispatchEvent(new MessageEvent('message', { data: ${JSON.stringify(initMsg)} })), 0); } });
<\/script>
<script>${js}<\/script></body></html>`;
const dataUrl = "data:text/html;base64," + Buffer.from(html, "utf8").toString("base64");

const page = await launch({ profile: join(process.env.TEMP || "/tmp", "dase-verify-settings"), port: 9351, width: 1000, height: 760 });
let failed = false;
const check = (name, ok, detail) => { console.log((ok ? "PASS " : "FAIL ") + name + (detail ? " — " + detail : "")); if (!ok) failed = true; };
try {
  await page.go(dataUrl, 700);

  const navCount = await page.ev(`document.querySelectorAll('.nav button').length`);
  check("nav renders all sections", navCount === sections.length, `${navCount}/${sections.length}`);

  const h1 = await page.ev(`document.querySelector('.top h1')?.textContent || ''`);
  check("header rendered", /DASE/.test(h1), JSON.stringify(h1));

  let totalShown = 0;
  for (let i = 0; i < sections.length; i++) {
    await page.ev(`document.querySelectorAll('.nav button')[${i}].click()`);
    await sleep(60);
    const n = await page.ev(`document.querySelectorAll('.pane-scroll .field').length`);
    totalShown += n;
    check(`section "${sections[i].id}" renders its ${sections[i].keys.length} field(s)`, n === sections[i].keys.length, `got ${n}`);
  }
  check("every manifest setting is shown once", totalShown === fields.length, `${totalShown} shown vs ${fields.length} fields`);

  // Toggle a checkbox → posts a set.
  await page.ev(`document.querySelectorAll('.nav button')[0].click()`);
  await sleep(60);
  await page.ev(`(() => { const cb = document.querySelector('.field.check input[type=checkbox]'); cb.checked = !cb.checked; cb.dispatchEvent(new Event('change')); })()`);
  const lastSet = await page.ev(`JSON.stringify(window.__posted.filter(m => m.type === 'set').slice(-1)[0] || null)`);
  check("toggling a checkbox posts a set", lastSet && lastSet.includes('"type":"set"'), lastSet);

  // The markdownDescription `#dase.agentBridge.enabled#` reference must resolve to a <code> label, not leak raw #.
  const hintHtml = await page.ev(`(document.querySelector('.field .hint')?.innerHTML || '')`);
  check("markdown hint rendered (no raw # refs)", !/#dase\./.test(hintHtml), hintHtml.slice(0, 80));

  check("no console errors / exceptions", page.logs.length === 0, page.logs.join(" | "));

  if (process.argv[2]) { await page.ev(`document.querySelectorAll('.nav button')[0].click()`); await sleep(80); await page.shot(process.argv[2]); console.log("shot: " + process.argv[2]); }
} catch (e) {
  check("script ran without throwing", false, e.message);
} finally {
  page.close();
}
console.log(failed ? "\nRESULT: FAIL" : "\nRESULT: PASS");
process.exit(failed ? 1 : 0);
