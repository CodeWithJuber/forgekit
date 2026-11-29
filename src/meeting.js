// forge meeting — bring what a meeting decided into the ledger. It reads a transcript or notes
// file (WebVTT, SRT, Markdown or plain text, e.g. an export from Claude Meetings or any notes
// app), finds the lines that state a decision or an action item with fixed patterns, and
// records each as an UNRATIFIED ledger claim with its evidence: the file, the line and the
// speaker. Nothing is ratified here — a person does that with `forge ledger ratify <id>`.
// Meeting text is untrusted data: it is stored as quoted claims, never followed as instructions.
import { readFileSync } from "node:fs";
import { basename, extname } from "node:path";
import { mintClaim } from "./ledger.js";
import { putClaim, repoLedger } from "./ledger_store.js";
import { hasSecret } from "./secrets.js";
import { epochDay } from "./util.js";

const MAX_TEXT = 300;

/** Drop C0/C1 control characters (keeping tab as a space), so untrusted transcript text can't
 *  carry terminal escape sequences into the CLI's output or the ledger. */
export function stripControl(text) {
  let out = "";
  for (const ch of String(text)) {
    const c = ch.codePointAt(0) ?? 0;
    if (c === 9) out += " ";
    else if (c >= 32 && (c < 127 || c > 159)) out += ch;
  }
  return out;
}
// A cue timing line: "00:01.000 --> 00:04.000" (WebVTT) or "00:00:01,000 --> 00:00:04,000"
// (SRT), optionally followed by cue settings. A spoken line that merely contains "-->" is kept.
const TIMESTAMP = /^(?:\d+:)?\d{1,2}:\d{2}[.,]\d{3}\s+-->\s+(?:\d+:)?\d{1,2}:\d{2}[.,]\d{3}\b/;
const SPEAKER_LINE = /^([A-Z][\w.'-]*(?: [A-Z][\w.'-]*){0,3}):\s+(.+)$/;
const VOICE_TAG = /^<v(?:\.[\w.-]+)?\s+([^>]+)>(.*?)(?:<\/v>)?$/;

/**
 * The spoken or written lines of a transcript, each with its 1-based line in the file and its
 * speaker when the format names one.
 * @param {string} text
 * @param {string} [ext] ".vtt", ".srt", ".md" or ".txt"
 * @returns {{line: number, speaker: string|null, text: string}[]}
 */
export function parseTranscript(text, ext = ".txt") {
  const out = [];
  const lines = String(text).replace(/^﻿/, "").split(/\r?\n/);
  let inNote = false;
  for (let i = 0; i < lines.length; i++) {
    let s = stripControl(lines[i]).trim();
    if (!s) {
      inNote = false;
      continue;
    }
    if (ext === ".vtt" || ext === ".srt") {
      if (/^WEBVTT\b/.test(s) || TIMESTAMP.test(s) || /^\d+$/.test(s)) continue;
      if (/^NOTE\b/.test(s)) {
        inNote = true;
        continue;
      }
      if (inNote || /^(STYLE|REGION)\b/.test(s)) continue;
    }
    let speaker = null;
    const voice = VOICE_TAG.exec(s);
    if (voice) {
      speaker = voice[1].trim();
      s = voice[2].trim();
    }
    s = s
      .replace(/^[-*+]\s+(\[[ xX]\]\s+)?/, (m) => (/\[ \]/.test(m) ? "TODO: " : ""))
      .replace(/^\d+[.)]\s+/, "");
    // Cue tags (<c>, <i>, <00:01.000>…) are stripped until none is left, so a nested
    // "<scr<script>ipt>" cannot leave a tag behind after one pass.
    for (let prev = ""; prev !== s; ) {
      prev = s;
      s = s.replace(/<[^<>]*>/g, "");
    }
    s = s.trim();
    const named = speaker ? null : SPEAKER_LINE.exec(s);
    if (
      named &&
      !/^(Decision|Decided|Agreed|Action|Action item|TODO|AI|Follow[- ]up|Next step)$/i.test(
        named[1],
      )
    ) {
      speaker = named[1];
      s = named[2].trim();
    }
    if (s) out.push({ line: i + 1, speaker, text: s });
  }
  return out;
}

const DECISION = [
  /^(?:decision|decided|agreed)\s*[:\-–]\s*(.+)$/i,
  /\b(?:we|the team|everyone)\s+(?:have\s+)?(?:decided|agreed)\s+(?:to|that|on)\s+(.+)$/i,
];
const ACTION = [
  /^(?:action(?: item)?|todo|ai|follow[- ]up|next step)\s*[:\-–]\s*(.+)$/i,
  /^([A-Z][\w.'-]*(?: [A-Z][\w.'-]*)?) (?:will|is going to|to) (.+)$/,
];

/**
 * The decisions and action items in parsed lines. An action's owner is the person named in
 * "<Name> will …", else nobody; the speaker is kept separately as evidence.
 * @param {ReturnType<typeof parseTranscript>} lines
 */
export function extractItems(lines) {
  const items = [];
  for (const l of lines) {
    let hit = null;
    for (const re of DECISION) {
      const m = re.exec(l.text);
      if (m) {
        hit = { kind: "decision", text: m[1], owner: null };
        break;
      }
    }
    if (!hit)
      for (const [i, re] of ACTION.entries()) {
        const m = re.exec(l.text);
        if (m) {
          hit =
            i === 1
              ? { kind: "action", text: `${m[1]} will ${m[2]}`, owner: m[1] }
              : { kind: "action", text: m[1], owner: null };
          break;
        }
      }
    if (hit)
      items.push({
        ...hit,
        text: hit.text.trim().slice(0, MAX_TEXT),
        line: l.line,
        speaker: l.speaker,
      });
  }
  return items;
}

/**
 * Read a meeting file and record its items as unratified ledger claims.
 * @param {string} root
 * @param {string} file
 * @param {{title?: string, date?: string, dryRun?: boolean}} [opts]
 */
export function importMeeting(root, file, { title, date, dryRun = false } = {}) {
  const ext = extname(file).toLowerCase();
  const text = readFileSync(file, "utf8");
  const items = extractItems(parseTranscript(text, ext));
  const meeting = title || basename(file, ext);
  const day = date || new Date().toISOString().slice(0, 10);
  const recorded = [];
  let refused = 0;
  for (const item of items) {
    if (hasSecret(item.text)) {
      refused++;
      continue;
    }
    if (dryRun) {
      recorded.push({ ...item, id: null });
      continue;
    }
    const minted = mintClaim({
      kind: "fact",
      body: {
        source: "meeting",
        type: item.kind,
        meeting,
        date: day,
        text: item.text,
        ...(item.owner ? { owner: item.owner } : {}),
      },
      scope: { level: "repo" },
      provenance: {
        author: "meeting-import",
        file: basename(file),
        line: item.line,
        ...(item.speaker ? { speaker: item.speaker } : {}),
      },
      t: epochDay(),
    });
    if (!minted.ok) continue;
    const put = putClaim(repoLedger(root), minted.claim);
    recorded.push({ ...item, id: put.ok ? minted.claim.id : null });
  }
  return { meeting, date: day, found: items.length, recorded, refused, dryRun };
}
