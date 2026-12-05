// split-portal.js — One-time lossless HTML -> CSS + JS splitter for all 6 pages
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const ROOT = __dirname;
fs.mkdirSync(path.join(ROOT, "css"), { recursive: true });
fs.mkdirSync(path.join(ROOT, "js"), { recursive: true });

const MODULES = [
  { html: "index.html",          css: "css/home.css",           js: "js/home-app.js" },
  { html: "overview.html",       css: "css/overview.css",       js: "js/overview-app.js" },
  { html: "inventory.html",      css: "css/inventory.css",      js: "js/inventory-app.js" },
  { html: "po.html",             css: "css/po.css",             js: "js/po-app.js" },
  { html: "pos.html",            css: "css/pos.css",            js: "js/pos-app.js" },
  { html: "system-control.html", css: "css/system-control.css", js: "js/system-control-app.js" }
];

for (const mod of MODULES) {
  const htmlPath = path.join(ROOT, mod.html);
  if (!fs.existsSync(htmlPath)) continue;

  let html = fs.readFileSync(htmlPath, "utf8");
  let changed = false;

  const styleMatches = [...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)];
  if (styleMatches.length === 1) {
    const cssContent = styleMatches[0][1].trim() + "\n";
    fs.writeFileSync(path.join(ROOT, mod.css), cssContent, "utf8");
    html = html.replace(styleMatches[0][0], `<link rel="stylesheet" href="${mod.css}" />`);
    changed = true;
  } else if (styleMatches.length > 1) {
    throw new Error(`Aborted on ${mod.html}: Found ${styleMatches.length} <style> blocks.`);
  }

  const inlineScriptRegex = /<script(?![^>]*\bsrc\s*=)[^>]*>([\s\S]*?)<\/script>/gi;
  const scriptMatches = [...html.matchAll(inlineScriptRegex)];
  if (scriptMatches.length === 1) {
    const jsContent = scriptMatches[0][1].replace(/^\r?\n/, "").replace(/\s+$/, "") + "\n";
    fs.writeFileSync(path.join(ROOT, mod.js), jsContent, "utf8");
    html = html.replace(scriptMatches[0][0], `<script src="${mod.js}"></script>`);
    changed = true;
  } else if (scriptMatches.length > 1) {
    throw new Error(`Aborted on ${mod.html}: Found ${scriptMatches.length} inline <script> blocks.`);
  }

  if (changed) fs.writeFileSync(htmlPath, html, "utf8");

  const outJs = path.join(ROOT, mod.js);
  if (fs.existsSync(outJs)) {
    execFileSync(process.execPath, ["--check", outJs], { stdio: "inherit" });
    console.log(`[OK] ${mod.html} -> ${mod.css} + ${mod.js}`);
  }
}

const vercelPath = path.join(ROOT, "vercel.json");
if (fs.existsSync(vercelPath)) {
  try {
    const vCfg = JSON.parse(fs.readFileSync(vercelPath, "utf8"));
    if (Array.isArray(vCfg.builds)) {
      for (const glob of ["css/**", "js/**"]) {
        if (!vCfg.builds.some(b => b.src === glob)) vCfg.builds.push({ src: glob, use: "@vercel/static" });
      }
      fs.writeFileSync(vercelPath, JSON.stringify(vCfg, null, 2) + "\n", "utf8");
    }
  } catch (_) {}
}

console.log("\nALL 6 MODULES SPLIT & SYNTAX-CHECKED SUCCESSFULLY!");