import { createHash } from "node:crypto";
import { buildEngineering } from "./data/engineering.mjs";
import { buildExternal } from "./data/external.mjs";
import { buildHandoffs } from "./data/handoffs.mjs";

export const digest = (input) => createHash("sha256").update(input).digest("hex");

export function datasets(externalPath) {
  const sources = [
    ["engineering", buildEngineering()],
    ["handoffs", buildHandoffs()],
  ];
  if (externalPath) sources.push(["locomo", buildExternal(externalPath)]);
  const workspaces = [];
  const workspaceIds = new Set();
  const questionIds = new Set();
  for (const [corpus, work] of sources) {
    for (const ws of work) {
      if (workspaceIds.has(ws.id)) throw new Error(`Duplicate workspace ${ws.id}`);
      workspaceIds.add(ws.id);
      const turns = new Map();
      for (const session of ws.sessions) {
        if (turns.has(session.id)) throw new Error(`Duplicate session in ${ws.id}`);
        const texts = new Map(session.turns.map((t) => [t.turn, t.text]));
        if (texts.size !== session.turns.length) throw new Error(`Duplicate turn in ${ws.id}`);
        turns.set(session.id, texts);
      }
      for (const q of ws.questions) {
        const key = JSON.stringify([ws.id, q.id]);
        if (questionIds.has(key) || !q.query?.trim()) throw new Error(`Invalid question ${key}`);
        questionIds.add(key);
        if (q.gold.some((set) => !set.length)) throw new Error(`Empty gold proof ${key}`);
        for (const ref of [...q.gold.flat(), ...q.hazards]) {
          if (!ref.quote?.trim() || !turns.get(ref.session)?.get(ref.turn)?.includes(ref.quote)) {
            throw new Error(`Invalid literal evidence for ${key}`);
          }
        }
      }
      workspaces.push({ ...ws, corpus, cluster: ws.cluster ?? ws.id });
    }
  }
  return workspaces;
}
