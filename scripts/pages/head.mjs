import { BRAND } from "../../src/brand.js";

export const CARD_ALT =
  "ForgeKit: supervised runs for coding agents with project evidence, tool permissions and verification.";

export function escapeHtml(value) {
  return String(value ?? "").replace(
    /[&<>"]/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c],
  );
}

export function pageHead({ path, title, description, article = false, site = BRAND.site.url }) {
  const base = escapeHtml(site.replace(/\/+$/, ""));
  const canonical = `${base}/${escapeHtml(path.replace(/^\/+/, ""))}`;
  return `<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<meta name="description" content="${escapeHtml(description)}">
<meta name="theme-color" content="${BRAND.colors.dark.bg}">
<link rel="canonical" href="${canonical}">
<link rel="icon" type="image/svg+xml" href="${base}/favicon.svg">
<link rel="apple-touch-icon" href="${base}/apple-touch-icon.png">
<link rel="sitemap" type="application/xml" href="${base}/sitemap.xml">
<meta property="og:type" content="${article ? "article" : "website"}">
<meta property="og:site_name" content="ForgeKit">
<meta property="og:title" content="${escapeHtml(title)}">
<meta property="og:description" content="${escapeHtml(description)}">
<meta property="og:url" content="${canonical}">
<meta property="og:image" content="${base}/og.jpg">
<meta property="og:image:type" content="image/jpeg">
<meta property="og:image:width" content="2400">
<meta property="og:image:height" content="1260">
<meta property="og:image:alt" content="${CARD_ALT}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${escapeHtml(title)}">
<meta name="twitter:description" content="${escapeHtml(description)}">
<meta name="twitter:image" content="${base}/og.jpg">
<meta name="twitter:image:alt" content="${CARD_ALT}">`;
}
