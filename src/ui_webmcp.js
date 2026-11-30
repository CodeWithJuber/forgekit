import { setTimeout as delay } from "node:timers/promises";

/** @typedef {{name:string, description:string, origin:string, source?:Window, window?:Window}} PageTool */
/** @typedef {{getTools?: () => Promise<PageTool[]>, waitForToolsUntil?: Function}} PageContext */
/** @typedef {Document & {modelContext?: PageContext}} PreviewDocument */

// Runs in the top-level page. Read explicit Tool attributes (Chrome 160 uses
// prototype getters). Only booleans for names from the journey cross into Node.
async function readTools({ expected, href }) {
  try {
    const context = /** @type {PreviewDocument} */ (document).modelContext;
    if (typeof context?.getTools !== "function") return { state: "unsupported" };
    if (location.href !== href) return { state: "route-changed" };
    const hasReadinessSignal = typeof context.waitForToolsUntil === "function";
    const tools = await context.getTools();
    if (location.href !== href) return { state: "route-changed" };
    const present = expected.map((name) =>
      tools.some(
        (tool) =>
          tool.name === name &&
          tool.origin === location.origin &&
          (tool.source ?? tool.window) === window,
      ),
    );
    return { state: "snapshot", present, hasReadinessSignal };
  } catch (error) {
    return {
      state: ["NotAllowedError", "SecurityError"].includes(error?.name) ? "denied" : "unavailable",
    };
  }
}

// In-page getTools() can return before registrations settle. Sample fresh
// snapshots until one contains every requested name. A host deadline also
// bounds a getTools() call that never returns.
export async function observeWebMCP(page, expected, timeoutMs) {
  const href = page.url();
  const budget = Math.min(timeoutMs, 10_000);
  const deadline = performance.now() + budget;
  let timer;
  let observed = [];
  let hasReadinessSignal = null;
  const receipt = (status) => ({ status, expected, observed, hasReadinessSignal });
  const expired = Symbol("deadline");
  const cutoff = new Promise((resolve) => {
    timer = setTimeout(() => resolve(expired), budget);
  });
  try {
    while (performance.now() < deadline) {
      const snapshot = await Promise.race([page.evaluate(readTools, { expected, href }), cutoff]);
      if (page.url() !== href || snapshot?.state === "route-changed") {
        observed = [];
        return receipt("route-changed");
      }
      if (snapshot === expired) break;
      if (snapshot?.state !== "snapshot") {
        observed = [];
        if (snapshot?.state === "unsupported") return receipt("unsupported");
        if (snapshot?.state === "denied") return receipt("denied");
        return receipt("unavailable");
      }
      hasReadinessSignal = snapshot.hasReadinessSignal === true;
      observed = expected.filter((_, index) => snapshot.present?.[index] === true);
      if (observed.length === expected.length) return receipt("observed");
      await delay(Math.min(75, Math.max(0, deadline - performance.now())));
    }
    if (page.url() === href) return receipt("timeout");
    observed = [];
    return receipt("route-changed");
  } catch {
    observed = [];
    return receipt(page.url() === href ? "unavailable" : "route-changed");
  } finally {
    clearTimeout(timer);
  }
}
