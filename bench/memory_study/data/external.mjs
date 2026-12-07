// LoCoMo annotations are consulted after the candidate histories have been built.
// The source JSON is downloaded separately under its own noncommercial license.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { eligibleSurface } from "./external-surface.mjs";

export const LOCOMO_REVISION = "3eb6f2c585f5e1699204e3c3bdf7adc5c28cb376";
export const LOCOMO_SHA256 = "79fa87e90f04081343b8c8debecb80a9a6842b76a7aa537dc9fdf651ea698ff4";
export const LOCOMO_URL = `https://raw.githubusercontent.com/snap-research/locomo/${LOCOMO_REVISION}/data/locomo10.json`;
export const LOCOMO_PER_CELL = 4;
const digest = (s) => createHash("sha256").update(s).digest("hex");
const normalize = (s) => s.replace(/\s+/g, " ").trim();

export function verifyExternal(bytes) {
  const actual = digest(bytes);
  if (actual !== LOCOMO_SHA256) throw new Error(`LoCoMo SHA-256 mismatch: ${actual}`);
}

function adaptConversation(sample) {
  const byDialogId = new Map();
  const id = `locomo-${sample.sample_id}`;
  const sessions = Object.keys(sample.conversation)
    .filter((key) => /^session_\d+$/.test(key))
    .sort((a, b) => Number(a.slice(8)) - Number(b.slice(8)))
    .map((key) => {
      const session = `${id}-${key}`;
      const time = sample.conversation[`${key}_date_time`];
      const turns = sample.conversation[key].map((row, index) => {
        const turn = index + 1;
        const text = normalize(row.text);
        if (byDialogId.has(row.dia_id)) throw new Error(`Repeated dialogue ID in ${id}`);
        byDialogId.set(row.dia_id, {
          session,
          turn,
          quote: text,
          hasImage: Boolean(row.img_url?.length),
        });
        return { turn, speaker: row.speaker, time, text };
      });
      return { id: session, turns, summary: sample.session_summary[`${key}_summary`] };
    });

  const cells = new Map();
  for (const [index, qa] of sample.qa.entries()) {
    // Source category 5 denotes adversarial questions. Its cited turns can correct
    // the false premise. They are not independently labeled harmful distractors.
    if (!Array.isArray(qa.evidence) || qa.evidence.length === 0) continue;
    const evidence = [...new Set(qa.evidence)].map((ref) => byDialogId.get(ref));
    if (evidence.some((ref) => !ref?.quote || ref.hasImage)) continue;
    const qid = `${id}-q${index + 1}`;
    const refs = evidence.map(({ session, turn, quote }) => ({ session, turn, quote }));
    const question = {
      id: qid,
      kind: `locomo-cat${qa.category}`,
      query: qa.question,
      gold: qa.category === 5 ? [] : [refs],
      hazards: [],
    };
    const surface = qa.category === 5 ? null : eligibleSurface(qa.answer, refs);
    if (surface) question.answerSurface = surface;
    if (!cells.has(qa.category)) cells.set(qa.category, []);
    cells.get(qa.category).push({ question, priority: digest(`forgekit-locomo-v1|${qid}`) });
  }
  const questions = [...cells.entries()]
    .sort(([a], [b]) => a - b)
    .flatMap(([, rows]) => {
      rows.sort((a, b) => (a.priority < b.priority ? -1 : a.priority > b.priority ? 1 : 0));
      return rows.slice(0, LOCOMO_PER_CELL).map((row) => row.question);
    });
  return { id, split: "test", sessions, questions };
}

export function buildExternal(sourcePath) {
  const bytes = readFileSync(sourcePath);
  verifyExternal(bytes);
  return JSON.parse(bytes.toString("utf8")).map(adaptConversation);
}
