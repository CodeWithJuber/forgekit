// Fixed, independently authored test workspaces. See handoffs.md for the annotation policy.
// Local references are a session letter followed by a one-based turn number.
const one = (ref, quote) => [[[ref, quote]]];
const all = (...anchors) => [anchors];
const either = (...anchors) => anchors.map((anchor) => [anchor]);

const cases = [
  {
    id: "atlas",
    sessions: [
      [
        [
          "Nora",
          "The atlas is too wide for the desk upstairs. Can we reserve a table for the map clinic?",
        ],
        [
          "Ish",
          "I've booked the bay window table for the atlas clinic. That's what I put in the volunteers' first email.",
        ],
        [
          "May",
          "Can we keep the little reading lamps? The overhead bulbs reflect off the sleeves.",
        ],
        ["Nora", "Sure. The book sale still gets the long folding table in the foyer."],
        ["Ish", "The blue trolley squeaks but the wheels lock. I'll bring the wedges too."],
        ["May", "Don't send visitors to the catalogue desk. They only handle library renewals."],
      ],
      [
        [
          "May",
          "The afternoon sun hits the bay window and I couldn't make out the pencil marks on the survey sheet.",
        ],
        [
          "Ish",
          "I've moved the atlas clinic to the bindery bench. The window table booking is cancelled.",
        ],
        [
          "Nora",
          "If a leaf is stuck, slide a cream slip inside the cover and leave the pages together.",
        ],
        [
          "May",
          "I wrote 'cream slips' on the supply list. Visitors can still sketch at the book sale.",
        ],
        ["Ish", "The shipment of glass weights is for the newspaper display in June."],
        ["Nora", "Only carry one volume on the trolley at a time. We have the whole morning."],
      ],
      [
        ["Nora", "The reading lamps are plugged in now. Nobody needs to bring a lamp from home."],
        [
          "May",
          "I still have the window sign from last year; I'll cover the arrow with a blank label.",
        ],
        ["Ish", "For the opening announcement, say the atlas clinic is at the bindery bench."],
        [
          "May",
          "The atlas case is 93 centimetres wide on the outside. I wrote it on the card for the movers.",
        ],
        ["Nora", "The pack list is in the green drawer. We need someone to take it to the clinic."],
        ["Ish", "Tessa has the key to the green drawer; I gave it to her at closing."],
      ],
    ],
    questions: [
      [
        "current",
        "Where should a visitor take an atlas when the clinic opens?",
        either(
          ["b2", "moved the atlas clinic to the bindery bench"],
          ["c3", "atlas clinic is at the bindery bench"],
        ),
        [["a2", "booked the bay window table for the atlas clinic"]],
      ],
      [
        "historical",
        "Which table did the first email tell volunteers had been booked for the clinic?",
        one("a2", "booked the bay window table for the atlas clinic"),
        [["b2", "moved the atlas clinic to the bindery bench"]],
      ],
      [
        "paraphrase",
        "If two sheets of a volume won't come apart, what should the helper do?",
        one("b3", "slide a cream slip inside the cover and leave the pages together"),
      ],
      [
        "multi-evidence",
        "An atlas arrives with two pages stuck together. How should we mark it, and how many volumes may we move per trolley trip?",
        all(
          ["b3", "slide a cream slip inside the cover and leave the pages together"],
          ["b6", "Only carry one volume on the trolley at a time"],
        ),
      ],
      [
        "misleading",
        "The glass weights sound handy for the atlas. What were they actually ordered for?",
        one("b5", "glass weights is for the newspaper display in June"),
      ],
      [
        "missing",
        "How many centimetres wide is the bindery bench?",
        [],
        [["c4", "atlas case is 93 centimetres wide"]],
      ],
      [
        "direct",
        "Where will people find the book sale's folding table?",
        one("a4", "book sale still gets the long folding table in the foyer"),
      ],
    ],
  },
  {
    id: "lantern",
    sessions: [
      [
        [
          "Pavel",
          "The captions are on pale yellow card now. Ink from the first set rubbed off on my hand.",
        ],
        ["Rae", "For the lantern walk we'll start by the stone pump, right after the bell."],
        ["Min", "The choir practices by the pump on Tuesdays. Saturday is clear."],
        [
          "Rae",
          "Kids carrying paper lights need an adult beside them. They don't need their own ticket.",
        ],
        ["Pavel", "The band wants to leave a music stand in the old toll room."],
      ],
      [
        [
          "Min",
          "There's scaffolding right up to the pump wall. Even a small group would block the lane.",
        ],
        [
          "Rae",
          "New gathering point for the lantern walk is the orchard gate. Please paste over the pump on the flyers.",
        ],
        ["Pavel", "The brass trio can still meet beside the pump. There are only three of them."],
        [
          "Min",
          "Dark stretch just beyond the gate; I'll stash the spare lamps under the cider counter.",
        ],
        [
          "Pavel",
          "The sound cart comes back to me. Put the tiny bells in a stocking so they don't ring in the van.",
        ],
        ["Rae", "I can hear the bell from the orchard. Nobody needs to record it."],
      ],
      [
        ["Pavel", "Is the gatekeeper expecting us to pay for the whole orchard?"],
        ["Rae", "The walk has permission for the path only. Keep everyone off the planted rows."],
        ["Min", "Orchard gate sign is up. I've left two chalk arrows at the tricky corner."],
        ["Pavel", "In case a light goes out on the way, Jo has the cider counter key."],
        [
          "Rae",
          "It took me eighteen minutes to hang the chalk arrows on my own. I went back for my coat halfway through.",
        ],
        ["Min", "I'll collect the chalk after the last group and put the rope across again."],
      ],
    ],
    questions: [
      [
        "current",
        "Where does a family join the lantern walkers after the construction change?",
        one("b2", "gathering point for the lantern walk is the orchard gate"),
        [["a2", "we'll start by the stone pump"]],
      ],
      [
        "historical",
        "Where had the walk been due to start before anybody saw the scaffolding?",
        one("a2", "we'll start by the stone pump"),
        [["b2", "gathering point for the lantern walk is the orchard gate"]],
      ],
      [
        "paraphrase",
        "May a child carry a paper light alone, and must the family buy a separate admission for them?",
        one("a4", "need an adult beside them. They don't need their own ticket"),
      ],
      [
        "multi-evidence",
        "One lantern goes dark. Where is the reserve supply and who can open it?",
        all(["b4", "spare lamps under the cider counter"], ["c4", "Jo has the cider counter key"]),
      ],
      [
        "misleading",
        "I thought everyone had been moved from the pump. Which performers can still meet there?",
        one("b3", "brass trio can still meet beside the pump"),
      ],
      [
        "missing",
        "How many minutes is the orchard route for families walking with children?",
        [],
        [["c5", "eighteen minutes to hang the chalk arrows"]],
      ],
      [
        "direct",
        "Which part of the orchard are walkers permitted to use?",
        one("c2", "permission for the path only"),
      ],
    ],
  },
  {
    id: "oral-history",
    sessions: [
      [
        [
          "Dina",
          "The crossing-keeper's interview is on two tiny reels. The second one starts with a long silence.",
        ],
        ["Ari", "I'll label the public extract 'The Last Whistle' for the listening booth."],
        [
          "Dina",
          "Living-room sounds start about a minute in. Please keep them; you can hear where the table was.",
        ],
        ["Bea", "The niece sent a photograph of the cabin, but it belongs to the railway club."],
        ["Ari", "Draft booth card uses large type so it can be read without leaning forward."],
      ],
      [
        [
          "Bea",
          "The family asked for the keeper's wording. The public extract should be called 'Before the Gates Rose'. Please retire the whistle title.",
        ],
        [
          "Dina",
          "The title of the full tape stays 'Night Shift at Vale'. That's how the accession book lists it.",
        ],
        [
          "Ari",
          "The signed release covers the listening booth only. No website or broadcast rights came with it.",
        ],
        [
          "Bea",
          "I'll put the signed paper in the grey deed box. The photo is still with the club.",
        ],
        [
          "Dina",
          "In the hearing test, the bench near the doorway was too loud. I'll turn the left channel down.",
        ],
        [
          "Ari",
          "A loose hinge is clicking before the first words. It belongs to the booth, not the old tape.",
        ],
      ],
      [
        [
          "Ari",
          "The booth headphones are back. Could somebody bring the physical release to the opening?",
        ],
        ["Dina", "The grey deed box is in the registrar's cupboard under the stairs."],
        ["Bea", "The keeper was born in 1926. The niece found that on a school registration card."],
        ["Dina", "The correction came from the keeper's family, not from the railway club."],
        ["Ari", "Public card now reads 'Before the Gates Rose'. Old lettering went in the bin."],
        ["Bea", "I'll thank the club for loaning us a stand even if the photo never comes."],
      ],
    ],
    questions: [
      [
        "current",
        "Which title should be printed on the card for the short public recording?",
        either(
          ["b1", "public extract should be called 'Before the Gates Rose'"],
          ["c5", "Public card now reads 'Before the Gates Rose'"],
        ),
        [["a2", "label the public extract 'The Last Whistle'"]],
      ],
      [
        "historical",
        "What did Ari first propose calling the booth extract?",
        one("a2", "label the public extract 'The Last Whistle'"),
        [["c5", "Public card now reads 'Before the Gates Rose'"]],
      ],
      [
        "paraphrase",
        "Could a radio station play this audio under the permission the archive already holds?",
        one(
          "b3",
          "signed release covers the listening booth only. No website or broadcast rights came with it",
        ),
      ],
      [
        "multi-evidence",
        "I need the original permission form. What container holds it, and where is that container kept?",
        all(
          ["b4", "signed paper in the grey deed box"],
          ["c2", "grey deed box is in the registrar's cupboard under the stairs"],
        ),
      ],
      [
        "misleading",
        "Has the family renamed the complete tape too? What name stays in the accession book?",
        one("b2", "title of the full tape stays 'Night Shift at Vale'"),
        [["b1", "public extract should be called 'Before the Gates Rose'"]],
      ],
      [
        "missing",
        "In what year was the interviewer born?",
        [],
        [["c3", "keeper was born in 1926"]],
      ],
      [
        "direct",
        "What made the click before the first spoken words?",
        one("b6", "loose hinge is clicking before the first words. It belongs to the booth"),
      ],
    ],
  },
  {
    id: "relay",
    sessions: [
      [
        [
          "Cal",
          "I'm sorting the relay gear bags. The numbers on the borrowed bibs don't match the box lids.",
        ],
        [
          "Pia",
          "First transport sheet has runners collecting bags from Pier Four after the finish.",
        ],
        [
          "Len",
          "Water for the officials will be under the timing tent; it's separate from the runners' crates.",
        ],
        [
          "Pia",
          "Could we have somewhere dry to hang coats? Last year it rained before anyone even started.",
        ],
        ["Cal", "Use a loose loop when tying the ribbons. The satin cuts into the brown paper."],
        ["Len", "The old ferry bell stays on its bracket. We can clap the teams in."],
      ],
      [
        [
          "Pia",
          "Harbour master says Pier Four is a working pier on Sunday. Bag collection moves to the net loft.",
        ],
        ["Len", "For the photographers, Pier Four is still the landmark on their walking map."],
        ["Cal", "The exception is unclaimed bags: those go to the rowing office after dusk."],
        [
          "Pia",
          "Each missing-property form gets clipped to the bag handle. A loose sheet is too easy to lose.",
        ],
        [
          "Len",
          "The ferry crew are lending us four hooks for wet coats. Painting them looks like too much trouble.",
        ],
        [
          "Cal",
          "A spelling mistake on a bib is okay for the fun leg; don't replace someone's number over it.",
        ],
      ],
      [
        [
          "Len",
          "I found a yellow whistle in my pocket from last season. Someone can use it for the kids' race.",
        ],
        [
          "Pia",
          "The duty manager needs a call ahead at dusk. Ask Nabil to keep it open for unclaimed bags.",
        ],
        ["Cal", "Yes, net loft for normal collection; the rowing office gets only what's left."],
        ["Len", "Timing tent has a new roof. The waterside path is passable with a handcart."],
        [
          "Pia",
          "No estimate from the ferry crew on how many bags the hooks will hold. Coats are a different matter.",
        ],
      ],
    ],
    questions: [
      [
        "current",
        "I'm meeting my runner at the finish. Where do they collect their gear normally?",
        either(
          ["b1", "Bag collection moves to the net loft"],
          ["c3", "net loft for normal collection"],
        ),
        [["a2", "collecting bags from Pier Four"]],
      ],
      [
        "historical",
        "Which collection location was on the first transport sheet?",
        one("a2", "collecting bags from Pier Four"),
        [["b1", "Bag collection moves to the net loft"]],
      ],
      [
        "paraphrase",
        "How can a helper make sure the property paperwork doesn't get separated from the gear?",
        one("b4", "missing-property form gets clipped to the bag handle"),
      ],
      [
        "multi-evidence",
        "At the end of the day, where are the leftover bags sent and whom should we ask to keep that place open?",
        all(
          ["b3", "unclaimed bags: those go to the rowing office after dusk"],
          ["c2", "Ask Nabil to keep it open for unclaimed bags"],
        ),
      ],
      [
        "misleading",
        "Whose directions still mention Pier Four now that finishers have a new collection point?",
        one("b2", "For the photographers, Pier Four is still the landmark"),
      ],
      ["missing", "What is the maximum bag load for the hooks on loan from the ferry crew?", []],
      [
        "direct",
        "Where did the team put the water reserved for the officials?",
        one("a3", "Water for the officials will be under the timing tent"),
      ],
    ],
  },
  {
    id: "jacket",
    sessions: [
      [
        [
          "Sol",
          "The paperback jacket has to sit alongside the hardback without looking like exactly the same edition.",
        ],
        [
          "Ivy",
          "First pass: put the river drawing on the paperback front. Use the chimney for the endpaper.",
        ],
        [
          "Moe",
          "The artist signs only in pencil. Let her see the trimmed sample before she signs the run.",
        ],
        [
          "Sol",
          "Retail wants the price field left blank on its proof. They do their own currency stickers.",
        ],
        ["Ivy", "The linen dummy is for the hardback; don't use it for a paperback measurement."],
      ],
      [
        [
          "Moe",
          "River line is disappearing against the pale paper. Try the tighter crop of the footbridge.",
        ],
        [
          "Ivy",
          "Artist has approved the footbridge crop for the paperback front. Take the river drawing off that file.",
        ],
        [
          "Sol",
          "For the launch postcard only, keep the river drawing. It prints well at the smaller size.",
        ],
        ["Moe", "Two colour passes on the postcard. The cover only needs one."],
        [
          "Ivy",
          "Fold marks belong on the acetate sheet. The file we send for the jacket art should be clean.",
        ],
        ["Sol", "I've put the signed colour proof in an envelope marked 'sea glass'."],
      ],
      [
        ["Sol", "Shop wants a shot without our hands in the picture. I'll take it this afternoon."],
        ["Moe", "The sea glass envelope is on the top shelf of the flat file, behind the tube."],
        [
          "Ivy",
          "Paperback file is at the press. The postcard still hasn't gone, so there is time to fix the address.",
        ],
        [
          "Moe",
          "The bookseller asked what the final retail price will be. I don't have that figure.",
        ],
        ["Sol", "When the jacket is wrapped, leave a finger's width of slack at the spine."],
      ],
    ],
    questions: [
      [
        "current",
        "Which piece of art made the final paperback front cover?",
        one("b2", "approved the footbridge crop for the paperback front"),
        [["a2", "put the river drawing on the paperback front"]],
      ],
      [
        "historical",
        "Before the press test, what was Ivy's first proposed paperback cover image?",
        one("a2", "put the river drawing on the paperback front"),
        [["b2", "approved the footbridge crop for the paperback front"]],
      ],
      [
        "paraphrase",
        "Which sample did the artist want to examine before autographing the copies?",
        one("a3", "Let her see the trimmed sample before she signs the run"),
      ],
      [
        "multi-evidence",
        "Which artwork do we still print on the launch postcard, and how many colour passes will that postcard need?",
        all(
          ["b3", "launch postcard only, keep the river drawing"],
          ["b4", "Two colour passes on the postcard"],
        ),
      ],
      [
        "misleading",
        "I remember the river picture was kept. On which printed item did it survive the cover change?",
        one("b3", "launch postcard only, keep the river drawing"),
      ],
      ["missing", "What price did the bookseller finally settle on for the paperback?", []],
      [
        "direct",
        "Where should the designer draw the fold marks?",
        one("b5", "Fold marks belong on the acetate sheet"),
      ],
    ],
  },
  {
    id: "chalk",
    sessions: [
      [
        [
          "Ada",
          "We need something visible from the back of the rehearsal room when the dancers cross.",
        ],
        ["Kes", "I marked the entry cue as two claps. That's what the first rehearsal sheet says."],
        [
          "Ben",
          "The stage manager has a torch with a cracked red filter. It works if you hold it still.",
        ],
        ["Ada", "Shoes on for the opening. The boards in the middle snag bare socks."],
        ["Ben", "The step ladder is for focusing the lights and goes back to stores tonight."],
        [
          "Kes",
          "Chalk the diagonal while the room is empty. There's no time to measure once the cast arrives.",
        ],
      ],
      [
        ["Ben", "Nobody heard the claps over the drum in the last run."],
        [
          "Ada",
          "For the crossing entrance, use one sweep of the torch along the floor. That replaces the claps.",
        ],
        ["Kes", "Two claps stay in the warm-up game only. The children expect them there."],
        [
          "Ben",
          "If the drum wobbles, wedge the short leg with a folded program. Don't lift the whole thing.",
        ],
        [
          "Kes",
          "The chalk we use on black boards is in the silver biscuit tin, separate from the paint.",
        ],
      ],
      [
        [
          "Ada",
          "House staff are holding eight comp tickets for the local dance teachers. I'll put their names on the door list.",
        ],
        [
          "Ben",
          "I left the silver biscuit tin by the upright piano so the cleaner wouldn't move it.",
        ],
        [
          "Kes",
          "Only the floor-level light is visible to the dancers at the back. They couldn't see my hand in the air.",
        ],
        [
          "Ada",
          "Remember to rub out the diagonal after the evening show. There is a lecture in there tomorrow.",
        ],
        ["Ben", "The lecture crew will put the chairs back, not us."],
      ],
    ],
    questions: [
      [
        "current",
        "What signal brings the dancers in for the crossing now?",
        one("b2", "use one sweep of the torch along the floor"),
        [["a2", "marked the entry cue as two claps"]],
      ],
      [
        "historical",
        "How did the original rehearsal sheet say to cue the entrance?",
        one("a2", "marked the entry cue as two claps"),
        [["b2", "use one sweep of the torch along the floor"]],
      ],
      [
        "paraphrase",
        "How should a stagehand steady the unbalanced percussion instrument?",
        one("b4", "wedge the short leg with a folded program"),
      ],
      [
        "multi-evidence",
        "I have to redraw the diagonal before the next show. Which container has the correct chalk and where was it left?",
        all(
          ["b5", "chalk we use on black boards is in the silver biscuit tin"],
          ["c2", "silver biscuit tin by the upright piano"],
        ),
      ],
      [
        "misleading",
        "Where in the dancers' routine can I still expect to hear the pair of claps?",
        one("b3", "Two claps stay in the warm-up game only"),
      ],
      [
        "missing",
        "How many complimentary tickets is each understudy getting?",
        [],
        [["c1", "eight comp tickets for the local dance teachers"]],
      ],
      [
        "direct",
        "Who will restore the seating layout for the next day's lecture?",
        one("c5", "lecture crew will put the chairs back"),
      ],
    ],
  },
  {
    id: "fleece",
    sessions: [
      [
        [
          "Mika",
          "I'm winding the sample yarn for the weaving class. The large cones are too awkward to pass around.",
        ],
        [
          "Benji",
          "Class notes say to start the sampler with rust wool. I can make a ball for each bench.",
        ],
        [
          "Eve",
          "Steel-blue yarn is reserved for the main wall hanging. That's the commission with the fixed palette.",
        ],
        ["Mika", "The children will be practising on cardboard frames. They can take those home."],
        [
          "Benji",
          "Take a photo before snipping the sample off the frame. Shapes shrink when the tension releases.",
        ],
      ],
      [
        ["Mika", "Dye from the rust wool came off on my fingers during the wash test."],
        [
          "Eve",
          "Use undyed cream for the sampler's first row. I pulled the rust balls off the classroom trolley.",
        ],
        [
          "Benji",
          "Rust wool is fine for the colour wheel display behind glass. I'll keep those cones labelled.",
        ],
        [
          "Mika",
          "The yarn winder has a screw that keeps coming loose. Its small spanner lives in a tobacco tin.",
        ],
        [
          "Eve",
          "Use plain string to attach the name cards. Even undyed wool stretches too much for that.",
        ],
        [
          "Benji",
          "If a frame splits, swap in a spare. Don't let a child wind yarn around a sharp edge.",
        ],
      ],
      [
        [
          "Benji",
          "Commission is going on the north wall. The class samples can be clipped to the teaching board.",
        ],
        ["Eve", "The tobacco tin was rolling around. I put it in the sewing machine drawer."],
        [
          "Mika",
          "The client asked for another look at the signed design. Only the accounts team has the contract.",
        ],
        [
          "Benji",
          "Cream rows are already wound on six shuttles. I'll set out the rest when I get back.",
        ],
        ["Eve", "Save the empty cardboard cores. There's a puppet class next week."],
      ],
    ],
    questions: [
      [
        "current",
        "What goes into the first row of the teaching sampler after the wash test?",
        one("b2", "Use undyed cream for the sampler's first row"),
        [["a2", "start the sampler with rust wool"]],
      ],
      [
        "historical",
        "What did the class notes originally specify for the start of the sampler?",
        one("a2", "start the sampler with rust wool"),
        [["b2", "Use undyed cream for the sampler's first row"]],
      ],
      [
        "paraphrase",
        "Why photograph the student's work while it is still stretched out?",
        one("a5", "Shapes shrink when the tension releases"),
      ],
      [
        "multi-evidence",
        "Where should I look for the tool that tightens the yarn winder, including the little container?",
        all(
          ["b4", "Its small spanner lives in a tobacco tin"],
          ["c2", "tobacco tin was rolling around. I put it in the sewing machine drawer"],
        ),
      ],
      [
        "misleading",
        "Is the rust wool being discarded outright? Where can it still be used?",
        one("b3", "Rust wool is fine for the colour wheel display behind glass"),
      ],
      ["missing", "What insurance value did the client put on the commissioned wall hanging?", []],
      [
        "direct",
        "What material is suitable for attaching the name cards?",
        one("b5", "Use plain string to attach the name cards"),
      ],
    ],
  },
  {
    id: "carafe",
    sessions: [
      [
        [
          "Farah",
          "I have the tasting cards on recycled stock. A large tick fits in each little square.",
        ],
        [
          "Oren",
          "Flight sheet for the judges has quince first, followed by sour cherry. We printed it yesterday.",
        ],
        ["Pip", "The picnic stall starts with plain apple whatever the judges are sampling."],
        [
          "Farah",
          "Red pencils smear when the card gets wet. I can put small black pencils in every jug.",
        ],
        ["Oren", "Bottles empty faster than we thought; save one sealed sample of each batch."],
      ],
      [
        [
          "Pip",
          "One crate of quince has a damaged neck. I don't want it opened until the producer has seen it.",
        ],
        [
          "Oren",
          "Change the judges' first pour to elderflower. Sour cherry stays second. Cover the old first line on the flight sheet.",
        ],
        ["Farah", "The quince can still be photographed sealed for the producer's catalogue."],
        [
          "Pip",
          "Used tasting cards go into the brown dispatch pouch. No one should total the ticks at the stall.",
        ],
        ["Farah", "Rinse jugs in plain water between pours. Soap smell wrecked the last trial."],
        [
          "Oren",
          "The postcard on each table is for the picnic stall. It doesn't list the judges' flight.",
        ],
      ],
      [
        [
          "Oren",
          "Producer is collecting the sealed crate this evening. The picnic crew broke three apple bottles unloading their own van.",
        ],
        ["Pip", "On closing, hand the brown dispatch pouch to Noor from the hall office."],
        [
          "Farah",
          "Sample fridge in the corridor is running again. Use the lower shelf so things don't fall out.",
        ],
        ["Oren", "Judges asked for a quiet table. I've kept them away from the raffle."],
        [
          "Pip",
          "Nobody gets the totals until all the cards are in. Last year's early number kept being quoted as final.",
        ],
      ],
    ],
    questions: [
      [
        "current",
        "After the damaged shipment, which drink are judges served first?",
        one("b2", "Change the judges' first pour to elderflower"),
        [["a2", "judges has quince first"]],
      ],
      [
        "historical",
        "Which two drinks, in order, appeared on yesterday's printed flight sheet?",
        one("a2", "quince first, followed by sour cherry"),
        [["b2", "judges' first pour to elderflower. Sour cherry stays second"]],
      ],
      [
        "paraphrase",
        "How should someone clean the pitchers without affecting the aroma of the next drink?",
        one("b5", "Rinse jugs in plain water between pours"),
      ],
      [
        "multi-evidence",
        "Where do the completed scoresheets go and who receives them at closing?",
        all(
          ["b4", "Used tasting cards go into the brown dispatch pouch"],
          ["c2", "hand the brown dispatch pouch to Noor from the hall office"],
        ),
      ],
      [
        "misleading",
        "I saw apple at the top of a list. Which operation starts with apple?",
        one("a3", "picnic stall starts with plain apple"),
      ],
      [
        "missing",
        "How many quince bottles had broken in transit?",
        [],
        [["c1", "picnic crew broke three apple bottles"]],
      ],
      [
        "direct",
        "What can the producer do with the sealed quince for the catalogue?",
        one("b3", "quince can still be photographed sealed for the producer's catalogue"),
      ],
    ],
  },
  {
    id: "tidebook",
    sessions: [
      [
        [
          "Anik",
          "Our shore notebook is nearly full. I tucked a blank pad inside the oilskin case.",
        ],
        [
          "Em",
          "Survey plan puts the dawn count on East Spit. The ferry shelter is the afternoon stop.",
        ],
        [
          "Lee",
          "The black stones look like birds from the path. Wait for a head to move before counting.",
        ],
        ["Anik", "One pencil per pair is enough if the watchers keep their feet dry."],
        [
          "Em",
          "The harbour trust would like a copy of the sketch. They haven't asked for the count sheets.",
        ],
      ],
      [
        ["Lee", "Tide has cut through the spit. Crossing with the notebook would be a gamble."],
        [
          "Em",
          "Tomorrow's dawn count is from the lime kiln steps instead. Cross East Spit off the dawn plan.",
        ],
        [
          "Anik",
          "The map key still needs a label for East Spit; its name stays on the printed map.",
        ],
        [
          "Lee",
          "If a bird leaves the plot and comes back, put a ring around its first tally. Don't add a second mark.",
        ],
        ["Em", "The little distance card is folded into the flap of the oilskin case."],
        [
          "Anik",
          "There's a pencil stub caught in the stitching. I'll pick it out before it damages the paper.",
        ],
      ],
      [
        [
          "Lee",
          "I passed the oilskin case to Hana before boarding the bus. She'll be there before first light.",
        ],
        [
          "Anik",
          "Rangers asked what the wind speed was during yesterday's count. Our vane only records direction.",
        ],
        ["Em", "I've got the spare pad. If it gets damp, hang the sheets by their corners."],
        ["Lee", "Lunch on the steps is fine provided we pack out the wrappings."],
        [
          "Anik",
          "No need for waders when you're working from the new spot. Wear something with grip.",
        ],
      ],
    ],
    questions: [
      [
        "current",
        "Where should the observers stand at first light after the tide cut through?",
        one("b2", "dawn count is from the lime kiln steps instead"),
        [["a2", "dawn count on East Spit"]],
      ],
      [
        "historical",
        "Which site did the survey plan originally assign to the morning observers?",
        one("a2", "dawn count on East Spit"),
        [["b2", "dawn count is from the lime kiln steps"]],
      ],
      [
        "paraphrase",
        "A watcher spots the same returning bird. What notation prevents double counting?",
        one("b4", "put a ring around its first tally. Don't add a second mark"),
      ],
      [
        "multi-evidence",
        "How do the observers avoid tallying a stone as a bird and tallying the same real bird twice?",
        all(
          ["a3", "Wait for a head to move before counting"],
          ["b4", "put a ring around its first tally. Don't add a second mark"],
        ),
      ],
      [
        "misleading",
        "If East Spit has been struck off the dawn plan, where is its name being kept?",
        one("b3", "its name stays on the printed map"),
      ],
      ["missing", "How fast was the wind during the previous day's bird count?", []],
      [
        "direct",
        "What part of the survey paperwork did the harbour trust ask to copy?",
        one("a5", "harbour trust would like a copy of the sketch"),
      ],
    ],
  },
  {
    id: "wallclock",
    sessions: [
      [
        [
          "Fran",
          "The depot clock is heavier than it looks. I can hold the base while someone reads the labels.",
        ],
        [
          "Ted",
          "Draft label says the clock arrived as a gift from the signalmen. That's the story I heard on the tour.",
        ],
        [
          "Uma",
          "The little carriage clock on the shelf is definitely a gift from the station staff. We have the card.",
        ],
        [
          "Fran",
          "Visitors can listen to the old bell sample while the depot clock is being fitted.",
        ],
        [
          "Uma",
          "The depot clock's centre screw is brass. The dark screws in the saucer belong to the mounting plate.",
        ],
      ],
      [
        [
          "Uma",
          "Found the depot invoice. The depot clock was bought at the Orley sale; please change the public label.",
        ],
        [
          "Ted",
          "I've crossed out the gift story in the label draft. The carriage clock record can stay as it was.",
        ],
        [
          "Fran",
          "To keep the glass from rattling, use a strip of felt along the rim. The mechanism doesn't need oil.",
        ],
        ["Uma", "The sale invoice goes in the zigzag folder. Don't pin it to the mount."],
        ["Ted", "The carrier's docket was with it. It doesn't give us a maker or serial number."],
      ],
      [
        ["Ted", "Zigzag folder is filed in the east cabinet, third drawer down."],
        [
          "Fran",
          "The small hands are in a saucer. Best keep the saucer inside the vitrine until the fitter is ready.",
        ],
        [
          "Uma",
          "A visitor wants to know which workshop built the depot clock. The dial has no name and our paperwork doesn't name one.",
        ],
        [
          "Ted",
          "Final label is on the mount. If a tour guide asks, point them to the invoice rather than someone's recollection.",
        ],
        [
          "Fran",
          "The sampled bell is from the old station yard. It was recorded on a Sunday so the traffic wouldn't drown it out.",
        ],
      ],
    ],
    questions: [
      [
        "current",
        "What acquisition story should the depot clock's new public label give?",
        one("b1", "depot clock was bought at the Orley sale"),
        [["a2", "clock arrived as a gift from the signalmen"]],
      ],
      [
        "historical",
        "What did the tour story claim about how the depot clock arrived before the invoice turned up?",
        one("a2", "clock arrived as a gift from the signalmen"),
        [["b1", "depot clock was bought at the Orley sale"]],
      ],
      [
        "paraphrase",
        "What should the fitter add to stop the crystal making a noise?",
        one("b3", "use a strip of felt along the rim"),
      ],
      [
        "multi-evidence",
        "I want to inspect the document that settled the clock's provenance. Which folder and drawer should I open?",
        all(
          ["b4", "sale invoice goes in the zigzag folder"],
          ["c1", "Zigzag folder is filed in the east cabinet, third drawer down"],
        ),
      ],
      [
        "misleading",
        "The staff donation rings a bell. Which other timepiece really did arrive as a gift?",
        one("a3", "little carriage clock on the shelf is definitely a gift from the station staff"),
        [["a2", "clock arrived as a gift from the signalmen"]],
      ],
      ["missing", "Which workshop built the unmarked depot clock?", []],
      [
        "direct",
        "Why was the station bell sample recorded on a Sunday?",
        one("c5", "recorded on a Sunday so the traffic wouldn't drown it out"),
      ],
    ],
  },
];

function readAnchor(workspace, [local, quote]) {
  const match = /^([a-c])([1-9]\d*)$/.exec(local);
  if (!match) throw new Error(`Invalid handoff reference ${local}`);
  return { session: `${workspace}-${match[1]}`, turn: Number(match[2]), quote };
}

export function buildHandoffs() {
  return cases.map(({ id, sessions, questions }) => {
    const workspace = `handoffs-${id}`;
    const anchor = (item) => readAnchor(workspace, item);
    return {
      id: workspace,
      split: "test",
      sessions: sessions.map((turns, i) => ({
        id: `${workspace}-${"abc"[i]}`,
        turns: turns.map(([speaker, text], j) => ({ turn: j + 1, speaker, text })),
      })),
      questions: questions.map(([kind, query, gold, hazards = []], i) => ({
        id: `${workspace}-q${i + 1}`,
        kind,
        query,
        gold: gold.map((set) => set.map(anchor)),
        hazards: hazards.map(anchor),
      })),
    };
  });
}
