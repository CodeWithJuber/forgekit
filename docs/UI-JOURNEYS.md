# Verify a keyboard workflow in a browser

Use a journey for a user action with an observable outcome, alongside the existing visual-style and general interaction checks. Describe the accessible role and exact name expected after each keyboard action.

```json
{
  "viewport": {"width": 390, "height": 844},
  "steps": [
    {"key":"Tab","role":"button","name":"Show order","expect":"focused"},
    {"key":"Enter","role":"heading","name":"Order ready","expect":"visible"}
  ]
}
```

Run `forge uicheck journey http://localhost:3000/orders --spec journey.json --json`. Point `FORGE_PLAYWRIGHT` at an installed Playwright module if your runtime is outside the package. Specify a trusted absolute system Chromium executable through `CHROME_BIN` when the Playwright-managed browser is unavailable. Desktop journeys default to 1280 × 800. Supply your supported mobile dimensions to verify that layout.

Each successful step records the expected role/name, the key, a target screenshot and its SHA-256 digest under `.forge/ui/journeys/`. The receipt also includes the observed accessibility subtree where the browser supports it. A missing expected control or wrong focused element fails the journey. An unavailable browser, failed navigation or missing screenshot produces an incomplete result. Both outcomes return a nonzero CLI status. Re-read a saved screenshot alongside its receipt when a UI review needs visual confirmation.

The browser uses an isolated context, reduced motion and same-origin requests. Use `--remote` to authorize a remote start URL. Choose a disposable test account and fixture for interactions that submit forms. Re-run with a changed expected role or name as a negative control. The journey verifies this workflow, viewport and browser. Include screen-reader users and other assistive technologies when evaluating accessibility across a product.

Run `npm run test:visual` with the optional runtime configured to exercise the live browser gate and keyboard journey tests.

For the developer dashboard, run `node scripts/dashboard-preview.mjs --check` from a checkout. This checks desktop and mobile views, the provider model filters, verified runs and an exported offline report. Managed browsers that block file URLs can use `--check --report-from-memory`. That mode loads the exported HTML bytes into a blank document with network access disabled.

## Experimental WebMCP discovery

Add `"observeTools": ["catalog_summary", "catalog_search"]` to a journey step to check which of those website tools the current top-level document exposes. Each step samples a fresh registry after collecting its UI evidence. ForgeKit calls the in-page `document.modelContext.getTools()` with the browser's default origin restrictions. It checks the owner origin and window, then records only identifiers supplied in the journey. Descriptions, schemas and annotations stay in the page. Discovery never invokes a tool.

| Receipt evidence | What it establishes |
| --- | --- |
| Role, focus, screenshot and SHA-256 | The expected control was visible or focused after the specified keyboard action. This determines the journey verdict. |
| `webmcp.status = observed` | Every requested name appeared in one snapshot of the current document. The website controls its registrations. |
| `timeout` | The step's discovery budget expired. `observed` contains the matches from the latest completed snapshot on that route, if any. |
| `unsupported`, `denied`, `unavailable`, `route-changed` | The API was absent, access was denied, a read failed, or navigation invalidated the observation. The keyboard journey continues. |

The site supplies `waitForToolsUntil(promise)`. The local demo passes the entire registration batch through `Promise.allSettled()`, including a deliberate duplicate that rejects. Leaving a route aborts its registrations and releases outstanding demo work. Chrome currently allows up to ten seconds for its browser-agent readiness signal. The draft gives implementations discretion over that limit. The in-page reader has its own deadline of `min(timeoutMs, 10000)` per requested checkpoint. A signal-capable browser can return a partial list immediately. `hasReadinessSignal` records method availability on a completed snapshot, or `null` before one was available. [WebMCP draft](https://webmachinelearning.github.io/webmcp/) · [Readiness proposal](https://github.com/webmachinelearning/webmcp/pull/373) · [Chrome imperative API](https://developer.chrome.com/docs/ai/webmcp/imperative-api)

### Run the local comparison

From the checkout, serve just the demo directory on loopback.

```sh
python3 -m http.server 8765 --bind 127.0.0.1 --directory examples/webmcp
```

From another terminal, with the optional Playwright runtime and browser configured as above, run the same journey twice.

```sh
node src/cli.js uicheck journey http://127.0.0.1:8765/ --spec examples/webmcp/journey.json --json
node src/cli.js uicheck journey http://127.0.0.1:8765/ --spec examples/webmcp/journey.json --webmcp-preview --json
```

Both runs navigate from Catalog to Order details with Tab and Enter. The local preview enables only Chrome's WebMCP experiment for that browser process. Remote journeys use the site's ordinary feature availability and permissions. To exercise a timeout, open the Pending registration link and request `pending_lookup` on that heading. Omitting `observeTools` gives the original UI-only receipt.

On 30 November 2026, headless Chrome for Testing 160.0.8193.0 (Canary) exposed both methods with the preview enabled. Stable 158.0.8127.88 exposed `getTools()` alone with the same flag. Both default launches completed the keyboard journey with discovery marked `unsupported`. This measures a loopback page without an origin-trial token. Chrome's built-in agent and its internal timeout require separate observation.

```sh
# Simulated registration, failure and deadline checks
node --test test/ui_webmcp.test.js
# Uses the selected real browser and reports each capability or skip
node --test test/ui_webmcp_browser.test.js
```
