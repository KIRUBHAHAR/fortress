/**
 * Zero-dependency bundler for Fortress v13.0
 * Bundles src/core/*.js + src/ui/*.js + src/ui/styles.css + src/ui/template.html
 * into a single self-contained root index.html for instant GitHub Pages deployment.
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');

const ORDER = [
  'src/core/config.js',
  'src/core/calendar.js',
  'src/core/charges.js',
  'src/core/indicators.js',
  'src/core/angelOne.js',
  'src/core/scanner.js',
  'src/core/agent.js',
  'src/core/demoData.js',
  'src/ui/charts.js',
  'src/ui/app.js'
];

function stripModuleSyntax(code, file) {
  let out = code
    // Strip import statements (single or multi-line)
    .replace(/^\s*import\s+[\s\S]*?from\s+['"][^'"]+['"];\s*$/gm, '')
    // Convert `export function|class|const|let|var` to plain declarations
    .replace(/^\s*export\s+(?=(?:async\s+)?(?:function|class|const|let|var)\b)/gm, '')
    // Strip trailing export { ... };
    .replace(/^\s*export\s*\{[^}]*\};?\s*$/gm, '');
  return `/* === ${file} === */\n${out.trim()}\n`;
}

const css = fs.readFileSync(path.join(ROOT, 'src/ui/styles.css'), 'utf8');
const html = fs.readFileSync(path.join(ROOT, 'src/ui/template.html'), 'utf8');

const bundleJs = [
  "'use strict';",
  ...ORDER.map(rel => stripModuleSyntax(fs.readFileSync(path.join(ROOT, rel), 'utf8'), rel))
].join('\n\n');

const output = html
  .replace('<!-- INLINE_CSS -->', `<style>\n${css}\n</style>`)
  .replace('<!-- INLINE_JS -->', `<script>\n${bundleJs}\n</script>`);

fs.writeFileSync(path.join(ROOT, 'index.html'), output, 'utf8');
console.log(`Built index.html (${(Buffer.byteLength(output, 'utf8') / 1024).toFixed(1)} KB) from ${ORDER.length} modules.`);
