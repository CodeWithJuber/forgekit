# Intent: loud unconfined runs; a local-only dashboard by default

Two trust gaps from the 2026-11-30 reviews, decided by Jev (hikmah decide, 2026-11-30).

1. `forge imagine --run` in sandbox mode `auto` runs the selected tests unconfined when no sandbox
   runtime (`srt`) is installed, and says so in one line after the run. Make it impossible to miss,
   before it starts, and visible in `forge doctor` and the JSON result. `auto` stays the default.
2. `serve()` in `src/dash.js` accepts any host. A non-loopback host skips the Host allow-list and
   serves the read APIs and the page (which embeds the write token) to the network. Require explicit
   consent: refuse unless `allowRemote: true`.
3. Doctor's provider-key hint omits `OPENROUTER_API_KEY`, which the text runner now uses.

Non-goals: changing the default mode, `--sandbox required`, `forge dash` flags, adding a CLI host flag.
