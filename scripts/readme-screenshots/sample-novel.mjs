// An original sample novel, "The Salt Archive", used only for the README screenshots.

const ANSWERS = {
  story_seed: "A harbour town where the sea gives back what it took, and the woman whose job is to decide what gets returned.",
  story_identity: "When the tide returns a letter in her own handwriting, dated thirty years from now, Mara Quill, the last archivist of a sinking harbour town, must find out what she will one day do, and whether she can stop it, before the town votes to abandon the shore.",
  dramatic_interest: "A mystery turned inside out: Mara is investigating a crime she has not committed yet. Every choice she makes is weighed against the person the letter says she becomes.",
  creative_intent: "Readers should close the book with the ache of a place worth saving, and the feeling that keeping a record is a moral act. Quiet, salt-stung, hopeful at the end.",
  target_audience: "Adult readers of literary mysteries with a light touch of the impossible. One volume, about 90,000 words.",
  genre: "Literary mystery with one impossible rule. Kept: fair clues and a reveal that recasts earlier scenes. Bent: the detective and the suspect are the same person.",
  reading_experience: "Each chapter brings one object back from the sea and one truth about Mara. A slow, atmospheric opening tightens into a race against the vote.",
  tone_atmosphere: "Melancholy but warm, with dry humour in the town's gossip. It darkens through the middle and lifts in the last act.",
  narrative_voice: "Close third person on Mara, past tense. Short archive entries between chapters, written in her clipped catalogue style.",
  point_of_view: "Mara only. The reader learns what she finds, except through the archive entries, which notice things she has not.",
  core_theme: "Is a record of the past a duty to the dead, or a weight on the living?",
  protagonist: "Mara Quill, 34, the town archivist. Wants to keep every memory the sea returns. Needs to let some of them go. Flaw: she trusts documents more than people.",
  character_change: "From keeper to giver. She starts by guarding every object the tide returns and ends by handing the archive to the town, choosing people over records.",
  antagonist: "Councillor Edwin Hale, who wants Saltmere moved inland and the archive sealed. He is right about the danger and wrong about what is worth carrying.",
  cast_relationships: "Jonah, the ferryman who reads the tides and half loves Mara. Ilse, her sister, who left for the city and is coming back for the vote. Pell, a boy who finds things on the shore before Mara does.",
  world_system: "Saltmere, an invented harbour town on a northern coast. At spring tide, half its streets are under water.",
  speculative_rules: "The tide returns only objects that someone in town still remembers. Forgotten things stay lost. Nothing living ever comes back.",
  central_conflict: "Mara against the vote to abandon Saltmere, and against the woman the letter describes. Can she save the town's memory without becoming the person who wrote that letter?",
  inciting_pressure: "The letter washes up the same week Hale schedules the vote.",
  subplots: "Jonah's drowned twin, whose belongings the tide never returns. Ilse's reason for leaving, which Mara filed away years ago and never read.",
};

const SETTLED = ["story_seed", "story_identity", "dramatic_interest", "genre", "point_of_view", "protagonist", "world_system", "target_audience"];
const NEEDS_WORK = ["cast_relationships", "inciting_pressure", "subplots"];

// Newest first, as the inbox stores them.
const IDEAS = [
  { id: "idea-7", text: "Open on spring tide: the whole town on the shore at dawn, counting what came back.", category: "Scene", fate: "open" },
  { id: "idea-6", text: "The letter's paper comes from a mill that hasn't been built yet.", category: "Plot", fate: "open" },
  { id: "idea-5", text: "A lighthouse that only lights when someone in town is lying.", category: "World", fate: "another_work" },
  { id: "idea-4", text: "Jonah had a twin who drowned, and the tide has never returned a single thing of his.", category: "Character", fate: "subplot" },
  { id: "idea-3", text: "Archive entries between chapters, written like catalogue cards.", category: "Tone & style", fate: "used", question_id: "narrative_voice" },
  { id: "idea-2", text: "Ilse sends postcards that arrive after she does.", category: "Character", fate: "adapted", question_id: "cast_relationships" },
  { id: "idea-1", text: "What if the sea is keeping score?", category: "Unsorted", fate: "removed" },
];

const COMPARISONS = {
  point_of_view: {
    gains: "Keeps the mystery tight: we only know what Mara finds.",
    costs: "Hale's side stays offstage until the vote.",
    alternatives: [
      {
        id: "alt-1",
        text: "Alternate chapters between Mara and Councillor Hale.",
        gains: "Makes the opposition human and doubles the tension around the vote.",
        costs: "Gives too much away and weakens the letter mystery.",
      },
      {
        id: "alt-2",
        text: "First person, Mara, written as if the archive itself were speaking.",
        gains: "Intimate: the voice becomes the record.",
        costs: "Hard to keep secrets from the reader.",
      },
    ],
  },
};

/** The writer's judgments of three consistency checks; their fingerprints are computed in the page. */
export const JUDGMENTS = {
  theme_and_change: { status: "consistent", note: "Her change from keeper to giver is the theme's answer." },
  want_and_opposition: { status: "consistent", note: "" },
  pressure_and_conflict: { status: "tension", note: "The letter and the vote arrive together. Does the vote need its own earlier trigger?" },
};

/**
 * The sample as a project document. `questions` is web/questions.json (for each
 * question's default planning status); `omit` leaves answers out, so a screenshot
 * can show an open question.
 */
export function sampleProject({ questions, theme = "light", omit = [] }) {
  const levels = Object.fromEntries(questions.map((question) => [question.question_id, question.planning_level]));
  const answers = {};
  const questionStates = {};
  for (const [id, text] of Object.entries(ANSWERS)) {
    if (omit.includes(id)) continue;
    answers[id] = text;
    const certainty = SETTLED.includes(id) ? "settled" : NEEDS_WORK.includes(id) ? "needs_work" : "provisional";
    questionStates[id] = { planning_level: levels[id] || "important", certainty };
  }
  return {
    title: "The Salt Archive",
    answers,
    question_states: questionStates,
    ideas: IDEAS.map((idea) => ({ question_id: "", ...idea })),
    materials: [],
    comparisons: COMPARISONS,
    consistency: {},
    theme,
  };
}
