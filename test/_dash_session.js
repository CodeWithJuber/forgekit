// The launch-link exchange the dashboard page makes (src/dash.js SESSION_PATH), for tests that
// drive the real server: the one-time code in the server's link becomes the session cookie and
// the write token, which every write (and every workspace read) needs together.
import assert from "node:assert/strict";

/** The one-time code in a launch link `http://<host>:<port>/#k=<code>`, or "". */
export const launchCode = (link) => /#k=([A-Za-z0-9_-]+)$/.exec(String(link ?? ""))?.[1] ?? "";

/**
 * Exchange the server's current launch code, as the page does.
 * @param {import("node:http").Server} server a server from src/dash.js serve()
 * @param {string} base `http://127.0.0.1:<port>`
 * @returns {Promise<{token: string, cookie: string}>} `cookie` is the `name=value` pair to send
 */
export async function dashSession(server, base) {
  const code = launchCode(/** @type {any} */ (server).dashLaunchLink());
  const res = await fetch(`${base}/api/session`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code }),
  });
  assert.equal(res.status, 200, "the launch code is exchanged");
  const { token } = await res.json();
  const cookie = String(res.headers.get("set-cookie") ?? "").split(";")[0];
  assert.ok(token && cookie, "the exchange returns the write token and sets the session cookie");
  return { token, cookie };
}
