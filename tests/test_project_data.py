"""The saved project format: idea fates, weighed alternatives, and consistency judgments."""
from __future__ import annotations

import pytest

from novel_architect import collapse_whitespace, trim
from project_data import (
    MAX_ALTERNATIVES,
    MAX_ANSWER_LENGTH,
    MAX_NOTE_LENGTH,
    new_project_data,
    validate_project_data,
)


def idea(**changes):
    return {"id": "i1", "text": "A storm keeps the ferry away", "category": "Story", **changes}


def test_projects_saved_before_these_features_load_with_empty_defaults():
    data = validate_project_data({"title": "Older", "answers": {}, "ideas": [idea()]})
    assert data["comparisons"] == {}
    assert data["consistency"] == {}
    assert data["ideas"] == [{**idea(), "fate": "open", "question_id": ""}]
    assert new_project_data()["comparisons"] == {}
    assert new_project_data()["consistency"] == {}


def test_an_idea_keeps_its_fate_and_where_it_was_placed():
    data = validate_project_data(
        {
            "ideas": [
                idea(id="a", fate="used", question_id="story_identity"),
                idea(id="b", fate="subplot", question_id="subplots"),
                idea(id="c", fate="removed", question_id="a_question_this_version_does_not_know"),
            ]
        }
    )
    assert [(item["fate"], item["question_id"]) for item in data["ideas"]] == [
        ("used", "story_identity"),
        ("subplot", "subplots"),
        ("removed", ""),
    ], "a link to a question this version does not know is dropped, not an error"


@pytest.mark.parametrize(
    ("changes", "message"),
    [
        ({"fate": "lost"}, "Unknown idea fate"),
        ({"question_id": 7}, "question link"),
        ({"question_id": "x" * 101}, "question link"),
    ],
)
def test_invalid_idea_fates_are_rejected(changes, message):
    with pytest.raises(ValueError, match=message):
        validate_project_data({"ideas": [idea(**changes)]})


def test_alternatives_and_trade_offs_are_kept_exactly_as_typed():
    comparison = {
        "gains": " Pace that never lets up\n",
        "costs": "",
        "alternatives": [{"id": "a1", "text": "  Tell it backwards  ", "gains": "", "costs": "Harder to follow"}],
    }
    data = validate_project_data({"comparisons": {"genre": comparison, "a_retired_question": comparison}})
    assert data["comparisons"] == {"genre": comparison}, "kept as typed; an unknown question's notes are dropped"
    partial = validate_project_data({"comparisons": {"genre": {"alternatives": [{"id": "a1"}]}}})
    assert partial["comparisons"]["genre"] == {
        "gains": "",
        "costs": "",
        "alternatives": [{"id": "a1", "text": "", "gains": "", "costs": ""}],
    }
    surrogate = validate_project_data({"comparisons": {"genre": {"gains": "broken \ud800 text"}}})
    assert surrogate["comparisons"]["genre"]["gains"] == "broken � text"


@pytest.mark.parametrize(
    ("comparisons", "message"),
    [
        ([], "Comparisons must be a JSON object"),
        ({"genre": "text"}, "Invalid comparison entry"),
        ({"genre": {"alternatives": "none"}}, f"at most {MAX_ALTERNATIVES} alternatives"),
        ({"genre": {"alternatives": [{"id": f"a{index}"} for index in range(MAX_ALTERNATIVES + 1)]}}, "at most 6 alternatives"),
        ({"genre": {"alternatives": ["text"]}}, "Each alternative must be a JSON object"),
        ({"genre": {"alternatives": [{"text": "No id"}]}}, "Each alternative must have a valid id"),
        ({"genre": {"gains": 3}}, "A trade-off note must be text"),
        ({"genre": {"costs": "x" * (MAX_NOTE_LENGTH + 1)}}, "A trade-off note must be at most 5,000 characters"),
        ({"genre": {"alternatives": [{"id": "a", "text": "x" * (MAX_ANSWER_LENGTH + 1)}]}}, "An alternative must be at most"),
    ],
)
def test_invalid_comparisons_are_rejected_with_a_reason(comparisons, message):
    with pytest.raises(ValueError, match=message):
        validate_project_data({"comparisons": comparisons})


def test_consistency_judgments_are_kept_and_unknown_checks_dropped():
    data = validate_project_data(
        {
            "consistency": {
                "theme_and_change": {"status": "tension", "note": " Letting go contradicts loyalty. ", "basis": "1kea7kk"},
                "genre_and_tone": {},
                "a_retired_check": {"status": "consistent", "note": "Gone", "basis": ""},
            }
        }
    )
    assert data["consistency"] == {
        "theme_and_change": {"status": "tension", "note": " Letting go contradicts loyalty. ", "basis": "1kea7kk"},
        "genre_and_tone": {"status": "unchecked", "note": "", "basis": ""},
    }


@pytest.mark.parametrize(
    ("consistency", "message"),
    [
        ([], "Consistency checks must be a JSON object"),
        ({"theme_and_change": "fine"}, "Invalid consistency check"),
        ({"theme_and_change": {"status": "maybe"}}, "Unknown consistency check status"),
        ({"theme_and_change": {"basis": 12}}, "Invalid consistency check record"),
        ({"theme_and_change": {"basis": "x" * 101}}, "Invalid consistency check record"),
        ({"theme_and_change": {"note": "x" * (MAX_NOTE_LENGTH + 1)}}, "A consistency note must be at most 5,000"),
    ],
)
def test_invalid_consistency_judgments_are_rejected_with_a_reason(consistency, message):
    with pytest.raises(ValueError, match=message):
        validate_project_data({"consistency": consistency})


def test_text_is_trimmed_and_collapsed_the_way_the_browser_does_it():
    # JavaScript's trim() removes U+FEFF and keeps U+001F and U+0085; Python's strip() does the opposite.
    assert trim("﻿　 A keeper \x85") == "A keeper \x85"
    assert trim("\x1f") == "\x1f"
    assert trim(None) == ""
    assert collapse_whitespace("﻿The Quiet\t\tArchive\x1f") == "The Quiet Archive\x1f"
    assert validate_project_data({"title": " ﻿ The　Archive "})["title"] == "The Archive"
    assert validate_project_data({"title": "﻿  "})["title"] == "Untitled novel"
    stored = validate_project_data({"ideas": [idea(text="﻿ A lighthouse \x1f")]})
    assert stored["ideas"][0]["text"] == "A lighthouse \x1f"
    with pytest.raises(ValueError, match="Each idea must contain"):
        validate_project_data({"ideas": [idea(text="﻿ 　")]})
