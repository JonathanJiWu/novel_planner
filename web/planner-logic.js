/*
 * Pure planning logic shared by the browser app and the Node test suite.
 * No DOM access here. Limits must match project_data.py (a test checks this).
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.PlannerLogic = api;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const LIMITS = Object.freeze({
    requestBytes: 2000000,
    title: 200,
    answer: 100000,
    idea: 20000,
    material: 100000,
    source: 500,
    items: 500,
    alternatives: 6,
    note: 5000,
  });
  const DEFAULT_TITLE = "My Novel";
  const UNTITLED_TITLE = "Untitled novel";
  const IDEA_CATEGORIES = Object.freeze(["Unsorted", "Story", "Character", "World", "Plot", "Theme", "Tone & style", "Scene"]);
  const MATERIAL_STATUSES = Object.freeze(["imported", "approved", "tentative", "deferred", "intentionally_unknown", "archived"]);
  const PLANNING_LEVELS = Object.freeze(["essential", "important", "optional", "deferred", "intentionally_unknown"]);
  const CERTAINTIES = Object.freeze(["needs_work", "provisional", "settled"]);
  const THEMES = Object.freeze(["dark", "light", "paper"]);
  const OPEN_MATERIAL_STATUSES = Object.freeze(["imported", "tentative", "deferred"]);
  // Where an idea ended up (readme §6); mirrors project_data.IDEA_FATES.
  const IDEA_FATES = Object.freeze(["open", "used", "adapted", "repositioned", "subplot", "another_work", "removed"]);
  const IDEA_FATE_LABELS = Object.freeze({
    open: "Not placed yet",
    used: "Used in the plan",
    adapted: "Adapted",
    repositioned: "Repositioned",
    subplot: "Developed into a subplot",
    another_work: "Saved for another work",
    removed: "Removed from this novel",
  });
  const PLACED_FATES = Object.freeze(["used", "adapted", "repositioned", "subplot"]);
  const SET_ASIDE_FATES = Object.freeze(["another_work", "removed"]);
  // The author's judgment of a consistency check; mirrors project_data.CHECK_STATUSES.
  const CHECK_STATUSES = Object.freeze(["unchecked", "consistent", "tension", "intentional", "not_applicable"]);
  const CHECK_STATUS_LABELS = Object.freeze({
    unchecked: "Not checked yet",
    consistent: "They fit together",
    tension: "Needs resolving",
    intentional: "Deliberate tension",
    not_applicable: "Doesn’t apply",
  });

  // Same line boundaries as Python's str.splitlines().
  const LINE_BREAK = /\r\n|[\n\v\f\r\x1c-\x1e\x85\u2028\u2029]/;

  function emptyProject() {
    return {
      title: DEFAULT_TITLE,
      answers: {},
      question_states: {},
      ideas: [],
      materials: [],
      comparisons: {},
      consistency: {},
      theme: "dark",
      saved_at: null,
      revision: 0,
    };
  }

  function ideaFate(idea) {
    return IDEA_FATES.includes(idea && idea.fate) ? idea.fate : "open";
  }

  function normalizeTitle(title) {
    const collapsed = String(title == null ? "" : title).split(/\s+/).filter(Boolean).join(" ");
    return collapsed || UNTITLED_TITLE;
  }

  function planningLabel(value) {
    return String(value)
      .replace(/_/g, " ")
      .replace(/[A-Za-z]+/g, (word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase());
  }

  function answerText(answers, questionId) {
    return String((answers && answers[questionId]) || "").trim();
  }

  function effectiveState(question, questionStates) {
    const saved = (questionStates && questionStates[question.question_id]) || {};
    return {
      planning_level: saved.planning_level || question.planning_level || (question.required ? "essential" : "important"),
      certainty: saved.certainty || "needs_work",
    };
  }

  // A decision counts toward blueprint progress while the author treats it as
  // essential: marked essential, or an essential question deliberately kept as
  // an intentional unknown. Downgrading or deferring it removes it from the count.
  function countsTowardProgress(question, questionStates) {
    const level = effectiveState(question, questionStates).planning_level;
    if (level === "essential") return true;
    return level === "intentionally_unknown" && (question.required || question.planning_level === "essential");
  }

  // Settled for now: confirmed as settled and either answered or deliberately unknown.
  function isSettled(question, answers, questionStates) {
    const state = effectiveState(question, questionStates);
    if (state.certainty !== "settled") return false;
    return state.planning_level === "intentionally_unknown" || Boolean(answerText(answers, question.question_id));
  }

  function progress(questions, answers, questionStates) {
    const counted = questions.filter((question) => countsTowardProgress(question, questionStates));
    const settled = counted.filter((question) => isSettled(question, answers, questionStates)).length;
    return {
      settled,
      total: counted.length,
      percent: counted.length ? Math.round((settled / counted.length) * 100) : 0,
    };
  }

  function stageComplete(questions, answers, questionStates) {
    const counted = questions.filter((question) => countsTowardProgress(question, questionStates));
    return counted.length > 0 && counted.every((question) => isSettled(question, answers, questionStates));
  }

  // Needs the author's attention: deferred, answered but not settled, or an
  // essential decision that is still unresolved.
  function isOpenDecision(question, answers, questionStates) {
    const state = effectiveState(question, questionStates);
    if (state.planning_level === "deferred") return true;
    if (answerText(answers, question.question_id)) return !isSettled(question, answers, questionStates);
    return countsTowardProgress(question, questionStates) && !isSettled(question, answers, questionStates);
  }

  function isOpenMaterial(material) {
    return OPEN_MATERIAL_STATUSES.includes(material.status);
  }

  function blockedDependencies(question, answers) {
    return (question.dependencies || []).filter((dependency) => !answerText(answers, dependency));
  }

  function utf8Length(text) {
    if (typeof TextEncoder !== "undefined") return new TextEncoder().encode(text).length;
    return Buffer.byteLength(text, "utf8");
  }

  // Split long text into parts no longer than maxLength, preferring paragraph,
  // then line, then word boundaries, and never splitting a surrogate pair.
  function splitText(text, maxLength) {
    const parts = [];
    let rest = String(text);
    while (rest.length > maxLength) {
      const minimum = Math.floor(maxLength / 2);
      let cut = rest.lastIndexOf("\n\n", maxLength);
      if (cut < minimum) cut = rest.lastIndexOf("\n", maxLength);
      if (cut < minimum) cut = rest.lastIndexOf(" ", maxLength);
      if (cut < minimum) cut = maxLength;
      const code = rest.charCodeAt(cut - 1);
      if (code >= 0xd800 && code <= 0xdbff) cut -= 1;
      parts.push(rest.slice(0, cut));
      rest = rest.slice(cut);
    }
    parts.push(rest);
    return parts.map((part) => part.trim()).filter(Boolean);
  }

  // Mirrors the server's validation so an invalid project is caught (with a
  // helpful message) before it is sent. Returns null when the project is valid.
  function validationError(project) {
    if (String(project.title || "").length > LIMITS.title) {
      return `The project name can be at most ${LIMITS.title} characters.`;
    }
    for (const [questionId, answer] of Object.entries(project.answers || {})) {
      if (String(answer).length > LIMITS.answer) {
        return `An answer is longer than ${LIMITS.answer.toLocaleString("en-US")} characters (${questionId}). Shorten it or move part of it into imported material.`;
      }
    }
    if ((project.ideas || []).length > LIMITS.items) return `A project can hold at most ${LIMITS.items} ideas.`;
    if ((project.materials || []).length > LIMITS.items) return `A project can hold at most ${LIMITS.items} imported materials.`;
    for (const idea of project.ideas || []) {
      if (!String(idea.text || "").trim()) return "An idea is empty. Remove it or add some text.";
      if (String(idea.text).length > LIMITS.idea) return `Ideas can be at most ${LIMITS.idea.toLocaleString("en-US")} characters.`;
    }
    for (const material of project.materials || []) {
      if (!String(material.text || "").trim()) return "An imported material is empty.";
      if (String(material.text).length > LIMITS.material) {
        return `Imported material can be at most ${LIMITS.material.toLocaleString("en-US")} characters per item.`;
      }
    }
    const noteTooLong = (value) => String(value || "").length > LIMITS.note;
    const noteLimit = `Trade-off and consistency notes can be at most ${LIMITS.note.toLocaleString("en-US")} characters.`;
    for (const comparison of Object.values(project.comparisons || {})) {
      const alternatives = (comparison && comparison.alternatives) || [];
      if (alternatives.length > LIMITS.alternatives) return `A decision can keep at most ${LIMITS.alternatives} alternatives.`;
      if (noteTooLong(comparison.gains) || noteTooLong(comparison.costs)) return noteLimit;
      for (const alternative of alternatives) {
        if (String(alternative.text || "").length > LIMITS.answer) {
          return `An alternative can be at most ${LIMITS.answer.toLocaleString("en-US")} characters.`;
        }
        if (noteTooLong(alternative.gains) || noteTooLong(alternative.costs)) return noteLimit;
      }
    }
    for (const check of Object.values(project.consistency || {})) {
      if (check && noteTooLong(check.note)) return noteLimit;
    }
    return null;
  }

  function markdownListItem(text, indent) {
    const lines = String(text).split(LINE_BREAK);
    // Like str.splitlines(): a final line break does not start another line.
    if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
    const continuation = indent + "  ";
    return [
      `${indent}- ${lines[0]}`,
      ...lines.slice(1).map((line) => (line.trim() ? `${continuation}${line}` : "")),
    ].join("\n");
  }

  // --- Ready to Write Chapter One? (readme §7); mirrors readiness.py ---------

  const READINESS_SECTIONS = Object.freeze([
    ["address", "Address before drafting"],
    ["monitor", "Monitor while drafting"],
    ["discover", "Discover through drafting"],
    ["unknown", "Intentionally unknown"],
  ]);

  /* Fingerprint of the answers a consistency check compares (readiness.check_basis). */
  function checkBasis(check, answers) {
    return stableHash(check.questions.map((questionId) => answerText(answers, questionId)).join("\u001e"));
  }

  /* The author's judgment of a check, and whether its answers changed since (readiness.check_review). */
  function checkReview(check, project) {
    const answers = project.answers || {};
    const entry = (project.consistency || {})[check.id] || {};
    const status = CHECK_STATUSES.includes(entry.status) ? entry.status : "unchecked";
    return {
      status,
      note: String(entry.note || "").trim(),
      stale: status !== "unchecked" && entry.basis !== checkBasis(check, answers),
      available: check.questions.every((questionId) => Boolean(answerText(answers, questionId))),
    };
  }

  function assess(project, questions, stages, checks) {
    const answers = project.answers || {};
    const states = project.question_states || {};
    const stageByTitle = new Map(stages.map((stage) => [stage.title, stage]));
    const dimensions = [];
    const byName = new Map();
    stages.forEach((stage) => {
      if (!byName.has(stage.dimension)) {
        const dimension = { name: stage.dimension, settled: 0, total: 0 };
        byName.set(stage.dimension, dimension);
        dimensions.push(dimension);
      }
    });
    const lists = { address: [], monitor: [], discover: [], unknown: [] };
    const checklist = [];
    let otherOpen = 0;
    questions.forEach((question) => {
      const stage = stageByTitle.get(question.section);
      const state = effectiveState(question, states);
      const entry = { question_id: question.question_id, prompt: question.prompt, stage: stage.label };
      const counted = countsTowardProgress(question, states);
      const settled = isSettled(question, answers, states);
      const answered = Boolean(answerText(answers, question.question_id));
      if (counted) {
        const dimension = byName.get(stage.dimension);
        dimension.total += 1;
        dimension.settled += settled ? 1 : 0;
        checklist.push({ ...entry, done: settled });
      }
      if (counted && !settled) lists.address.push(entry);
      else if (state.planning_level === "deferred") lists.discover.push(entry);
      else if (state.planning_level === "intentionally_unknown") lists.unknown.push(entry);
      else if (answered && state.certainty !== "settled") lists.monitor.push(entry);
      else if (!answered) otherOpen += 1;
    });
    // A tension marked as needing resolution must be addressed before drafting;
    // a check whose answers changed since it was judged needs a new look.
    const tensions = [];
    let toReview = 0;
    (checks || []).forEach((check) => {
      const review = checkReview(check, project);
      if (review.status === "tension") tensions.push({ check_id: check.id, title: check.title });
      else if (review.available && (review.status === "unchecked" || review.stale)) toReview += 1;
    });
    return {
      ready: lists.address.length === 0 && tensions.length === 0,
      settled: dimensions.reduce((sum, dimension) => sum + dimension.settled, 0),
      total: dimensions.reduce((sum, dimension) => sum + dimension.total, 0),
      dimensions,
      ...lists,
      other_open: otherOpen,
      tensions,
      to_review: toReview,
      unplaced_ideas: (project.ideas || []).filter((idea) => ideaFate(idea) === "open").length,
      checklist,
      assessment: answerText(answers, "readiness_assessment"),
    };
  }

  function tensionPhrase(count) {
    return count === 1 ? "1 tension between decisions needs resolving" : `${count} tensions between decisions need resolving`;
  }

  function readinessVerdict(report) {
    if (report.ready && report.total === 0) {
      return "Ready by your choices: no decision is currently marked essential. Review the deferred items before drafting.";
    }
    if (report.ready) {
      const settled = report.total === 1 ? "the one essential decision is" : `all ${report.total} essential decisions are`;
      return `Ready: ${settled} settled for now. Keep an eye on the items below while drafting.`;
    }
    const open = report.address.length;
    const noun = open === 1 ? "decision is" : "decisions are";
    const tensions = (report.tensions || []).length;
    if (!tensions) {
      return `Not yet: ${open} of ${report.total} essential ${noun} still open. `
        + "Settle them, or mark any you are comfortable discovering while drafting as Deferred.";
    }
    if (!open) {
      return `Not yet: ${tensionPhrase(tensions)}. Resolve ${tensions === 1 ? "it" : "each one"}, `
        + "or mark it as deliberate if the story needs it.";
    }
    return `Not yet: ${open} of ${report.total} essential ${noun} still open, and ${tensionPhrase(tensions)}. `
      + "Settle or defer the decisions, and resolve each tension or mark it as deliberate.";
  }

  function dimensionLine(dimension) {
    if (!dimension.total) return `${dimension.name}: no essential decisions marked`;
    const noun = dimension.total === 1 ? "decision" : "decisions";
    return `${dimension.name}: ${dimension.settled} of ${dimension.total} essential ${noun} settled`;
  }

  function otherOpenLine(count) {
    const noun = count === 1 ? "question is" : "questions are";
    return `${count} other ${noun} unanswered; none is essential, so they can be explored while drafting.`;
  }

  function toReviewLine(count) {
    return count === 1
      ? "1 consistency check is ready for a look: it compares decisions that depend on each other."
      : `${count} consistency checks are ready for a look: they compare decisions that depend on each other.`;
  }

  function unplacedIdeasLine(count) {
    return count === 1
      ? "1 idea in your inbox has not been placed yet: use it, adapt it, make it a subplot, save it for another work, or remove it."
      : `${count} ideas in your inbox have not been placed yet: use them, adapt them, make them subplots, `
        + "save them for another work, or remove them.";
  }

  /* "Address before drafting": open essential decisions, then tensions between decisions. */
  function addressEntries(report) {
    return [
      ...report.address.map((entry) => `${entry.stage}: ${entry.prompt}`),
      ...(report.tensions || []).map((tension) => `Consistency: ${tension.title}`),
    ];
  }

  function readinessLines(report) {
    const lines = ["## Ready to Write Chapter One?", "", readinessVerdict(report), ""];
    report.dimensions.forEach((dimension) => lines.push(`- ${dimensionLine(dimension)}`));
    lines.push("");
    READINESS_SECTIONS.forEach(([key, heading]) => {
      const entries = key === "address" ? addressEntries(report) : report[key].map((entry) => `${entry.stage}: ${entry.prompt}`);
      if (!entries.length) return;
      lines.push(`### ${heading}`, "", ...entries.map((entry) => `- ${entry}`), "");
    });
    if (report.other_open) lines.push(otherOpenLine(report.other_open), "");
    if (report.to_review) lines.push(toReviewLine(report.to_review), "");
    if (report.unplaced_ideas) lines.push(unplacedIdeasLine(report.unplaced_ideas), "");
    lines.push("### Your assessment", "", report.assessment || "Not yet written.");
    return lines;
  }

  /* Requirements to satisfy before drafting: essential decisions, then tensions to resolve. */
  function checklistLines(report) {
    const lines = [
      ...report.checklist.map((item) => `- [${item.done ? "x" : " "}] ${item.stage}: ${item.prompt}`),
      ...(report.tensions || []).map((tension) => `- [ ] Consistency: ${tension.title}`),
    ];
    return lines.length ? lines : ["- No decisions are currently marked essential."];
  }

  function readinessMarkdown(report) {
    return readinessLines(report).join("\n") + "\n";
  }

  // --- Planning helpers for the interface -------------------------------------

  // The response categories defined in readme.txt §5, plus decision states.
  const PLANNING_LEVEL_HELP = Object.freeze({
    essential: "Must be sufficiently resolved before writing can begin.",
    important: "Strongly recommended, but can be refined during drafting.",
    optional: "Useful for some novels or genres but not universally necessary.",
    deferred: "Better discovered or decided during drafting.",
    intentionally_unknown: "A deliberate mystery or ambiguity that should remain unresolved by design. If you know the answer but readers shouldn’t yet, answer it and plan the reveal instead.",
  });
  const CERTAINTY_HELP = Object.freeze({
    needs_work: "Not developed enough to build on yet.",
    provisional: "A working decision you expect to test or revise—recorded honestly instead of forcing certainty.",
    settled: "Solid enough to build on for now. You can still revise it later.",
  });

  // Where inbox notes of each category are most useful in the planner.
  const CATEGORY_STAGES = Object.freeze({
    Story: ["Stage A — Story Identity", "Stage B — Reader Promise"],
    "Tone & style": ["Stage C — Tone, Voice & Style"],
    Theme: ["Stage D — Theme"],
    Character: ["Stage E — Characters"],
    World: ["Stage F — World & Internal Logic"],
    Plot: ["Stage G — Conflict & Plot", "Stage H — Subplots & Integration"],
    Scene: ["Stage I — Scenes & Chapters"],
  });

  function categoriesForStage(stageTitle) {
    return Object.keys(CATEGORY_STAGES).filter((category) => CATEGORY_STAGES[category].includes(stageTitle));
  }

  function categoryForStage(stageTitle) {
    return categoriesForStage(stageTitle)[0] || "Unsorted";
  }

  /* Index of the first stage with an essential decision still open, or -1. */
  function nextStageIndex(stages, questions, answers, questionStates) {
    return stages.findIndex((stage) => questions.some((question) => question.section === stage.title
      && countsTowardProgress(question, questionStates) && !isSettled(question, answers, questionStates)));
  }

  function hasContent(project) {
    const title = normalizeTitle(project.title);
    const written = (value) => Boolean(String(value == null ? "" : value).trim());
    return Object.values(project.answers || {}).some(written)
      || (project.ideas || []).length > 0
      || (project.materials || []).length > 0
      || Object.values(project.comparisons || {}).some((comparison) => comparison && (written(comparison.gains)
        || written(comparison.costs)
        || (comparison.alternatives || []).some((item) => written(item.text) || written(item.gains) || written(item.costs))))
      || Object.values(project.consistency || {}).some((check) => check && ((check.status && check.status !== "unchecked") || written(check.note)))
      || (title !== DEFAULT_TITLE && title !== UNTITLED_TITLE);
  }

  // Short stable hash (FNV-1a) so repeated merges produce the same ids.
  function stableHash(text) {
    let hash = 0x811c9dc5;
    for (let index = 0; index < text.length; index += 1) {
      hash ^= text.charCodeAt(index);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash.toString(36);
  }

  /*
   * Combine work done before signing in (incoming) with the account's project
   * (base) without losing anything: blank answers are filled, differing answers
   * stay in the account and the browser's version is kept as tentative material
   * to review, and new ideas and materials are added. Safe to repeat: running it
   * again with the same input adds nothing. Returns { project, summary }.
   */
  function mergeProjects(base, incoming, questions) {
    const result = JSON.parse(JSON.stringify(base));
    result.answers = result.answers || {};
    result.question_states = result.question_states || {};
    result.ideas = result.ideas || [];
    result.materials = result.materials || [];
    result.comparisons = result.comparisons || {};
    result.consistency = result.consistency || {};
    const summary = {
      answersAdded: 0, answersKeptAsMaterial: 0, ideasAdded: 0, materialsAdded: 0, alternativesAdded: 0, titleUsed: false,
    };
    const baseTitle = normalizeTitle(result.title);
    const incomingTitle = normalizeTitle(incoming.title);
    const isDefault = (title) => title === DEFAULT_TITLE || title === UNTITLED_TITLE;
    if (isDefault(baseTitle) && !isDefault(incomingTitle)) {
      result.title = incomingTitle;
      summary.titleUsed = true;
    }
    if (incoming.theme) result.theme = incoming.theme;

    const byId = new Map(questions.map((question) => [question.question_id, question]));
    const materialIds = new Set(result.materials.map((material) => material.id));
    const materialKeys = new Set(result.materials.map((material) => `${String(material.source).trim()}|${String(material.text).trim()}`));
    const addMaterial = (material) => {
      const key = `${String(material.source).trim()}|${String(material.text).trim()}`;
      if (materialIds.has(material.id) || materialKeys.has(key)) return false;
      result.materials.push(material);
      materialIds.add(material.id);
      materialKeys.add(key);
      return true;
    };

    const incomingStates = incoming.question_states || {};
    Object.entries(incoming.answers || {}).forEach(([questionId, answer]) => {
      const text = String(answer || "").trim();
      const question = byId.get(questionId);
      if (!text || !question) return;
      const existing = answerText(result.answers, questionId);
      if (!existing) {
        result.answers[questionId] = answer;
        if (incomingStates[questionId]) result.question_states[questionId] = { ...incomingStates[questionId] };
        summary.answersAdded += 1;
      } else if (existing !== text) {
        const added = addMaterial({
          id: `earlier-${questionId}-${stableHash(text)}`.slice(0, 100),
          text,
          category: categoryForStage(question.section),
          status: "tentative",
          source: `Answer written before signing in: ${question.prompt}`.slice(0, LIMITS.source),
        });
        if (added) summary.answersKeptAsMaterial += 1;
      }
    });
    Object.entries(incomingStates).forEach(([questionId, state]) => {
      if (byId.has(questionId) && !result.question_states[questionId] && !answerText(result.answers, questionId)) {
        result.question_states[questionId] = { ...state };
      }
    });

    const ideaIds = new Set(result.ideas.map((idea) => idea.id));
    const ideaKeys = new Set(result.ideas.map((idea) => `${idea.category}|${String(idea.text).trim()}`));
    (incoming.ideas || []).forEach((idea) => {
      const key = `${idea.category}|${String(idea.text).trim()}`;
      if (ideaKeys.has(key)) return;
      const id = ideaIds.has(idea.id) ? `${idea.id}-${stableHash(key)}`.slice(0, 100) : idea.id;
      result.ideas.push({ ...idea, id });
      ideaIds.add(id);
      ideaKeys.add(key);
      summary.ideasAdded += 1;
    });
    (incoming.materials || []).forEach((material) => {
      if (addMaterial({ ...material })) summary.materialsAdded += 1;
    });

    // Text that cannot go where it was written (the account already has different
    // text there, or no room) is kept as tentative material to review, never dropped.
    const keepAside = (text, label, question) => addMaterial({
      id: `earlier-${stableHash(`${label}|${text}`)}`,
      text: text.slice(0, LIMITS.material),
      category: question ? categoryForStage(question.section) : "Unsorted",
      status: "tentative",
      source: `${label} written before signing in${question ? `: ${question.prompt}` : ""}`.slice(0, LIMITS.source),
    });
    Object.entries(incoming.comparisons || {}).forEach(([questionId, comparison]) => {
      const question = byId.get(questionId);
      if (!question || !comparison) return;
      const target = result.comparisons[questionId] || (result.comparisons[questionId] = { gains: "", costs: "", alternatives: [] });
      target.alternatives = target.alternatives || [];
      ["gains", "costs"].forEach((part) => {
        const text = String(comparison[part] || "").trim();
        const existing = String(target[part] || "").trim();
        if (!text || text === existing) return;
        if (!existing) target[part] = comparison[part];
        else keepAside(text, "Trade-off note", question);
      });
      const texts = new Set(target.alternatives.map((item) => String(item.text || "").trim()));
      const ids = new Set(target.alternatives.map((item) => item.id));
      (comparison.alternatives || []).forEach((alternative) => {
        const text = String(alternative.text || "").trim();
        if (!text || texts.has(text)) return;
        if (target.alternatives.length >= LIMITS.alternatives) {
          keepAside(text, "Alternative", question);
          return;
        }
        const id = ids.has(alternative.id) ? `${alternative.id}-${stableHash(text)}`.slice(0, 100) : alternative.id;
        target.alternatives.push({ ...alternative, id });
        texts.add(text);
        ids.add(id);
        summary.alternativesAdded += 1;
      });
      if (!target.alternatives.length && !String(target.gains || "").trim() && !String(target.costs || "").trim()) {
        delete result.comparisons[questionId];
      }
    });
    Object.entries(incoming.consistency || {}).forEach(([checkId, check]) => {
      if (!check) return;
      const existing = result.consistency[checkId];
      const note = String(check.note || "").trim();
      if (!existing || (existing.status === "unchecked" && !String(existing.note || "").trim())) {
        result.consistency[checkId] = { ...check };
      } else if (note && note !== String(existing.note || "").trim()) {
        keepAside(note, "Consistency note", null);
      }
    });
    return { project: result, summary };
  }

  // --- The master blueprint (readme §7); mirrors exports.py -------------------

  const SNAPSHOT = Object.freeze([
    ["Premise", "story_identity"],
    ["Genre", "genre"],
    ["Reading experience", "reading_experience"],
    ["Intended audience", "target_audience"],
    ["Tone and atmosphere", "tone_atmosphere"],
    ["Protagonist", "protagonist"],
    ["World system", "world_system"],
    ["Central conflict", "central_conflict"],
    ["Core theme", "core_theme"],
    ["Style charter", "style_charter"],
  ]);
  const GAINS_LABEL = "What it gives the story";
  const COSTS_LABEL = "What it costs or risks";
  const STALE_NOTE = " (answers changed since this was judged)";

  const trimmed = (value) => String(value == null ? "" : value).trim();

  /* The snapshot's answers as written ("" when blank); the export fills blanks in. */
  function blueprintSnapshot(project) {
    return SNAPSHOT.map(([label, questionId]) => [label, answerText(project.answers || {}, questionId)]);
  }

  function alternativesCount(count) {
    return count === 1 ? "1 alternative" : `${count} alternatives`;
  }

  /*
   * The master blueprint as data: the export, the print view, and the
   * blueprint page all render it. Port of exports.blueprint_document.
   * `blueprint` is web/blueprint.json: { sections, checks }.
   */
  function blueprintDocument(project, questions, stages, blueprint) {
    const answers = project.answers || {};
    const states = project.question_states || {};
    const comparisons = project.comparisons || {};
    const ideas = project.ideas || [];
    const byId = new Map(questions.map((question) => [question.question_id, question]));
    const stageLabels = new Map(stages.map((stage) => [stage.title, stage.label]));
    const checks = (blueprint && blueprint.checks) || [];

    const entry = (questionId) => {
      const question = byId.get(questionId);
      const state = effectiveState(question, states);
      const comparison = comparisons[questionId] || {};
      const alternatives = (comparison.alternatives || []).map((item) => ({
        id: item.id,
        text: trimmed(item.text),
        gains: trimmed(item.gains),
        costs: trimmed(item.costs),
      }));
      return {
        question_id: questionId,
        label: question.label,
        prompt: question.prompt,
        stage: stageLabels.get(question.section),
        answer: answerText(answers, questionId),
        planning_level: state.planning_level,
        certainty: state.certainty,
        settled: isSettled(question, answers, states),
        gains: trimmed(comparison.gains),
        costs: trimmed(comparison.costs),
        alternatives: alternatives.filter((item) => item.text || item.gains || item.costs),
      };
    };

    const reviews = checks.map((check) => [check, checkReview(check, project)]);
    const sections = ((blueprint && blueprint.sections) || []).map((section) => {
      const part = { ...section, entries: section.questions.filter((id) => byId.has(id)).map(entry) };
      if (section.id === "integration") {
        part.subplot_ideas = ideas.filter((idea) => ideaFate(idea) === "subplot").map((idea) => trimmed(idea.text));
      } else if (section.id === "unresolved") {
        part.tensions = reviews
          .filter(([, review]) => review.status === "tension")
          .map(([check, review]) => ({ check_id: check.id, title: check.title, note: review.note, stale: review.stale }));
        part.open_choices = questions
          .map((question) => entry(question.question_id))
          .filter((item) => item.alternatives.length && !item.settled)
          .map((item) => ({ question_id: item.question_id, label: item.label, count: item.alternatives.length }));
      } else if (section.id === "rules") {
        part.checks = reviews
          .filter(([, review]) => review.status !== "unchecked" && review.status !== "tension")
          .map(([check, review]) => ({
            check_id: check.id,
            title: check.title,
            status: review.status,
            status_label: CHECK_STATUS_LABELS[review.status],
            note: review.note,
            stale: review.stale,
          }));
      }
      return part;
    });

    const placedIn = (idea) => {
      const question = byId.get(idea.question_id || "");
      return question && PLACED_FATES.includes(ideaFate(idea)) ? question.label : "";
    };
    return {
      title: normalizeTitle(project.title),
      snapshot: blueprintSnapshot(project).map(([label, value]) => [label, value || "Not yet defined"]),
      sections,
      report: assess(project, questions, stages, checks),
      ideas: ideas.map((idea) => ({
        id: idea.id,
        category: idea.category,
        fate: ideaFate(idea),
        fate_label: IDEA_FATE_LABELS[ideaFate(idea)],
        placed_in: placedIn(idea),
        text: trimmed(idea.text),
      })),
      materials: (project.materials || []).map((material) => ({
        category: material.category,
        status_label: planningLabel(material.status),
        source: trimmed(material.source),
        text: trimmed(material.text),
      })),
      method: stages.map((stage) => [stage.title, stage.sources]),
    };
  }

  function entryMarkdown(entry) {
    const lines = [
      `### ${entry.label}`,
      "",
      entry.answer || "Not yet answered.",
      "",
      `_${planningLabel(entry.planning_level)} · ${planningLabel(entry.certainty)}_`,
      "",
    ];
    const tradeoffs = [[GAINS_LABEL, entry.gains], [COSTS_LABEL, entry.costs]]
      .filter(([, text]) => text)
      .map(([label, text]) => markdownListItem(`${label}: ${text}`, ""));
    if (tradeoffs.length) lines.push(...tradeoffs, "");
    if (entry.alternatives.length) {
      lines.push("Alternatives considered:", "");
      entry.alternatives.forEach((alternative) => {
        lines.push(markdownListItem(alternative.text || "Not yet described.", ""));
        [[GAINS_LABEL, alternative.gains], [COSTS_LABEL, alternative.costs]].forEach(([label, text]) => {
          if (text) lines.push(markdownListItem(`${label}: ${text}`, "  "));
        });
      });
      lines.push("");
    }
    return lines;
  }

  function judgedMarkdown(title, note, stale) {
    const lines = [markdownListItem(title + (stale ? STALE_NOTE : ""), "")];
    if (note) lines.push(markdownListItem(note, "  "));
    return lines;
  }

  // Port of exports.build_markdown (Python); a test keeps the two identical.
  function buildMarkdown(project, questions, stages, blueprint) {
    const document = blueprintDocument(project, questions, stages, blueprint);
    const lines = [`# ${document.title}`, "", "## Project Snapshot", ""];
    document.snapshot.forEach(([label, value]) => lines.push(markdownListItem(`${label}: ${value}`, "")));
    lines.push("");
    document.sections.forEach((section) => {
      lines.push(`## ${section.number}. ${section.title}`, "");
      section.entries.forEach((entry) => lines.push(...entryMarkdown(entry)));
      if (section.subplot_ideas && section.subplot_ideas.length) {
        lines.push("### Ideas developed into subplots", "", ...section.subplot_ideas.map((text) => markdownListItem(text, "")), "");
      }
      if (section.tensions && section.tensions.length) {
        lines.push("### Tensions to resolve", "");
        section.tensions.forEach((tension) => lines.push(...judgedMarkdown(tension.title, tension.note, tension.stale)));
        lines.push("");
      }
      if (section.open_choices && section.open_choices.length) {
        lines.push("### Choices still open", "");
        section.open_choices.forEach((choice) => lines.push(`- ${choice.label}: ${alternativesCount(choice.count)} under consideration`));
        lines.push("");
      }
      if (section.checks && section.checks.length) {
        lines.push("### Consistency checks", "");
        section.checks.forEach((check) => lines.push(...judgedMarkdown(`${check.title} — ${check.status_label}`, check.note, check.stale)));
        lines.push("");
      }
      if (section.id === "checklist") lines.push(...checklistLines(document.report), "");
    });
    lines.push(...readinessLines(document.report), "");
    if (document.ideas.length) {
      lines.push("## Appendix: Idea inbox", "");
      document.ideas.forEach((idea) => {
        lines.push(`### ${idea.category} — ${idea.fate_label}`, "");
        if (idea.placed_in) lines.push(`Placed in: ${idea.placed_in}`, "");
        lines.push(idea.text, "");
      });
    }
    if (document.materials.length) {
      lines.push("## Appendix: Original materials", "");
      document.materials.forEach((material) => {
        lines.push(`### ${material.category} — ${material.status_label}`, "", `Source: ${material.source}`, "", material.text, "");
      });
    }
    lines.push("## Appendix: Planning method and sources", "");
    document.method.forEach(([title, sources]) => lines.push(`- ${title}: ${sources}`));
    return lines.join("\n") + "\n";
  }

  // --- Unsaved drafts (app.js keeps one per writing field) -------------------

  const COMPARISON_PARTS = Object.freeze(["text", "gains", "costs"]);

  /*
   * The value a draft field has in a project: "title", "answer:<id>", "idea:<id>",
   * "comparison:<question>:gains|costs" (trade-offs of the current answer),
   * "comparison:<question>:<alternative>:text|gains|costs", or "check:<id>" (a
   * consistency note). Undefined when the field's item no longer exists.
   */
  function draftFieldValue(project, field) {
    if (field === "title") return String(project.title == null ? "" : project.title);
    if (field.startsWith("answer:")) {
      const answers = project.answers || {};
      const value = answers[field.slice("answer:".length)];
      return value == null ? "" : String(value);
    }
    if (field.startsWith("idea:")) {
      const idea = (project.ideas || []).find((item) => item.id === field.slice("idea:".length));
      return idea ? String(idea.text) : undefined;
    }
    if (field.startsWith("comparison:")) {
      const [, questionId, ...rest] = field.split(":");
      const comparison = (project.comparisons || {})[questionId];
      if (rest.length === 1 && (rest[0] === "gains" || rest[0] === "costs")) {
        return comparison ? String(comparison[rest[0]] || "") : "";
      }
      if (rest.length === 2 && COMPARISON_PARTS.includes(rest[1])) {
        const alternative = comparison && (comparison.alternatives || []).find((item) => item.id === rest[0]);
        return alternative ? String(alternative[rest[1]] || "") : undefined;
      }
      return undefined;
    }
    if (field.startsWith("check:")) {
      const check = (project.consistency || {})[field.slice("check:".length)];
      return check ? String(check.note || "") : "";
    }
    return undefined;
  }

  function applyDraftField(project, field, value, knownQuestionIds, knownCheckIds) {
    if (field === "title") {
      if (!value.trim()) return false;
      project.title = value;
      return true;
    }
    if (field.startsWith("answer:")) {
      const questionId = field.slice("answer:".length);
      if (!knownQuestionIds.has(questionId)) return false;
      project.answers = project.answers || {};
      project.answers[questionId] = value;
      const decision = (project.question_states || {})[questionId];
      // Like typing it: a changed answer is no longer settled.
      if (decision && decision.certainty === "settled") decision.certainty = "provisional";
      return true;
    }
    if (field.startsWith("idea:")) {
      const idea = (project.ideas || []).find((item) => item.id === field.slice("idea:".length));
      if (!idea || !value.trim()) return false;
      idea.text = value;
      return true;
    }
    if (field.startsWith("comparison:")) {
      const [, questionId, ...rest] = field.split(":");
      if (!knownQuestionIds.has(questionId)) return false;
      project.comparisons = project.comparisons || {};
      if (rest.length === 1 && (rest[0] === "gains" || rest[0] === "costs")) {
        const comparison = project.comparisons[questionId]
          || (project.comparisons[questionId] = { gains: "", costs: "", alternatives: [] });
        comparison[rest[0]] = value;
        return true;
      }
      const comparison = project.comparisons[questionId];
      const alternative = comparison && (comparison.alternatives || []).find((item) => item.id === rest[0]);
      if (rest.length !== 2 || !alternative || !COMPARISON_PARTS.includes(rest[1])) return false;
      alternative[rest[1]] = value;
      return true;
    }
    if (field.startsWith("check:")) {
      const checkId = field.slice("check:".length);
      if (!checkId || (knownCheckIds && !knownCheckIds.has(checkId))) return false;
      project.consistency = project.consistency || {};
      const check = project.consistency[checkId] || (project.consistency[checkId] = { status: "unchecked", note: "", basis: "" });
      check.note = value;
      return true;
    }
    return false;
  }

  /*
   * Reconcile drafts left by a session that closed before its last save with the
   * project as stored now. A draft typed on the stored revision is applied (it
   * was simply not saved yet); a draft that predates a newer save is returned
   * for review instead of overwriting that save; a draft the project already
   * contains is discarded. Mutates `project`. The capture box draft ("capture")
   * is not part of the project and is left to the caller.
   */
  function reconcileDrafts(project, records, knownQuestionIds, knownCheckIds) {
    const known = knownQuestionIds instanceof Set ? knownQuestionIds : new Set(knownQuestionIds || []);
    let checks = null;
    if (knownCheckIds) checks = knownCheckIds instanceof Set ? knownCheckIds : new Set(knownCheckIds);
    const revision = Number.isInteger(project.revision) ? project.revision : 0;
    const result = { applied: [], review: [], discard: [] };
    (records || []).forEach((record) => {
      if (!record || typeof record.field !== "string" || record.field === "capture") return;
      const value = record.value == null ? "" : String(record.value);
      const current = draftFieldValue(project, record.field);
      if (current === value) {
        result.discard.push(record);
        return;
      }
      if (current !== undefined && record.baseRevision === revision && applyDraftField(project, record.field, value, known, checks)) {
        result.applied.push(record);
        return;
      }
      if (value.trim()) result.review.push(record);
      else result.discard.push(record);
    });
    return result;
  }

  // --- Sign-in links (accounts through Supabase) -------------------------------

  /*
   * Read the address a sign-in returns to: `page` itself followed by ?code=…
   * (and Supabase's sb_flow_id), or ?error=…/#error=… when it failed. Returns
   * { code, flowId, error }, or null when `url` is not a return to `page`.
   */
  function parseAuthCallback(url, page) {
    if (typeof url !== "string" || typeof page !== "string" || !page || !url.startsWith(page)) return null;
    const rest = url.slice(page.length);
    if (rest && !/^\/?[?#]/.test(rest) && rest !== "/") return null;
    const hashAt = rest.indexOf("#");
    const query = (hashAt >= 0 ? rest.slice(0, hashAt) : rest).replace(/^\/?\??/, "");
    const fragment = hashAt >= 0 ? rest.slice(hashAt + 1) : "";
    const params = new URLSearchParams(query);
    const hashParams = new URLSearchParams(fragment);
    const pick = (name) => params.get(name) || hashParams.get(name) || "";
    return {
      code: params.get("code") || "",
      flowId: params.get("sb_flow_id") || "",
      error: pick("error_description") || pick("error"),
    };
  }

  return Object.freeze({
    LIMITS,
    DEFAULT_TITLE,
    UNTITLED_TITLE,
    IDEA_CATEGORIES,
    MATERIAL_STATUSES,
    PLANNING_LEVELS,
    CERTAINTIES,
    THEMES,
    IDEA_FATES,
    IDEA_FATE_LABELS,
    PLACED_FATES,
    SET_ASIDE_FATES,
    CHECK_STATUSES,
    CHECK_STATUS_LABELS,
    GAINS_LABEL,
    COSTS_LABEL,
    emptyProject,
    ideaFate,
    normalizeTitle,
    planningLabel,
    answerText,
    effectiveState,
    countsTowardProgress,
    isSettled,
    progress,
    stageComplete,
    isOpenDecision,
    isOpenMaterial,
    blockedDependencies,
    utf8Length,
    splitText,
    validationError,
    buildMarkdown,
    blueprintDocument,
    blueprintSnapshot,
    alternativesCount,
    assess,
    checkBasis,
    checkReview,
    readinessVerdict,
    dimensionLine,
    otherOpenLine,
    toReviewLine,
    unplacedIdeasLine,
    addressEntries,
    checklistLines,
    readinessMarkdown,
    READINESS_SECTIONS,
    PLANNING_LEVEL_HELP,
    CERTAINTY_HELP,
    categoriesForStage,
    categoryForStage,
    nextStageIndex,
    hasContent,
    mergeProjects,
    stableHash,
    draftFieldValue,
    reconcileDrafts,
    parseAuthCallback,
  });
});
