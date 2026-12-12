"""The "Ready to Write Chapter One?" assessment and the planner content readme.txt requires."""
from __future__ import annotations

import re

from novel_architect import build_planning_stages, build_question_bank, consistency_checks, question_catalog, trim
from readiness import (
    assess,
    check_basis,
    check_review,
    checklist_lines,
    dimension_line,
    readiness_markdown,
    stable_hash,
    to_review_line,
    unplaced_ideas_line,
    verdict,
)


QUESTIONS = question_catalog()
STAGES = build_planning_stages()
ESSENTIAL = [question for question in QUESTIONS if question["required"]]


def project(answers=None, states=None):
    return {"answers": answers or {}, "question_states": states or {}}


def settle(question_ids, level="essential"):
    return {question_id: {"planning_level": level, "certainty": "settled"} for question_id in question_ids}


def test_a_new_project_is_not_ready_and_lists_every_essential_decision():
    report = assess(project(), QUESTIONS, STAGES)
    assert report["ready"] is False
    assert report["total"] == len(ESSENTIAL)
    assert [entry["question_id"] for entry in report["address"]] == [question["question_id"] for question in ESSENTIAL]
    assert report["other_open"] == len(QUESTIONS) - len(ESSENTIAL)
    assert verdict(report).startswith(f"Not yet: {len(ESSENTIAL)} of {len(ESSENTIAL)} essential decisions are still open.")


def test_settling_every_essential_decision_makes_the_novel_ready():
    ids = [question["question_id"] for question in ESSENTIAL]
    report = assess(project({question_id: "Decided." for question_id in ids}, settle(ids)), QUESTIONS, STAGES)
    assert report["ready"] is True
    assert report["settled"] == report["total"] == len(ESSENTIAL)
    assert all(item["done"] for item in report["checklist"])
    assert verdict(report) == f"Ready: all {len(ESSENTIAL)} essential decisions are settled for now. Keep an eye on the items below while drafting."


def test_deferring_or_keeping_a_question_unknown_is_a_decision_not_a_gap():
    ids = [question["question_id"] for question in ESSENTIAL]
    answers = {question_id: "Decided." for question_id in ids[2:]}
    states = settle(ids[2:])
    states[ids[0]] = {"planning_level": "deferred", "certainty": "needs_work"}
    states[ids[1]] = {"planning_level": "intentionally_unknown", "certainty": "settled"}
    report = assess(project(answers, states), QUESTIONS, STAGES)
    assert report["ready"] is True
    assert [entry["question_id"] for entry in report["discover"]] == [ids[0]]
    assert [entry["question_id"] for entry in report["unknown"]] == [ids[1]]
    assert report["total"] == len(ESSENTIAL) - 1  # deferring removes it from the essentials


def test_each_question_appears_in_at_most_one_list():
    states = {
        "story_identity": {"planning_level": "intentionally_unknown", "certainty": "needs_work"},
        "atmosphere": {"planning_level": "important", "certainty": "provisional"},
        "chapter_pacing": {"planning_level": "deferred", "certainty": "settled"},
    }
    report = assess(project({"atmosphere": "Fog."}, states), QUESTIONS, STAGES)
    listed = [entry["question_id"] for key in ("address", "monitor", "discover", "unknown") for entry in report[key]]
    assert len(listed) == len(set(listed))
    assert "story_identity" in [entry["question_id"] for entry in report["address"]]  # unknown but not yet confirmed
    assert [entry["question_id"] for entry in report["monitor"]] == ["atmosphere"]


def test_wording_handles_singular_and_empty_cases():
    assert dimension_line({"name": "Theme", "settled": 0, "total": 1}) == "Theme: 0 of 1 essential decision settled"
    assert dimension_line({"name": "Theme", "settled": 0, "total": 0}) == "Theme: no essential decisions marked"
    ids = [question["question_id"] for question in ESSENTIAL]
    all_deferred = {question_id: {"planning_level": "deferred", "certainty": "needs_work"} for question_id in ids}
    report = assess(project(states=all_deferred), QUESTIONS, STAGES)
    assert verdict(report).startswith("Ready by your choices")
    assert checklist_lines(report) == ["- No decisions are currently marked essential."]
    assert "### Your assessment\n\nNot yet written.\n" in readiness_markdown(report)



CHECKS = consistency_checks()
THEME_AND_CHANGE = next(check for check in CHECKS if check["id"] == "theme_and_change")


def settled_project(**extra):
    """Every essential decision answered and settled, plus both decisions theme_and_change compares."""
    answers = {question["question_id"]: f"Answer to {question['question_id']}" for question in ESSENTIAL}
    answers.update(core_theme="Can grief be a form of loyalty?", character_change="Mara learns to let the dead go.")
    return {"answers": answers, "question_states": settle([question["question_id"] for question in ESSENTIAL]), **extra}


def test_the_fingerprint_is_32_bit_fnv_1a_over_utf16_written_in_base_36():
    assert int(stable_hash(""), 36) == 0x811C9DC5
    assert int(stable_hash("a"), 36) == 0xE40C292C
    assert int(stable_hash("foobar"), 36) == 0xBF9CF968
    assert stable_hash("😀") != stable_hash("\ufffd"), "a character outside the BMP hashes as its two UTF-16 units"
    answers = {"core_theme": " Loyalty? ", "character_change": "Letting go"}
    assert check_basis(THEME_AND_CHANGE, answers) == stable_hash("Loyalty?\u001eLetting go")


def test_a_judgment_goes_stale_when_a_decision_it_compares_changes():
    answers = {"core_theme": "Loyalty?", "character_change": "Letting go"}
    judged = {"status": "consistent", "note": " Fits. ", "basis": check_basis(THEME_AND_CHANGE, answers)}
    review = check_review(THEME_AND_CHANGE, {"answers": answers, "consistency": {"theme_and_change": judged}})
    assert review == {"status": "consistent", "note": "Fits.", "stale": False, "available": True}
    retyped = {**answers, "character_change": "Letting go\n"}
    assert check_review(THEME_AND_CHANGE, {"answers": retyped, "consistency": {"theme_and_change": judged}})["stale"] is False
    changed = {**answers, "character_change": "Holding on"}
    assert check_review(THEME_AND_CHANGE, {"answers": changed, "consistency": {"theme_and_change": judged}})["stale"] is True
    unjudged = check_review(THEME_AND_CHANGE, {"answers": {"core_theme": "Loyalty?"}})
    assert unjudged == {"status": "unchecked", "note": "", "stale": False, "available": False}


def test_a_tension_between_decisions_blocks_drafting_until_resolved_or_marked_deliberate():
    ready = settled_project()
    available = [check for check in CHECKS if all(trim(ready["answers"].get(question_id)) for question_id in check["questions"])]
    assert THEME_AND_CHANGE in available
    report = assess(ready, QUESTIONS, STAGES, CHECKS)
    assert report["ready"] is True, "checks nobody has looked at yet never block drafting"
    assert report["to_review"] == len(available)
    assert to_review_line(len(available)) in readiness_markdown(report)

    basis = check_basis(THEME_AND_CHANGE, ready["answers"])
    tense = {**ready, "consistency": {"theme_and_change": {"status": "tension", "note": "", "basis": basis}}}
    report = assess(tense, QUESTIONS, STAGES, CHECKS)
    assert report["ready"] is False
    assert report["tensions"] == [{"check_id": "theme_and_change", "title": THEME_AND_CHANGE["title"]}]
    assert report["to_review"] == len(available) - 1
    assert verdict(report) == (
        "Not yet: 1 tension between decisions needs resolving. Resolve it, or mark it as deliberate if the story needs it."
    )
    assert checklist_lines(report)[-1] == f"- [ ] Consistency: {THEME_AND_CHANGE['title']}"
    assert f"### Address before drafting\n\n- Consistency: {THEME_AND_CHANGE['title']}\n" in readiness_markdown(report)

    deliberate = {**ready, "consistency": {"theme_and_change": {"status": "intentional", "note": "", "basis": basis}}}
    report = assess(deliberate, QUESTIONS, STAGES, CHECKS)
    assert report["ready"] is True
    assert report["to_review"] == len(available) - 1

    changed = {**deliberate, "answers": {**ready["answers"], "core_theme": "Is memory a debt?"}}
    assert assess(changed, QUESTIONS, STAGES, CHECKS)["to_review"] == len(available), "a stale judgment needs a new look"


def test_ideas_not_placed_yet_are_counted():
    ideas = [{"fate": "open"}, {}, {"fate": "used"}, {"fate": "subplot"}, {"fate": "another_work"}, {"fate": "removed"}]
    report = assess({"answers": {}, "question_states": {}, "ideas": ideas}, QUESTIONS, STAGES)
    assert report["unplaced_ideas"] == 2
    assert f"\n{unplaced_ideas_line(2)}\n" in readiness_markdown(report)
    assert unplaced_ideas_line(1).startswith("1 idea in your inbox has not been placed yet: use it,")
    assert assess({"answers": {}, "question_states": {}}, QUESTIONS, STAGES)["unplaced_ideas"] == 0

def test_every_question_has_the_guidance_readme_section_5_requires():
    for question in build_question_bank():
        # What is requested, why it matters, prompts, a strong answer, a weak answer and its fix, and what it affects.
        for field in ("definition", "purpose", "guidance", "strong", "weak", "affects"):
            assert getattr(question, field).strip(), f"{question.question_id} has no {field}"
    templates = [question for question in build_question_bank() if question.template]
    assert len(templates) >= 15
    assert any(question.question_id == "style_samples" for question in build_question_bank())


def test_every_stage_credits_its_sources_and_feeds_a_readiness_dimension():
    dimensions = {"Narrative clarity", "Tone & voice", "Theme", "Character", "World & continuity", "Structure"}
    for stage in STAGES:
        assert stage["dimension"] in dimensions
        assert re.search(r"Lisa Cron|Jessica Brody|K\.M\. Weiland|Planner synthesis", stage["sources"]), stage["title"]
    plot = next(stage for stage in STAGES if stage["title"] == "Stage G — Conflict & Plot")
    assert "Where they differ" in plot["sources"]  # readme.txt §2: compare approaches where the authors differ
    assert {stage["dimension"] for stage in STAGES} == dimensions
