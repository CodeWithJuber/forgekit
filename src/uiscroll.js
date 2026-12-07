// uicheck scroll — visual checkpoints for scroll-driven pages. It loads the page in a
// real browser (the optional Playwright tier of uicheck visual), scrolls to each checkpoint at
// desktop and phone widths, takes a screenshot, and records the computed transform, opacity and
// stroke state of every animated element. Then it reports what scroll-driven sites most often
// get wrong: an animation that never moves at any checkpoint, sideways overflow on a phone, and
// motion that still plays when the visitor asked for reduced motion.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { BRAND } from "./brand.js";
import { launchChromium, resolvePlaywright, resolveTarget } from "./uivisual.js";

export const DEFAULT_AT = [0, 25, 50, 75, 100];
export const DEFAULT_WIDTHS = [1280, 390];

/** "0,25,50" → [0, 25, 50]; each a percentage of the page's scroll range. */
export function parseList(s, { min, max, name }) {
  const out = String(s)
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean)
    .map(Number);
  if (!out.length || out.some((n) => !Number.isInteger(n) || n < min || n > max))
    throw new Error(`${name} is a comma list of whole numbers from ${min} to ${max}`);
  return [...new Set(out)].sort((a, b) => a - b);
}

// Runs in the page: every element with a CSS animation (or a data-scroll marker), keyed by its
// position in the document so the same element can be compared across checkpoints.
const SAMPLE = () => {
  const all = [...document.querySelectorAll("*")];
  const rows = [];
  all.forEach((el, i) => {
    const cs = getComputedStyle(el);
    const animated =
      (cs.animationName && cs.animationName !== "none") || el.hasAttribute("data-scroll");
    if (!animated || rows.length >= 300) return;
    rows.push({
      key: el.id ? `#${el.id}` : `${el.tagName.toLowerCase()}[${i}]`,
      sig: [
        cs.transform,
        cs.opacity,
        cs.translate,
        cs.scale,
        cs.rotate,
        cs.strokeDashoffset,
        cs.clipPath,
      ].join("|"),
    });
  });
  return {
    rows,
    overflow: document.documentElement.scrollWidth - innerWidth,
    range: Math.max(0, document.documentElement.scrollHeight - innerHeight),
  };
};

/**
 * Findings from recorded frames: frames[width][at] = {rows, overflow}, plus optional
 * reduced[width] = [frame at the first checkpoint, frame at the last].
 */
export function analyze(frames, reduced = {}) {
  const findings = [];
  for (const [width, byAt] of Object.entries(frames)) {
    const points = Object.keys(byAt);
    const sigs = new Map();
    for (const at of points)
      for (const r of byAt[at].rows) {
        if (!sigs.has(r.key)) sigs.set(r.key, new Set());
        sigs.get(r.key)?.add(r.sig);
      }
    const still = [...sigs].filter(([, s]) => s.size === 1).map(([k]) => k);
    if (still.length && points.length > 1)
      findings.push({
        level: "warn",
        rule: "static-animation",
        width: Number(width),
        message: `${still.length} animated element(s) look the same at every checkpoint: ${still.slice(0, 5).join(", ")}`,
      });
    const wide = Math.max(...points.map((at) => byAt[at].overflow));
    if (wide > 1)
      findings.push({
        level: Number(width) < 768 ? "error" : "warn",
        rule: "horizontal-overflow",
        width: Number(width),
        message: `the page is ${wide}px wider than the viewport: it scrolls sideways`,
      });
    const rm = reduced[width];
    if (rm && rm.length === 2) {
      const a = new Map(rm[0].rows.map((r) => [r.key, r.sig]));
      const moving = rm[1].rows
        .filter((r) => a.has(r.key) && a.get(r.key) !== r.sig)
        .map((r) => r.key);
      if (moving.length)
        findings.push({
          level: "warn",
          rule: "reduced-motion",
          width: Number(width),
          message: `${moving.length} element(s) still move with prefers-reduced-motion: reduce: ${moving.slice(0, 5).join(", ")}`,
        });
    }
  }
  return findings;
}

/**
 * Screenshot each checkpoint at each width and analyse the frames. Without Playwright the
 * check is skipped, never failed (the optional tier of uicheck visual).
 * @param {string} target a file or a loopback URL (`remote` allows any http(s) URL)
 * @param {{at?: number[], widths?: number[], remote?: boolean, root?: string, pw?: any}} [o]
 */
export async function scrollCheck(target, o = {}) {
  const root = o.root ?? process.cwd();
  const t = resolveTarget(target, { remote: o.remote, cwd: root });
  if ("reason" in t) throw new Error(t.reason);
  const url = t.url;
  const at = o.at ?? DEFAULT_AT;
  const widths = o.widths ?? DEFAULT_WIDTHS;
  const pw = o.pw ?? (await resolvePlaywright());
  if (!pw)
    return {
      skipped: true,
      reason: "playwright is not installed (optional tier)",
      target: url,
      findings: [],
    };
  const dir = join(root, BRAND.dir, "uicheck", "scroll");
  mkdirSync(dir, { recursive: true });
  const browser = await launchChromium(pw, root);
  const frames = {};
  const reduced = {};
  const shots = [];
  try {
    for (const width of widths) {
      const height = width < 768 ? 844 : 800;
      for (const motion of ["no-preference", "reduce"]) {
        const page = await browser.newPage({ viewport: { width, height } });
        try {
          await page.emulateMedia({ reducedMotion: motion });
          await page.goto(url, { waitUntil: "load", timeout: 30000 });
          const points = motion === "reduce" ? [at[0], at[at.length - 1]] : at;
          for (const pct of points) {
            await page.evaluate(
              (p) =>
                window.scrollTo(
                  0,
                  ((document.documentElement.scrollHeight - innerHeight) * p) / 100,
                ),
              pct,
            );
            // Two frames and a short pause so scroll-linked styles settle before sampling.
            await page.evaluate(
              () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
            );
            await page.waitForTimeout(120);
            const frame = await page.evaluate(SAMPLE);
            if (motion === "reduce") (reduced[width] ??= []).push(frame);
            else {
              (frames[width] ??= {})[pct] = frame;
              const file = join(dir, `${width}w-${pct}.png`);
              await page.screenshot({ path: file });
              shots.push(file);
            }
          }
        } finally {
          await page.close();
        }
      }
    }
  } finally {
    await browser.close();
  }
  return {
    skipped: false,
    target: url,
    at,
    widths,
    screenshots: shots,
    findings: analyze(frames, reduced),
  };
}
