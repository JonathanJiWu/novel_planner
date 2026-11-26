// Generate the Android launcher icons and splash images from the brand mark
// in web/favicon.svg (sage tile with a white "N"), rendered by Chromium.
// Run after changing the mark:  node scripts/android-assets.mjs
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const RES = join(dirname(fileURLToPath(import.meta.url)), "..", "android", "app", "src", "main", "res");
const SAGE = "#809580";
const NIGHT = "#080909";
// The "N" of web/favicon.svg, drawn in a 32-unit square.
const GLYPH = "M10 23V9h2.2l7.6 10.2V9H22v14h-2.2l-7.6-10.2V23z";
const TILE = "M9 1h14a8 8 0 0 1 8 8v14a8 8 0 0 1-8 8H4a3 3 0 0 1-3-3V9a8 8 0 0 1 8-8z";
const DENSITIES = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 };

// Adaptive icon foreground and monochrome layer: 108dp, the glyph inside the 66dp safe circle.
const foreground = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 108 108">
  <g transform="translate(54 54) scale(2.55) translate(-16 -16)"><path d="${GLYPH}" fill="#fff"/></g></svg>`;
// Launchers before Android 8 show the full mark; round launchers show it in a circle.
const legacy = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-1 -1 34 34">
  <path d="${TILE}" fill="${SAGE}"/><path d="${GLYPH}" fill="#fff"/></svg>`;
const round = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">
  <circle cx="16" cy="16" r="15.5" fill="${SAGE}"/><g transform="translate(16 16) scale(.92) translate(-16 -16)"><path d="${GLYPH}" fill="#fff"/></g></svg>`;
const splash = (width, height) => {
  const mark = Math.round(Math.min(width, height) * 0.26);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <rect width="100%" height="100%" fill="${NIGHT}"/>
  <svg x="${(width - mark) / 2}" y="${(height - mark) / 2}" width="${mark}" height="${mark}" viewBox="0 0 32 32">
    <path d="${TILE}" fill="${SAGE}"/><path d="${GLYPH}" fill="#fff"/></svg></svg>`;
};

const browser = await chromium.launch();
const page = await browser.newPage();
async function render(svg, width, height, file) {
  const path = join(RES, file);
  mkdirSync(dirname(path), { recursive: true });
  await page.setViewportSize({ width, height });
  await page.setContent(`<!doctype html><style>html,body{margin:0;background:transparent}svg{display:block;width:${width}px;height:${height}px}</style>${svg}`);
  await page.locator("svg").first().screenshot({ path, omitBackground: true });
}

for (const [density, scale] of Object.entries(DENSITIES)) {
  await render(foreground, 108 * scale, 108 * scale, `mipmap-${density}/ic_launcher_foreground.png`);
  await render(legacy, 48 * scale, 48 * scale, `mipmap-${density}/ic_launcher.png`);
  await render(round, 48 * scale, 48 * scale, `mipmap-${density}/ic_launcher_round.png`);
}
const SPLASH = { mdpi: [320, 480], hdpi: [480, 800], xhdpi: [720, 1280], xxhdpi: [960, 1600], xxxhdpi: [1280, 1920] };
for (const [density, [width, height]] of Object.entries(SPLASH)) {
  await render(splash(width, height), width, height, `drawable-port-${density}/splash.png`);
  await render(splash(height, width), height, width, `drawable-land-${density}/splash.png`);
}
await render(splash(480, 320), 480, 320, "drawable/splash.png");
await browser.close();
console.log(`Android icons and splash images written to ${RES}`);
