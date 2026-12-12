// Unit tests for web/planner-logic.js (pure functions used by the browser app).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";

const require = createRequire(import.meta.url);
const Logic = require("../../web/planner-logic.js");
const questions = JSON.parse(readFileSync(new URL("../../web/questions.json", import.meta.url), "utf8"));
const stages = JSON.parse(readFileSync(new URL("../../web/stages.json", import.meta.url), "utf8"));
const blueprint = JSON.parse(readFileSync(new URL("../../web/blueprint.json", import.meta.url), "utf8"));
const essential = questions.filter((question) => question.required);

test("progress counts settled essential decisions", () => {
  const empty = Logic.progress(questions, {}, {});
  assert.equal(empty.total, essential.length);
  assert.equal(empty.percent, 0);

  const [first] = essential;
  const answers = { [first.question_id]: "An answer" };
  const states = { [first.question_id]: { planning_level: "essential", certainty: "settled" } };
  const one = Logic.progress(questions, answers, states);
  assert.equal(one.settled, 1);
  assert.equal(one.percent, Math.round(100 / essential.length));

  // Settled requires an answer unless the decision is intentionally unknown.
  assert.equal(Logic.progress(questions, {}, states).settled, 0);
});

test("downgrading or deferring an essential question removes it from the target", () => {
  // Regression: a deferred essential question stayed in the denominator forever,
  // so 100% was unreachable.
  const [first, second] = essential;
  const states = {
    [first.question_id]: { planning_level: "deferred", certainty: "needs_work" },
    [second.question_id]: { planning_level: "optional", certainty: "needs_work" },
  };
  assert.equal(Logic.progress(questions, {}, states).total, essential.length - 2);
});

test("an essential question kept intentionally unknown counts once confirmed", () => {
  const [first] = essential;
  const states = { [first.question_id]: { planning_level: "intentionally_unknown", certainty: "settled" } };
  const result = Logic.progress(questions, {}, states);
  assert.equal(result.total, essential.length);
  assert.equal(result.settled, 1);
});

test("a stage is complete when all of its counted decisions are settled", () => {
  const stageQuestions = questions.filter((question) => question.section === stages[0].title);
  const answers = {};
  const states = {};
  stageQuestions.filter((question) => question.required).forEach((question) => {
    answers[question.question_id] = "Answer";
    states[question.question_id] = { planning_level: "essential", certainty: "settled" };
  });
  assert.equal(Logic.stageComplete(stageQuestions, answers, states), true);
  assert.equal(Logic.stageComplete(stageQuestions, {}, {}), false);
});

test("open decisions include unresolved essentials, unsettled answers, and deferrals", () => {
  const [essentialQuestion] = essential;
  const optional = questions.find((question) => !question.required);
  assert.equal(Logic.isOpenDecision(essentialQuestion, {}, {}), true);
  assert.equal(Logic.isOpenDecision(optional, {}, {}), false);
  assert.equal(Logic.isOpenDecision(optional, { [optional.question_id]: "draft" }, {}), true);
  assert.equal(
    Logic.isOpenDecision(optional, { [optional.question_id]: "done" }, { [optional.question_id]: { planning_level: "optional", certainty: "settled" } }),
    false,
  );
  assert.equal(Logic.isOpenDecision(optional, {}, { [optional.question_id]: { planning_level: "deferred" } }), true);
  assert.equal(Logic.isOpenMaterial({ status: "imported" }), true);
  assert.equal(Logic.isOpenMaterial({ status: "approved" }), false);
});

test("splitText respects the limit, prefers paragraph breaks, and keeps surrogate pairs whole", () => {
  const paragraph = "word ".repeat(40).trim();
  const text = Array.from({ length: 30 }, () => paragraph).join("\n\n");
  const parts = Logic.splitText(text, 1000);
  assert.ok(parts.length > 1);
  assert.ok(parts.every((part) => part.length <= 1000));
  assert.ok(parts.every((part) => part.startsWith("word") && part.endsWith("word")));
  assert.equal(parts.join(" ").replace(/\s+/g, " "), text.replace(/\s+/g, " "));

  const emoji = "😀".repeat(1000); // 2000 UTF-16 code units, no break opportunities
  const emojiParts = Logic.splitText(emoji, 333);
  assert.ok(emojiParts.every((part) => part.length <= 333));
  assert.ok(emojiParts.every((part) => !/[\ud800-\udbff]$/.test(part) && !/^[\udc00-\udfff]/.test(part)));
  assert.equal(emojiParts.join(""), emoji);
});

test("validationError mirrors the server limits", () => {
  const project = Logic.emptyProject();
  assert.equal(Logic.validationError(project), null);
  assert.match(Logic.validationError({ ...project, title: "x".repeat(201) }), /at most 200/);
  assert.match(Logic.validationError({ ...project, answers: { story_seed: "x".repeat(100001) } }), /longer than 100,000/);
  assert.match(Logic.validationError({ ...project, ideas: [{ id: "a", text: " ", category: "Story" }] }), /empty/);
  assert.match(Logic.validationError({ ...project, materials: [{ id: "m", text: "x".repeat(100001) }] }), /at most 100,000/);
});

test("normalizeTitle and planningLabel", () => {
  assert.equal(Logic.normalizeTitle("  The   Quiet  Archive "), "The Quiet Archive");
  assert.equal(Logic.normalizeTitle("   "), "Untitled novel");
  assert.equal(Logic.planningLabel("intentionally_unknown"), "Intentionally Unknown");
  assert.equal(Logic.planningLabel("needs_work"), "Needs Work");
});

test("buildMarkdown arranges the plan as the fourteen-part master blueprint", () => {
  const markdown = Logic.buildMarkdown({ ...Logic.emptyProject(), answers: { story_identity: "One\nTwo" } }, questions, stages, blueprint);
  assert.ok(markdown.startsWith("# My Novel\n\n## Project Snapshot\n\n- Premise: One\n  Two\n"));
  assert.ok(markdown.includes("## 1. Novel identity and premise\n\n### Story seed\n\nNot yet answered.\n\n_Important · Needs Work_\n"));
  assert.ok(markdown.includes("### Story statement\n\nOne\nTwo\n\n_Essential · Needs Work_\n"));
  const headings = markdown.split("\n").filter((line) => /^## \d+\. /.test(line));
  assert.equal(headings.length, 14);
  assert.equal(headings[13], "## 14. Checklist of requirements before drafting");
  assert.ok(markdown.indexOf("## 14. Checklist") < markdown.indexOf("## Ready to Write Chapter One?"));
  assert.ok(markdown.endsWith("\n") && !markdown.endsWith("\n\n"));
});

test("signing in carries work into an empty account unchanged", () => {
  const account = { ...Logic.emptyProject(), revision: 3 };
  const guest = {
    ...Logic.emptyProject(),
    title: "The Lantern Archive",
    answers: { story_identity: "A keeper finds a letter." },
    question_states: { story_identity: { planning_level: "essential", certainty: "provisional" } },
    ideas: [{ id: "i1", text: "Lost letters", category: "Character" }],
    materials: [{ id: "m1", text: "Notes", category: "World", status: "imported", source: "notes.md" }],
    theme: "paper",
  };
  const { project, summary } = Logic.mergeProjects(account, guest, questions);
  assert.equal(project.title, "The Lantern Archive");
  assert.equal(project.answers.story_identity, "A keeper finds a letter.");
  assert.deepEqual(project.question_states.story_identity, { planning_level: "essential", certainty: "provisional" });
  assert.equal(project.ideas.length, 1);
  assert.equal(project.materials.length, 1);
  assert.equal(project.theme, "paper");
  assert.equal(project.revision, 3, "the account's revision is kept so the save is conflict-checked");
  assert.deepEqual(summary, {
    answersAdded: 1, answersKeptAsMaterial: 0, ideasAdded: 1, materialsAdded: 1, alternativesAdded: 0, titleUsed: true,
  });
});

test("merging never overwrites the account and never loses the browser's work", () => {
  const account = {
    ...Logic.emptyProject(),
    title: "Account Novel",
    answers: { story_identity: "The account's premise", genre: "Mystery" },
    ideas: [{ id: "same-id", text: "Account idea", category: "Story" }],
  };
  const guest = {
    ...Logic.emptyProject(),
    title: "Browser Novel",
    answers: { story_identity: "The browser's premise", genre: "Mystery", protagonist: "A keeper" },
    ideas: [{ id: "same-id", text: "Browser idea", category: "Story" }, { id: "x", text: "Account idea", category: "Story" }],
  };
  const { project, summary } = Logic.mergeProjects(account, guest, questions);
  assert.equal(project.title, "Account Novel");
  assert.equal(project.answers.story_identity, "The account's premise");
  assert.equal(project.answers.protagonist, "A keeper");
  const kept = project.materials.find((material) => material.text === "The browser's premise");
  assert.ok(kept, "the differing answer is preserved as material");
  assert.equal(kept.status, "tentative");
  assert.equal(kept.category, "Story");
  assert.match(kept.source, /^Answer written before signing in: What is happening in this story/);
  assert.deepEqual(project.ideas.map((idea) => idea.text).sort(), ["Account idea", "Browser idea"]);
  assert.equal(new Set(project.ideas.map((idea) => idea.id)).size, project.ideas.length, "ids stay unique");
  assert.equal(summary.answersKeptAsMaterial, 1);
  assert.equal(Logic.validationError(project), null);
});

test("merging the same work twice adds nothing the second time", () => {
  const account = { ...Logic.emptyProject(), answers: { story_identity: "Account" } };
  const guest = {
    ...Logic.emptyProject(),
    answers: { story_identity: "Browser", genre: "Mystery" },
    ideas: [{ id: "i", text: "Idea", category: "Plot" }],
    materials: [{ id: "m", text: "Material", category: "World", status: "imported", source: "a.md" }],
  };
  const once = Logic.mergeProjects(account, guest, questions).project;
  const twice = Logic.mergeProjects(once, guest, questions);
  assert.deepEqual(twice.project, once);
  assert.deepEqual(twice.summary, {
    answersAdded: 0, answersKeptAsMaterial: 0, ideasAdded: 0, materialsAdded: 0, alternativesAdded: 0, titleUsed: false,
  });
});

test("hasContent, nextStageIndex, and note categories", () => {
  assert.equal(Logic.hasContent(Logic.emptyProject()), false);
  assert.equal(Logic.hasContent({ ...Logic.emptyProject(), title: "Untitled novel" }), false);
  assert.equal(Logic.hasContent({ ...Logic.emptyProject(), title: "Named" }), true);
  assert.equal(Logic.hasContent({ ...Logic.emptyProject(), answers: { story_seed: "  " } }), false);
  assert.equal(Logic.hasContent({ ...Logic.emptyProject(), ideas: [{ id: "a", text: "x", category: "Story" }] }), true);

  assert.equal(Logic.nextStageIndex(stages, questions, {}, {}), 0);
  const stageA = questions.filter((question) => question.section === stages[0].title && question.required);
  const answers = Object.fromEntries(stageA.map((question) => [question.question_id, "Done"]));
  const states = Object.fromEntries(stageA.map((question) => [question.question_id, { planning_level: "essential", certainty: "settled" }]));
  assert.equal(Logic.nextStageIndex(stages, questions, answers, states), 1);

  assert.deepEqual(Logic.categoriesForStage("Stage E — Characters"), ["Character"]);
  assert.deepEqual(Logic.categoriesForStage("Stage G — Conflict & Plot"), ["Plot"]);
  assert.deepEqual(Logic.categoriesForStage("Stage J — Continuity & Readiness"), []);
  assert.equal(Logic.categoryForStage("Stage J — Continuity & Readiness"), "Unsorted");
});

test("the status help covers every planning level and decision state", () => {
  assert.deepEqual(Object.keys(Logic.PLANNING_LEVEL_HELP), [...Logic.PLANNING_LEVELS]);
  assert.deepEqual(Object.keys(Logic.CERTAINTY_HELP), [...Logic.CERTAINTIES]);
  assert.equal(Logic.PLANNING_LEVEL_HELP.essential, "Must be sufficiently resolved before writing can begin.");
});

// --- Unsaved drafts ----------------------------------------------------------

function draft(field, value, baseRevision) {
  return { key: `guest|${field}`, owner: "guest", field, value, baseRevision, updatedAt: 1 };
}

test("drafts typed on the stored revision are applied; drafts it already holds are discarded", () => {
  const [first, second] = questions;
  const project = {
    ...Logic.emptyProject(),
    title: "Stored title",
    revision: 4,
    answers: { [first.question_id]: "Saved answer", [second.question_id]: "Same as the draft" },
    question_states: { [first.question_id]: { planning_level: "essential", certainty: "settled" } },
    ideas: [{ id: "idea-1", text: "Saved idea", category: "Story" }],
  };
  const records = [
    draft(`answer:${first.question_id}`, "Typed after the last save", 4),
    draft(`answer:${second.question_id}`, "Same as the draft", 4),
    draft("title", "A newer title", 4),
    draft("idea:idea-1", "An edited idea", 4),
    draft("capture", "Left to the caller", 0),
  ];
  const outcome = Logic.reconcileDrafts(project, records, questions.map((question) => question.question_id));
  assert.deepEqual(outcome.applied.map((record) => record.field), [`answer:${first.question_id}`, "title", "idea:idea-1"]);
  assert.deepEqual(outcome.discard.map((record) => record.field), [`answer:${second.question_id}`]);
  assert.deepEqual(outcome.review, []);
  assert.equal(project.answers[first.question_id], "Typed after the last save");
  assert.equal(project.question_states[first.question_id].certainty, "provisional", "a changed answer is no longer settled");
  assert.equal(project.title, "A newer title");
  assert.equal(project.ideas[0].text, "An edited idea");
});

test("drafts that predate a newer save are returned for review, never applied over it", () => {
  const [first] = questions;
  const project = { ...Logic.emptyProject(), revision: 7, answers: { [first.question_id]: "Saved later elsewhere" } };
  const records = [
    draft(`answer:${first.question_id}`, "Typed before that save", 6),
    draft("answer:no_such_question", "An answer to a question that no longer exists", 7),
    draft("idea:deleted-idea", "Text of an idea deleted since", 7),
    draft("title", "   ", 7),
    draft(`answer:${first.question_id}x`, "", 7),
  ];
  const outcome = Logic.reconcileDrafts(project, records, new Set(questions.map((question) => question.question_id)));
  assert.equal(project.answers[first.question_id], "Saved later elsewhere");
  assert.deepEqual(outcome.applied, []);
  assert.deepEqual(outcome.review.map((record) => record.field), [
    `answer:${first.question_id}`, "answer:no_such_question", "idea:deleted-idea",
  ]);
  assert.deepEqual(outcome.discard.map((record) => record.field), ["title", `answer:${first.question_id}x`], "empty drafts hold nothing to keep");
});

test("a deleted answer is a draft too, and a brand-new project accepts drafts typed before its first save", () => {
  const [first] = questions;
  const cleared = { ...Logic.emptyProject(), revision: 2, answers: { [first.question_id]: "To be deleted" } };
  const outcome = Logic.reconcileDrafts(cleared, [draft(`answer:${first.question_id}`, "", 2)], [first.question_id]);
  assert.equal(outcome.applied.length, 1);
  assert.equal(cleared.answers[first.question_id], "");

  const fresh = Logic.emptyProject();
  const first_ = Logic.reconcileDrafts(fresh, [draft("title", "Named before the first save", 0)], []);
  assert.equal(first_.applied.length, 1);
  assert.equal(fresh.title, "Named before the first save");
  assert.equal(Logic.draftFieldValue(fresh, "idea:missing"), undefined);
  assert.equal(Logic.draftFieldValue(fresh, "answer:anything"), "");
});

// --- Sign-in links -------------------------------------------------------------

test("sign-in returns are read from the query or the fragment, and only for the expected address", () => {
  const app = "io.github.jonathanjiwu.novelarchitect://login-callback";
  assert.deepEqual(Logic.parseAuthCallback(`${app}?code=abc123`, app), { code: "abc123", flowId: "", error: "" });
  assert.deepEqual(Logic.parseAuthCallback(`${app}?code=abc&sb_flow_id=f1`, app), { code: "abc", flowId: "f1", error: "" });
  assert.equal(Logic.parseAuthCallback(`${app}#error=access_denied&error_description=User+cancelled`, app).error, "User cancelled");
  assert.equal(Logic.parseAuthCallback(`${app}?error=server_error`, app).error, "server_error", "falls back to the error code");
  assert.equal(Logic.parseAuthCallback(`${app}-evil?code=1`, app), null, "a look-alike address is ignored");
  assert.equal(Logic.parseAuthCallback("https://example.com/?code=1", app), null);
  assert.equal(Logic.parseAuthCallback(undefined, app), null);

  const page = "https://writer.github.io/novel_planner/";
  assert.deepEqual(Logic.parseAuthCallback(page, page), { code: "", flowId: "", error: "" }, "a plain visit is not an error");
  assert.equal(
    Logic.parseAuthCallback(`${page}?error=access_denied&error_description=Email%20link%20is%20invalid`, page).error,
    "Email link is invalid",
  );
});

// --- Idea fates, alternatives, consistency checks, and the master blueprint ----

const labelOf = (questionId) => questions.find((question) => question.question_id === questionId).label;
const checkById = (checkId) => blueprint.checks.find((check) => check.id === checkId);

/* Every essential decision answered and settled, plus the two decisions theme_and_change compares. */
function settledProject(extra = {}) {
  const answers = Object.fromEntries(essential.map((question) => [question.question_id, `Answer to ${question.question_id}`]));
  Object.assign(answers, { core_theme: "Can grief be a form of loyalty?", character_change: "Mara learns to let the dead go." });
  const states = Object.fromEntries(essential.map((question) => [question.question_id, { planning_level: "essential", certainty: "settled" }]));
  return { ...Logic.emptyProject(), answers, question_states: states, ...extra };
}

test("the blueprint sections place every planning question once, and every check compares known decisions", () => {
  const placed = blueprint.sections.flatMap((section) => section.questions);
  assert.equal(blueprint.sections.length, 14);
  assert.deepEqual(blueprint.sections.map((section) => section.number), Array.from({ length: 14 }, (_, index) => index + 1));
  assert.equal(new Set(placed).size, placed.length, "no question appears twice");
  const unplaced = questions.map((question) => question.question_id).filter((id) => !placed.includes(id));
  assert.deepEqual(unplaced, ["readiness_assessment"], "only the readiness assessment lives outside the sections");
  const known = new Set(questions.map((question) => question.question_id));
  assert.equal(blueprint.checks.length, 10);
  blueprint.checks.forEach((check) => {
    assert.ok(check.questions.length >= 2, `${check.id} compares at least two decisions`);
    check.questions.forEach((id) => assert.ok(known.has(id), `${check.id} names a known question (${id})`));
  });
  questions.forEach((question) => assert.ok(question.label, `${question.question_id} has a short label`));
});

test("every idea has a fate: unplaced ideas are counted, placed ones say where they went", () => {
  assert.equal(Logic.ideaFate({}), "open");
  assert.equal(Logic.ideaFate({ fate: "lost" }), "open");
  assert.equal(Logic.ideaFate({ fate: "subplot" }), "subplot");
  assert.deepEqual([...Logic.PLACED_FATES, ...Logic.SET_ASIDE_FATES, "open"].sort(), [...Logic.IDEA_FATES].sort());
  Logic.IDEA_FATES.forEach((fate) => assert.ok(Logic.IDEA_FATE_LABELS[fate], `${fate} has a label`));

  const project = {
    ...Logic.emptyProject(),
    ideas: [
      { id: "a", text: "A storm", category: "Story" },
      { id: "b", text: "A ferry", category: "Plot", fate: "open" },
      { id: "c", text: "A lighthouse log", category: "Plot", fate: "used", question_id: "story_identity" },
      { id: "d", text: "A cousin", category: "Character", fate: "another_work", question_id: "protagonist" },
      { id: "e", text: "  A smuggling ring  ", category: "Plot", fate: "subplot", question_id: "subplots" },
      { id: "f", text: "Bells", category: "World", fate: "adapted", question_id: "no_such_question" },
    ],
  };
  const report = Logic.assess(project, questions, stages, blueprint.checks);
  assert.equal(report.unplaced_ideas, 2);
  assert.ok(Logic.readinessMarkdown(report).includes(`\n${Logic.unplacedIdeasLine(2)}\n`));
  assert.match(Logic.unplacedIdeasLine(1), /^1 idea in your inbox has not been placed yet: use it,/);

  const document = Logic.blueprintDocument(project, questions, stages, blueprint);
  assert.deepEqual(
    Object.fromEntries(document.ideas.map((idea) => [idea.id, idea.placed_in])),
    { a: "", b: "", c: labelOf("story_identity"), d: "", e: labelOf("subplots"), f: "" },
    "only placed ideas linked to a known question say where they went",
  );
  assert.equal(document.ideas.find((idea) => idea.id === "d").fate_label, "Saved for another work");
  assert.deepEqual(document.sections.find((section) => section.id === "integration").subplot_ideas, ["A smuggling ring"]);

  const markdown = Logic.buildMarkdown(project, questions, stages, blueprint);
  assert.ok(markdown.includes("### Ideas developed into subplots\n\n- A smuggling ring\n"));
  assert.ok(markdown.includes(`### Plot — Used in the plan\n\nPlaced in: ${labelOf("story_identity")}\n\nA lighthouse log\n`));
  assert.ok(markdown.includes("### Story — Not placed yet\n\nA storm\n"));
});

test("a consistency judgment goes stale when a decision it compares changes, and a tension blocks readiness", () => {
  const check = checkById("theme_and_change");
  assert.deepEqual(check.questions, ["core_theme", "character_change"]);
  const answers = { core_theme: "Can grief be loyal?", character_change: "Mara lets go." };
  assert.equal(Logic.checkBasis(check, answers), Logic.stableHash("Can grief be loyal?\u001eMara lets go."));

  const project = { ...Logic.emptyProject(), answers: { ...answers } };
  assert.deepEqual(Logic.checkReview(check, project), { status: "unchecked", note: "", stale: false, available: true });
  assert.equal(Logic.checkReview(check, { ...project, answers: { core_theme: "Only one side" } }).available, false);

  project.consistency = { theme_and_change: { status: "consistent", note: " Fits. ", basis: Logic.checkBasis(check, answers) } };
  assert.deepEqual(Logic.checkReview(check, project), { status: "consistent", note: "Fits.", stale: false, available: true });
  project.answers.character_change = "Mara lets go.\n";
  assert.equal(Logic.checkReview(check, project).stale, false, "surrounding whitespace is not a change");
  project.answers.character_change = "Mara holds on.";
  assert.equal(Logic.checkReview(check, project).stale, true);
  const unknown = { ...project, consistency: { theme_and_change: { status: "bogus", basis: "" } } };
  assert.deepEqual(Logic.checkReview(check, unknown), { status: "unchecked", note: "", stale: false, available: true });

  const ready = settledProject();
  const available = blueprint.checks.filter((item) => item.questions.every((id) => Logic.answerText(ready.answers, id)));
  assert.ok(available.includes(check));
  let report = Logic.assess(ready, questions, stages, blueprint.checks);
  assert.equal(report.ready, true, "unjudged checks never block drafting");
  assert.equal(report.to_review, available.length);
  assert.ok(Logic.readinessMarkdown(report).includes(Logic.toReviewLine(available.length)));

  const basis = Logic.checkBasis(check, ready.answers);
  const tense = { ...ready, consistency: { theme_and_change: { status: "tension", note: "Letting go contradicts loyalty.", basis } } };
  report = Logic.assess(tense, questions, stages, blueprint.checks);
  assert.equal(report.ready, false);
  assert.deepEqual(report.tensions, [{ check_id: "theme_and_change", title: check.title }]);
  assert.equal(report.to_review, available.length - 1);
  assert.equal(
    Logic.readinessVerdict(report),
    "Not yet: 1 tension between decisions needs resolving. Resolve it, or mark it as deliberate if the story needs it.",
  );
  assert.deepEqual(Logic.addressEntries(report), [`Consistency: ${check.title}`]);
  assert.equal(Logic.checklistLines(report).at(-1), `- [ ] Consistency: ${check.title}`);
  const markdown = Logic.buildMarkdown(tense, questions, stages, blueprint);
  assert.ok(markdown.includes(`### Tensions to resolve\n\n- ${check.title}\n  - Letting go contradicts loyalty.\n`));

  const deliberate = { ...ready, consistency: { theme_and_change: { status: "intentional", note: "", basis } } };
  report = Logic.assess(deliberate, questions, stages, blueprint.checks);
  assert.equal(report.ready, true, "a tension marked deliberate no longer blocks drafting");
  assert.equal(report.to_review, available.length - 1);
  assert.ok(Logic.buildMarkdown(deliberate, questions, stages, blueprint)
    .includes(`### Consistency checks\n\n- ${check.title} — Deliberate tension\n`));

  const changed = { ...deliberate, answers: { ...ready.answers, core_theme: "Is memory a debt?" } };
  report = Logic.assess(changed, questions, stages, blueprint.checks);
  assert.equal(report.to_review, available.length, "a stale judgment is ready for a new look");
  assert.ok(Logic.buildMarkdown(changed, questions, stages, blueprint)
    .includes(`- ${check.title} — Deliberate tension (answers changed since this was judged)\n`));
});

test("alternatives keep their trade-offs, and open choices are listed until the decision is settled", () => {
  const project = {
    ...Logic.emptyProject(),
    answers: { story_identity: "A keeper hears drowned ships." },
    comparisons: {
      story_identity: {
        gains: " An eerie hook ",
        costs: "",
        alternatives: [
          { id: "a1", text: "The ships are prophecies.", gains: "Suspense", costs: "Loses the grief" },
          { id: "a2", text: "", gains: "", costs: "" },
        ],
      },
    },
  };
  let document = Logic.blueprintDocument(project, questions, stages, blueprint);
  const statement = document.sections[0].entries.find((entry) => entry.question_id === "story_identity");
  assert.equal(statement.gains, "An eerie hook");
  assert.equal(statement.costs, "");
  assert.deepEqual(statement.alternatives, [
    { id: "a1", text: "The ships are prophecies.", gains: "Suspense", costs: "Loses the grief" },
  ], "an alternative left blank is not shown");
  const openChoices = () => document.sections.find((section) => section.id === "unresolved").open_choices;
  assert.deepEqual(openChoices(), [{ question_id: "story_identity", label: labelOf("story_identity"), count: 1 }]);
  const markdown = Logic.buildMarkdown(project, questions, stages, blueprint);
  assert.ok(markdown.includes(
    "- What it gives the story: An eerie hook\n\nAlternatives considered:\n\n- The ships are prophecies.\n"
    + "  - What it gives the story: Suspense\n  - What it costs or risks: Loses the grief\n",
  ));
  assert.ok(markdown.includes(`### Choices still open\n\n- ${labelOf("story_identity")}: 1 alternative under consideration\n`));

  project.question_states = { story_identity: { planning_level: "essential", certainty: "settled" } };
  document = Logic.blueprintDocument(project, questions, stages, blueprint);
  assert.deepEqual(openChoices(), [], "a settled decision has made its choice");
  assert.equal(Logic.alternativesCount(1), "1 alternative");
  assert.equal(Logic.alternativesCount(3), "3 alternatives");

  const alternatives = (count) => Array.from({ length: count }, (_, index) => ({ id: `a${index}`, text: "x", gains: "", costs: "" }));
  const withComparison = (comparison) => ({ ...Logic.emptyProject(), comparisons: { story_identity: comparison } });
  assert.equal(Logic.validationError(withComparison({ gains: "", costs: "", alternatives: alternatives(6) })), null);
  assert.match(Logic.validationError(withComparison({ gains: "", costs: "", alternatives: alternatives(7) })), /at most 6 alternatives/);
  const long = "x".repeat(Logic.LIMITS.note + 1);
  assert.match(Logic.validationError(withComparison({ gains: long, costs: "", alternatives: [] })), /notes can be at most 5,000/);
  assert.match(
    Logic.validationError(withComparison({ gains: "", costs: "", alternatives: [{ id: "a", text: "x", gains: "", costs: long }] })),
    /notes can be at most 5,000/,
  );
  assert.match(
    Logic.validationError({ ...Logic.emptyProject(), consistency: { theme_and_change: { status: "tension", note: long, basis: "" } } }),
    /notes can be at most 5,000/,
  );
});

test("signing in keeps both sides' trade-offs and judgments without overwriting the account", () => {
  const account = {
    ...Logic.emptyProject(),
    comparisons: {
      story_identity: { gains: "Account gains", costs: "", alternatives: [{ id: "a1", text: "Same alternative", gains: "", costs: "" }] },
    },
    consistency: { theme_and_change: { status: "consistent", note: "Account note", basis: "x" } },
  };
  const guest = {
    ...Logic.emptyProject(),
    ideas: [{ id: "i1", text: "A storm", category: "Story", fate: "used", question_id: "story_identity" }],
    comparisons: {
      story_identity: {
        gains: "Browser gains",
        costs: "Browser costs",
        alternatives: [
          { id: "a1", text: "Different alternative", gains: "More dread", costs: "" },
          { id: "a2", text: "Same alternative", gains: "", costs: "" },
        ],
      },
      genre: { gains: "", costs: "", alternatives: [{ id: "g1", text: "A thriller", gains: "", costs: "" }] },
      not_a_question: { gains: "Lost?", costs: "", alternatives: [] },
    },
    consistency: {
      theme_and_change: { status: "tension", note: "Browser note", basis: "y" },
      genre_and_tone: { status: "intentional", note: "", basis: "z" },
    },
  };
  const { project, summary } = Logic.mergeProjects(account, guest, questions);
  const statement = project.comparisons.story_identity;
  assert.equal(statement.gains, "Account gains", "the account's note is kept");
  assert.equal(statement.costs, "Browser costs", "a blank note is filled");
  assert.deepEqual(statement.alternatives.map((item) => item.text), ["Same alternative", "Different alternative"]);
  assert.equal(new Set(statement.alternatives.map((item) => item.id)).size, 2, "alternative ids stay unique");
  assert.equal(statement.alternatives[1].gains, "More dread");
  assert.deepEqual(project.comparisons.genre.alternatives.map((item) => item.text), ["A thriller"]);
  assert.ok(!("not_a_question" in project.comparisons));
  assert.deepEqual(project.consistency.theme_and_change, { status: "consistent", note: "Account note", basis: "x" });
  assert.deepEqual(project.consistency.genre_and_tone, { status: "intentional", note: "", basis: "z" });
  const keptAside = project.materials.map((material) => [material.text, material.status, material.source]);
  assert.deepEqual(keptAside, [
    ["Browser gains", "tentative", `Trade-off note written before signing in: ${questions.find((q) => q.question_id === "story_identity").prompt}`],
    ["Browser note", "tentative", "Consistency note written before signing in"],
  ]);
  assert.deepEqual(project.ideas, guest.ideas, "an idea keeps its fate and placement");
  assert.equal(summary.alternativesAdded, 2);
  assert.equal(Logic.validationError(project), null);

  const again = Logic.mergeProjects(project, guest, questions);
  assert.deepEqual(again.project, project, "merging the same work twice adds nothing");
  assert.equal(again.summary.alternativesAdded, 0);

  const full = {
    ...Logic.emptyProject(),
    comparisons: {
      genre: {
        gains: "", costs: "",
        alternatives: Array.from({ length: 6 }, (_, index) => ({ id: `f${index}`, text: `Option ${index}`, gains: "", costs: "" })),
      },
    },
  };
  const overflow = Logic.mergeProjects(full, guest, questions).project;
  assert.equal(overflow.comparisons.genre.alternatives.length, 6, "the limit holds");
  assert.ok(overflow.materials.some((material) => material.text === "A thriller" && material.source.startsWith("Alternative written before signing in")));
});

test("drafts reach trade-off notes, alternatives, and consistency notes", () => {
  const knownChecks = new Set(blueprint.checks.map((check) => check.id));
  const known = new Set(questions.map((question) => question.question_id));
  const project = {
    ...Logic.emptyProject(),
    revision: 2,
    comparisons: { story_identity: { gains: "", costs: "Old cost", alternatives: [{ id: "alt1", text: "Old", gains: "", costs: "" }] } },
    consistency: { genre_and_tone: { status: "intentional", note: "", basis: "b1" } },
  };
  assert.equal(Logic.draftFieldValue(project, "comparison:story_identity:gains"), "");
  assert.equal(Logic.draftFieldValue(project, "comparison:story_identity:costs"), "Old cost");
  assert.equal(Logic.draftFieldValue(project, "comparison:story_identity:alt1:text"), "Old");
  assert.equal(Logic.draftFieldValue(project, "comparison:story_identity:gone:text"), undefined);
  assert.equal(Logic.draftFieldValue(project, "comparison:genre:gains"), "");
  assert.equal(Logic.draftFieldValue(project, "check:theme_and_change"), "");

  const draft = (field, value, baseRevision = 2) => ({ field, value, baseRevision });
  const records = [
    draft("comparison:story_identity:gains", "New gains"),
    draft("comparison:story_identity:alt1:text", "Newer"),
    draft("comparison:story_identity:costs", "Old cost"),
    draft("comparison:story_identity:gone:text", "Deleted alternative"),
    draft("comparison:genre:costs", "Typed before an older save", 1),
    draft("comparison:not_a_question:gains", "Unknown"),
    draft("check:theme_and_change", "Noted"),
    draft("check:genre_and_tone", "Deliberate contrast"),
    draft("check:no_such_check", "Unknown check"),
  ];
  const result = Logic.reconcileDrafts(project, records, known, knownChecks);
  assert.deepEqual(result.applied.map((record) => record.field), [
    "comparison:story_identity:gains", "comparison:story_identity:alt1:text", "check:theme_and_change", "check:genre_and_tone",
  ]);
  assert.deepEqual(result.discard.map((record) => record.field), ["comparison:story_identity:costs"]);
  assert.deepEqual(result.review.map((record) => record.field), [
    "comparison:story_identity:gone:text", "comparison:genre:costs", "comparison:not_a_question:gains", "check:no_such_check",
  ]);
  assert.equal(project.comparisons.story_identity.gains, "New gains");
  assert.equal(project.comparisons.story_identity.alternatives[0].text, "Newer");
  assert.ok(!("genre" in project.comparisons));
  assert.deepEqual(project.consistency.theme_and_change, { status: "unchecked", note: "Noted", basis: "" });
  assert.deepEqual(project.consistency.genre_and_tone, { status: "intentional", note: "Deliberate contrast", basis: "b1" }, "a note keeps its judgment");
  assert.equal(Logic.validationError(project), null);
});

test("the snapshot reports answers as written; the blueprint fills blanks in; new notes count as content", () => {
  const project = { ...Logic.emptyProject(), answers: { story_identity: "  A keeper hears ships.  ", genre: " " } };
  const snapshot = Logic.blueprintSnapshot(project);
  assert.equal(snapshot.length, 10);
  assert.deepEqual(snapshot.slice(0, 2), [["Premise", "A keeper hears ships."], ["Genre", ""]]);
  const document = Logic.blueprintDocument(project, questions, stages, blueprint);
  assert.deepEqual(document.snapshot.slice(0, 2), [["Premise", "A keeper hears ships."], ["Genre", "Not yet defined"]]);
  assert.equal(document.sections.reduce((sum, section) => sum + section.entries.length, 0), questions.length - 1);

  const empty = Logic.emptyProject();
  assert.equal(Logic.hasContent({ ...empty, comparisons: { genre: { gains: " ", costs: "", alternatives: [{ id: "a", text: "", gains: "", costs: "" }] } } }), false);
  assert.equal(Logic.hasContent({ ...empty, comparisons: { genre: { gains: "", costs: "", alternatives: [{ id: "a", text: "Thriller", gains: "", costs: "" }] } } }), true);
  assert.equal(Logic.hasContent({ ...empty, comparisons: { genre: { gains: "Pace", costs: "", alternatives: [] } } }), true);
  assert.equal(Logic.hasContent({ ...empty, consistency: { genre_and_tone: { status: "unchecked", note: "", basis: "" } } }), false);
  assert.equal(Logic.hasContent({ ...empty, consistency: { genre_and_tone: { status: "consistent", note: "", basis: "b" } } }), true);
  assert.equal(Logic.hasContent({ ...empty, consistency: { genre_and_tone: { status: "unchecked", note: "Hmm", basis: "" } } }), true);
});
