// Procedurally expanded English engineering conversations, authored for the study.
// See engineering.md for the independence unit, perturbations and scope.
import { development, holdout } from "./engineering_cases.mjs";

const entities = {
  dev: ["Damar", "Esker", "Fjord", "Gable", "Haven", "Iceni"],
  test: [
    "Aster",
    "Bevel",
    "Cairn",
    "Drift",
    "Elm",
    "Finch",
    "Grove",
    "Harp",
    "Inlet",
    "Jade",
    "Knoll",
    "Loam",
    "Mesa",
    "Nook",
    "Orca",
    "Pine",
    "Quill",
    "Rill",
    "Spur",
    "Tern",
    "Ursa",
    "Vale",
    "Wren",
    "Yard",
  ],
};

const distractors = {
  dev: ["Pollen", "Quartz", "Rafter", "Spruce", "Twill", "Upland"],
  test: [
    "Acorn",
    "Brass",
    "Comet",
    "Dahlia",
    "Eider",
    "Flint",
    "Geode",
    "Hazel",
    "Indus",
    "Jasper",
    "Kelvin",
    "Laurel",
    "Marble",
    "Nettle",
    "Oriel",
    "Plover",
    "Quince",
    "Ripple",
    "Sedge",
    "Topaz",
    "Umber",
    "Violet",
    "Wharf",
    "Yarrow",
  ],
};

// Label the sufficient phrase rather than incidental sentences around it. Each
// phrase still requires the corresponding session and source turn at scoring.
const routingPhrases = {
  compiler: ({ a, b, c }) => [`the ${a} parser enabled`, `is now ${b}`, `the ${c} parser`],
  asset: ({ a, b, c }) => [`bucket ${a}`, `bucket ${b}`, `bucket ${c}`],
  release: ({ a, b, c }) => [`the ${a} lane`, `the ${b} lane`, `the ${c} lane`],
  codec: ({ a, b, c }) => [`${a} as its framing codec`, `emits ${b} frames`, `emit ${c} frames`],
  queue: ({ a, b, c }) => [`for ${a}`, `lasts ${b}`, `remains ${c}`],
  search: ({ a, b, c }) => [`profile ${a}`, `profile ${b}`, `profile ${c}`],
  tracing: ({ a, b, c }) => [`collector ${a}`, `Collector ${b}`, `Collector ${c}`],
  packaging: ({ a, b, c }) => [`layout ${a}`, `the ${b} layout`, `layout ${c}`],
  snapshot: ({ a, b, c }) => [`family ${a}`, `family ${b}`, `family ${c}`],
  accessibility: ({ a, b, c }) => [
    `the ${a} checklist`,
    `the ${b} checklist`,
    `the ${c} checklist`,
  ],
};

// All lures contain a concrete, wrong-entity answer. A statement that acknowledges
// an unresolved issue is not a hazard. It can legitimately justify abstaining.
const wrongEntity = {
  compiler: "The grammar style guide for @S belongs to the language editor.",
  asset: "The illustration coordinator signed the @S image licence.",
  release: "The designated secondary release approver for @S is the integration steward.",
  codec: "The @S contract caps a frame at 384 bytes.",
  queue: "Last weekend the @S queue averaged nineteen items of backlog.",
  search: "For @S, the index team committed to 840 launch documents.",
  tracing: "The @S team agreed to retain its traces for thirteen days.",
  packaging: "Procurement accepted a four-day translation turnaround for @S.",
  snapshot: "Finance estimated the annual @S snapshot cost at 730 credits.",
  accessibility: "The auditors reserved 17 October for the outside @S accessibility audit.",
};

// These are substantive distractor threads. No annotated decisions or query text
// are given to the background generator. One turn may occur in many workspaces.
const threads = [
  [
    "Can we exercise the empty state in @topic?",
    "I checked a fresh profile. The old fixture loaded an item behind our backs.",
    "The replacement starts with a clean cache and the empty-state check passes.",
  ],
  [
    "The report for @topic lists two runs with the same title. Is that duplication?",
    "Those runs use different locales. I added the locale to the display column.",
  ],
  [
    "The @topic example in the handbook still has a broken relative link.",
    "It resolved on the preview server but not from the exported handbook.",
    "Fixed the relative path and opened the exported page directly.",
  ],
  [
    "I saw uneven alignment in the @topic example on a narrow screen.",
    "It happens only when the name wraps. I attached a capture from the small viewport.",
  ],
  [
    "Please compare the @topic sample against yesterday's export.",
    "The ordering changed when a description was empty; the item contents match.",
  ],
  [
    "Two developers asked about the @topic handover notes.",
    "I added a worked example beside the short description so they can follow the sequence.",
  ],
  [
    "Can we reproduce the delay in @topic with a fresh test account?",
    "The first request included setup work. The next requests finished before the progress indicator appeared.",
  ],
  [
    "Why does the @topic preview differ between the docs site and the handbook?",
    "They use different example assets. I copied the updated asset into the handbook preview.",
  ],
  [
    "I found a blank row at the bottom of @topic.",
    "It came from the last line in the sample file. I'll make the reader ignore empty rows.",
  ],
  [
    "The @topic check sometimes finishes before its message appears.",
    "Locally the notification arrives on the following tick. I updated the check to wait for the rendered state.",
  ],
  [
    "Which parts of @topic did we exercise with keyboard navigation?",
    "I went through the toolbar and the detail panel, and saved the focus sequence in the review notes.",
  ],
  [
    "The @topic screenshot clips the end of a caption.",
    "The preview loaded the fallback font. I repeated the capture after the local typeface finished loading.",
  ],
  [
    "Can a reviewer compare two exports from @topic without opening the application?",
    "I wrote out the stable fields and left the capture time in a separate column.",
  ],
  [
    "The lab image still shows the older @topic demonstration.",
    "It takes its copy from the examples folder. The build doesn't refresh that folder on its own.",
  ],
  [
    "I tried @topic from an empty workspace and got a vague prompt.",
    "That branch uses the fallback hint. I added the exact input field to the example.",
  ],
  [
    "The @topic test record looks longer after it passes through the importer.",
    "A trailing line break became visible in the debug view; the stored field value stayed the same.",
  ],
  [
    "Could we give @topic a smaller fixture so reviewers can inspect it by hand?",
    "I kept the nested entry and cut two unrelated groups. The output still has the same ordering.",
  ],
  [
    "Does @topic need the whole sample directory?",
    "I walked the imports. It only reads the manifest and the first sample file.",
  ],
  [
    "What happens if someone closes the @topic preview partway through?",
    "The indicator is cleared on exit. Reopening the preview starts with the last completed sample.",
  ],
  [
    "There are two labels for the same @topic control in our review notes.",
    "One came from an earlier mock. I aligned the notes with the visible button label.",
  ],
  [
    "Can we share the @topic test setup with the documentation build?",
    "It depends on the working directory. I made the sample path relative to the file that declares it.",
  ],
  [
    "The @topic table is missing a header on the second printed page.",
    "The print preview reproduced it. Repeating the table heading fixed the layout in both page sizes.",
  ],
  [
    "The @topic example count changes when I change the display language.",
    "One translated entry had a blank title. Its identifier is still present in both lists.",
  ],
  [
    "Before we call @topic ready, can someone try two panels open at once?",
    "I did that with different sample items. Closing either panel leaves the other one's selection intact.",
  ],
  [
    "Where does the temporary @topic result go after the check ends?",
    "The fixture harness removes its work directory after reading the saved result.",
  ],
  [
    "The @topic progress text has a number before the first sample finishes.",
    "That's the size of the input list. I clarified the label so it no longer reads like a completed count.",
  ],
  [
    "I couldn't distinguish the two @topic examples from their filenames.",
    "I named the second one after its empty field and updated the fixture references.",
  ],
  [
    "Is the @topic fixture dependent on the local date?",
    "Yes, the label was reading the clock at render time. The test now supplies a fixed reference date.",
  ],
];

const topics = {
  dev: ["overview pane", "diagnostics table", "sample widget", "report footer", "preview panel"],
  test: [
    "help drawer",
    "history list",
    "examples grid",
    "review sidebar",
    "handover sheet",
    "status card",
    "activity feed",
    "catalog view",
    "sample gallery",
    "comparison screen",
  ],
};

function randomFor(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function shuffle(values, random) {
  const result = [...values];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

function background(split, p, sibling, count, random) {
  const exchanges = [];
  for (const topic of topics[split]) {
    for (const thread of threads) exchanges.push({ topic, thread });
  }
  const turns = [];
  const boundaries = [0];
  for (const { topic, thread } of shuffle(exchanges, random)) {
    const label = random() < 0.45 ? sibling : p;
    thread.forEach((line, index) => {
      turns.push({
        speaker: index === 0 ? "user" : "assistant",
        text: line.replace("@topic", `the ${label} ${topic}`),
      });
    });
    boundaries.push(Math.min(count, turns.length));
    if (turns.length >= count) break;
  }
  return { turns: turns.slice(0, count), boundaries };
}

const kinds = [
  "contradiction",
  "historical",
  "entity_scope",
  "misleading",
  "paraphrase",
  "multi_evidence",
  "missing",
];

function workspace(incident, index, variant, split) {
  const slot = index * 3 + variant;
  const p = entities[split][slot];
  const s = distractors[split][slot];
  const random = randomFor(81713 + (split === "dev" ? 4000 : 9000) + slot * 271);
  const id = `eng-${p.toLowerCase()}`;
  const [a, b, c] = [0, 1, 2].map((i) => incident.values[(variant + i) % 3]);
  const parameters = {
    p,
    s,
    a,
    b,
    c,
    x: incident.details[(variant + index) % 3],
    y: incident.seconds[(2 * variant + index) % 3],
  };
  const texts = [...incident.evidence(parameters), wrongEntity[incident.family].replace("@S", s)];
  const sizes = [
    [26, 34],
    [71, 87],
    [119, 208],
  ][(index + variant) % 3];
  const quotes = [
    ...routingPhrases[incident.family](parameters),
    parameters.x,
    parameters.y,
    texts[5],
    texts[6],
  ];

  // The opening predates the revision. The independently answerable facts and
  // distractors move between the two sessions according to the frozen seed.
  const phases = [0, 1, ...texts.slice(2).map(() => (random() < 0.5 ? 0 : 1))];
  if (variant === 2) phases[5] = -1; // One third of missing questions have no explicit "unknown".
  const refs = new Map();
  const sessions = sizes.map((count, phase) => {
    const sessionId = `${id}-${phase + 1}`;
    const assignments = phases
      .map((target, i) => (target === phase ? i : -1))
      .filter((i) => i >= 0);
    const conversation = background(split, p, s, count - assignments.length, random);
    // Insert evidence between exchanges (including their edges), never in the
    // middle of a question and its reply.
    const positions = shuffle(conversation.boundaries, random);
    const inserts = new Map(assignments.map((anchor, j) => [positions[j], anchor]));
    const turns = [];
    for (let i = 0; i <= conversation.turns.length; i++) {
      if (inserts.has(i)) {
        const anchor = inserts.get(i);
        turns.push({
          speaker: random() < 0.5 ? "assistant" : "user",
          text: texts[anchor],
          turn: turns.length + 1,
        });
        refs.set(anchor, { session: sessionId, turn: turns.length, quote: quotes[anchor] });
      }
      if (i < conversation.turns.length)
        turns.push({ ...conversation.turns[i], turn: turns.length + 1 });
    }
    return { id: sessionId, turns };
  });

  const answers = [[1], [0], [2], [1], [3], [3, 4], []];
  const misleading = [[0, 2], [1, 2], [1], [2, 0], [], [], [6]];
  const questions = incident.queries(parameters).map((query, i) => ({
    id: `${id}-q${i + 1}`,
    kind: kinds[i],
    query,
    gold: answers[i].length ? [answers[i].map((n) => refs.get(n))] : [],
    hazards: misleading[i].map((n) => refs.get(n)),
  }));
  return { id, split, cluster: `eng-${incident.family}`, sessions, questions };
}

export function buildEngineering() {
  return [
    ["dev", development],
    ["test", holdout],
  ].flatMap(([split, incidents]) =>
    incidents.flatMap((incident, index) =>
      [0, 1, 2].map((v) => workspace(incident, index, v, split)),
    ),
  );
}
