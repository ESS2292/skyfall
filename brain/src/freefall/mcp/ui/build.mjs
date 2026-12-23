import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build, transform } from "esbuild";

const root = dirname(fileURLToPath(import.meta.url));
const entryJs = resolve(root, "src", "app.js");
const cssPath = resolve(root, "src", "styles.css");
const templatePath = resolve(root, "src", "template.html");
const outPath = resolve(root, "dist", "panel.html");

const result = await build({
  entryPoints: [entryJs],
  bundle: true,
  minify: true,
  format: "iife",
  platform: "browser",
  target: ["es2022"],
  write: false,
  alias: {
    "@modelcontextprotocol/ext-apps": "@modelcontextprotocol/ext-apps/app-with-deps",
  },
});

const bundledJs = result.outputFiles[0].text.replace(/<\/script/gi, "<\\/script");
const rawCss = readFileSync(cssPath, "utf8");
const minCss = (await transform(rawCss, { loader: "css", minify: true })).code.trim();
const template = readFileSync(templatePath, "utf8");

const html = template
  .replace("/*__INLINE_CSS__*/", () => minCss)
  .replace("/*__INLINE_JS__*/", () => bundledJs)
  .replace(/\r\n/g, "\n");

// Sanity checks for default MCP App CSP compliance
if (/<script[^>]+src=/i.test(html) || /<link[^>]+href=["']https?:/i.test(html)) {
  throw new Error("Bundled MCP App HTML must not contain external script or stylesheet links!");
}
if (!html.includes("ui/initialize") || !html.includes("ui/notifications/initialized")) {
  throw new Error("Bundled MCP App HTML is missing @modelcontextprotocol/ext-apps handshake methods!");
}
const byteSize = Buffer.byteLength(html, "utf8");
if (byteSize > 500 * 1024) {
  throw new Error(`Bundled panel.html exceeded 500 KB budget: ${byteSize} bytes`);
}

mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, html, "utf8");
console.log(`Built ${outPath} (${(byteSize / 1024).toFixed(1)} KB)`);
