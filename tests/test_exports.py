"""Markdown and PDF exports, and consistency between the Python and browser implementations."""
from __future__ import annotations

import json
import random
import re
import shutil
import subprocess

import pytest

import generate_static_assets
import project_data
from config import PROJECT_ROOT
from exports import build_markdown, build_pdf, has_cjk, pdf_markup
from novel_architect import build_planning_stages, consistency_checks, question_catalog
from project_data import validate_project_data
from readiness import check_basis


RICH_ANSWERS = {
    "story_identity": "Line one\nLine two\n\n- a list inside the answer",
    "protagonist": "林黛玉 — émigré; Пушкин",
    "genre": "Literary fantasy",
    "deferred_decisions": "   ",
    "atmosphere": "Salt, fog, and lamp oil.",
    "readiness_assessment": "Close: the opening is clear, the ending is not.",
    "core_theme": "Can a record be kind?",
    "character_change": "She learns to let a secret stand.\r\nOr fails to.",
    "inciting_pressure": "The archive is sold.",
    "central_conflict": "Keep the records or keep her sister.",
}
CHECKS = {check["id"]: check for check in consistency_checks()}
RICH_PROJECT = {
    "title": "  The   Quiet Archive ",
    "answers": RICH_ANSWERS,
    "question_states": {
        "story_identity": {"planning_level": "intentionally_unknown", "certainty": "settled"},
        "genre": {"planning_level": "essential", "certainty": "provisional"},
        "protagonist": {"planning_level": "essential", "certainty": "settled"},
        "chapter_pacing": {"planning_level": "deferred", "certainty": "needs_work"},
        "atmosphere": {"planning_level": "important", "certainty": "provisional"},
    },
    "ideas": [
        {"id": "i1", "text": "An idea\nwith two lines", "category": "Tone & style"},
        {"id": "i2", "text": "Twin archivists", "category": "Character", "fate": "subplot", "question_id": "subplots"},
        {"id": "i3", "text": "A lighthouse", "category": "World", "fate": "adapted", "question_id": "world_system"},
        {"id": "i4", "text": "A heist", "category": "Plot", "fate": "another_work", "question_id": "genre"},
    ],
    "materials": [
        {"id": "m1", "text": "The harbor closes at dusk.", "category": "World", "status": "intentionally_unknown", "source": "notes.md"}
    ],
    "comparisons": {
        "character_change": {
            "gains": "An earned ending\nthat costs her something",
            "costs": "A slow first act",
            "alternatives": [
                {"id": "a1", "text": "She refuses to change.\n\nShe pays for it.", "gains": "Tragedy", "costs": "Bleak"},
                {"id": "a2", "text": "", "gains": "", "costs": ""},
            ],
        },
        "plot_architecture": {"gains": "", "costs": "", "alternatives": [{"id": "a3", "text": "Three acts", "gains": "", "costs": ""}]},
    },
    "consistency": {
        "theme_and_change": {
            "status": "consistent",
            "note": "Her secret is the theme’s test.",
            "basis": check_basis(CHECKS["theme_and_change"], RICH_ANSWERS),
        },
        "genre_and_tone": {"status": "intentional", "note": "", "basis": "outdated"},
        "change_and_climax": {"status": "tension", "note": "The climax resolves by luck.", "basis": ""},
    },
    "theme": "light",
}


def test_the_export_is_the_fourteen_part_master_blueprint():
    markdown = build_markdown(validate_project_data(RICH_PROJECT))
    assert markdown.startswith("# The Quiet Archive\n\n## Project Snapshot\n\n")
    # Multi-line answers stay inside their snapshot list item.
    assert "- Premise: Line one\n  Line two\n\n  - a list inside the answer\n" in markdown
    sections = re.findall(r"^## (\d+)\. (.+)$", markdown, flags=re.MULTILINE)
    assert [number for number, _ in sections] == [str(number) for number in range(1, 15)]
    assert sections[0][1] == "Novel identity and premise"
    assert sections[11][1] == "Unresolved questions and intentionally deferred decisions"
    assert sections[13][1] == "Checklist of requirements before drafting"
    # Each decision appears under its section with its own status, never with "Intentionally_Unknown".
    assert "### Story statement\n\nLine one\nLine two\n\n- a list inside the answer\n\n_Intentionally Unknown · Settled_\n" in markdown
    assert "### Genre and conventions\n\nLiterary fantasy\n\n_Essential · Provisional_\n" in markdown
    assert "Intentionally_Unknown" not in markdown
    # The checklist comes before the final assessment (readme §7).
    assert markdown.index("## 14. Checklist") < markdown.index("## Ready to Write Chapter One?")


def test_alternatives_are_shown_with_their_trade_offs():
    markdown = build_markdown(validate_project_data(RICH_PROJECT))
    arc = markdown[markdown.index("### Character arc"):markdown.index("### Opposition")]
    assert arc.startswith("### Character arc\n\nShe learns to let a secret stand.\r\nOr fails to.\n\n_Essential · Needs Work_\n\n")
    assert "- What it gives the story: An earned ending\n  that costs her something\n- What it costs or risks: A slow first act\n" in arc
    assert (
        "Alternatives considered:\n\n- She refuses to change.\n\n  She pays for it.\n"
        "  - What it gives the story: Tragedy\n  - What it costs or risks: Bleak\n"
    ) in arc
    assert arc.count("\n- ") == 3, "two trade-offs and one alternative: the empty alternative is left out"
    assert "Not yet described" not in arc
    unresolved = markdown[markdown.index("## 12."):markdown.index("## 13.")]
    assert "### Choices still open\n\n- Character arc: 1 alternative under consideration\n- Plot architecture: 1 alternative under consideration\n" in unresolved


def test_consistency_judgments_and_idea_fates_are_recorded():
    markdown = build_markdown(validate_project_data(RICH_PROJECT))
    unresolved = markdown[markdown.index("## 12."):markdown.index("## 13.")]
    assert "### Tensions to resolve\n\n- Does the climax depend on the change? (answers changed since this was judged)\n  - The climax resolves by luck.\n" in unresolved
    rules = markdown[markdown.index("## 13."):markdown.index("## 14.")]
    assert "- Does the protagonist’s change test the theme? — They fit together\n  - Her secret is the theme’s test.\n" in rules
    assert "- Do genre, tone, and style describe the same book? — Deliberate tension (answers changed since this was judged)\n" in rules
    checklist = markdown[markdown.index("## 14."):markdown.index("## Ready to Write")]
    assert checklist.rstrip().endswith("- [ ] Consistency: Does the climax depend on the change?")
    integration = markdown[markdown.index("## 8."):markdown.index("## 9.")]
    assert "### Ideas developed into subplots\n\n- Twin archivists\n" in integration
    inbox = markdown[markdown.index("## Appendix: Idea inbox"):]
    assert "### Tone & style — Not placed yet\n\nAn idea\nwith two lines\n" in inbox
    assert "### World — Adapted\n\nPlaced in: Setting\n\nA lighthouse\n" in inbox
    assert "### Plot — Saved for another work\n\nA heist\n" in inbox, "only placed ideas name where they went"
    assert "### World — Intentionally Unknown\n\nSource: notes.md\n\nThe harbor closes at dusk.\n" in markdown


def test_markdown_ends_with_the_readme_completion_standard():
    markdown = build_markdown(validate_project_data(RICH_PROJECT))
    readiness = markdown[markdown.index("## Ready to Write Chapter One?"):markdown.index("## Appendix")]
    assert readiness.startswith(
        "## Ready to Write Chapter One?\n\nNot yet: 16 of 18 essential decisions are still open, "
        "and 1 tension between decisions needs resolving. "
    )
    assert "- Character: 1 of 3 essential decisions settled" in readiness
    assert "### Address before drafting" in readiness
    assert "- Consistency: Does the climax depend on the change?\n" in readiness
    assert "### Monitor while drafting\n\n- Tone, voice & style: What should it feel like to inhabit this world?" in readiness
    assert "### Discover through drafting\n\n- Scenes & chapters:" in readiness
    assert "### Intentionally unknown\n\n- Story identity: What is happening in this story" in readiness
    assert "2 ideas in your inbox have not been placed yet" not in readiness
    assert "1 idea in your inbox has not been placed yet" in readiness
    # Both of its decisions are answered and it has not been judged. genre_and_tone changed since it
    # was judged but is not counted: two of the answers it compares are still blank.
    assert "1 consistency check is ready for a look" in readiness
    assert "### Your assessment\n\nClose: the opening is clear, the ending is not." in readiness
    checklist = markdown[markdown.index("## 14."):]
    assert "- [x] Characters: Who carries the story?" in checklist
    assert "- [ ] Reader promise: Which genre or combination" in checklist
    # Every stage credits its sources (readme.txt §2).
    method = markdown[markdown.index("## Appendix: Planning method and sources"):]
    assert method.count("\n- Stage ") == 10
    assert "Lisa Cron (Story Genius)" in method and "K.M. Weiland" in method and "Jessica Brody" in method
    assert markdown.endswith(".\n") and not markdown.endswith("\n\n")


def test_pdf_embeds_unicode_fonts_and_keeps_cjk_text():
    # Regression: every non-Latin character used to be drawn as a black box.
    pdf = build_pdf(validate_project_data(RICH_PROJECT))
    assert pdf.startswith(b"%PDF")
    fonts = set(re.findall(rb"/BaseFont /([A-Za-z0-9+_-]+)", pdf))
    assert any(font.endswith(b"+DejaVuSans") for font in fonts), fonts  # embedded subset of the bundled font
    assert b"STSong-Light" in fonts
    assert b"Helvetica" not in fonts


def test_pdf_markup_escapes_and_switches_fonts():
    assert pdf_markup("a < b & c") == "a &lt; b &amp; c"
    assert pdf_markup("中文 text") == '<font name="STSong-Light">中文</font> text'
    assert pdf_markup("日本語のテキスト").startswith('<font name="HeiseiKakuGo-W5">')
    assert pdf_markup("한국어") == '<font name="HYGothic-Medium">한국어</font>'
    assert pdf_markup("line\nbreak") == "line<br/>break"
    assert has_cjk("Plain English") is False


@pytest.mark.parametrize("length", [5_000, 100_000])
def test_pdf_handles_long_unbroken_text(length):
    data = validate_project_data({"title": "Long", "answers": {"story_identity": "x" * length, "protagonist": "字" * 3000}})
    assert build_pdf(data).startswith(b"%PDF")


def test_static_json_matches_the_generator():
    for name, content in generate_static_assets.render().items():
        committed = (PROJECT_ROOT / "web" / name).read_text(encoding="utf-8")
        assert committed == content, f"web/{name} is stale: run python generate_static_assets.py"


node = shutil.which("node")


def run_node(script: str, payload: object) -> str:
    # Bytes, not text mode: text mode would turn the "\r\n" in answers into "\n".
    result = subprocess.run(
        [node, "-e", script],
        input=json.dumps(payload).encode("utf-8"),
        capture_output=True,
        check=True,
        cwd=PROJECT_ROOT,
    )
    return result.stdout.decode("utf-8")


@pytest.mark.skipif(node is None, reason="Node.js is required for the browser-logic comparison")
def test_browser_markdown_matches_the_server_export():
    data = validate_project_data(RICH_PROJECT)
    script = (
        "const logic = require('./web/planner-logic.js');"
        "let input = ''; process.stdin.on('data', (c) => input += c);"
        "process.stdin.on('end', () => { const p = JSON.parse(input);"
        "process.stdout.write(logic.buildMarkdown(p.project, p.questions, p.stages, p.blueprint)); });"
    )
    payload = {
        "project": data,
        "questions": question_catalog(),
        "stages": build_planning_stages(),
        "blueprint": generate_static_assets.blueprint(),
    }
    browser = run_node(script, payload)
    assert browser == build_markdown(data)
    # The same when the browser holds a project the server never normalized (the static site).
    raw = {**RICH_PROJECT, "title": "The Quiet Archive"}
    raw_browser = run_node(script, {**payload, "project": raw})
    assert raw_browser == build_markdown(validate_project_data(RICH_PROJECT))


# Characters on which Python and JavaScript disagree unless told otherwise: what
# counts as whitespace (str.strip vs String.trim), what ends a line, and text
# outside the Basic Multilingual Plane.
TRICKY = [
    "a", "Z", "é", "林", "😀", " ", "  ", "\n", "\r\n", "\r", "\t", "\v", "\f", "\x1c", "\x1d", "\x1e", "\x1f",
    "\x85", "\xa0", "\u2028", "\u2029", "\u3000", "\ufeff", "- ", "# ", "_", "*",
]


def tricky_text(rng, longest=14):
    return "".join(rng.choice(TRICKY) for _ in range(rng.randint(0, longest)))


def random_project(rng):
    questions = question_catalog()
    checks = consistency_checks()
    ids = [question["question_id"] for question in questions]
    answers = {question_id: tricky_text(rng) for question_id in rng.sample(ids, rng.randint(0, len(ids)))}
    states = {
        question_id: {
            "planning_level": rng.choice(project_data.PLANNING_LEVELS),
            "certainty": rng.choice(project_data.CERTAINTIES),
        }
        for question_id in rng.sample(ids, rng.randint(0, 12))
    }
    comparisons = {
        question_id: {
            "gains": tricky_text(rng),
            "costs": tricky_text(rng),
            "alternatives": [
                {"id": f"a{index}", "text": tricky_text(rng), "gains": tricky_text(rng), "costs": tricky_text(rng)}
                for index in range(rng.randint(0, 3))
            ],
        }
        for question_id in rng.sample(ids, rng.randint(0, 5))
    }
    consistency = {
        check["id"]: {
            "status": rng.choice(project_data.CHECK_STATUSES),
            "note": tricky_text(rng),
            # Either judged on these very answers, or before they changed.
            "basis": check_basis(check, answers) if rng.random() < 0.6 else "earlier",
        }
        for check in rng.sample(checks, rng.randint(0, len(checks)))
    }
    ideas = [
        {
            "id": f"i{index}",
            "text": "Idea " + tricky_text(rng),
            "category": rng.choice(project_data.IDEA_CATEGORIES),
            "fate": rng.choice(project_data.IDEA_FATES),
            "question_id": rng.choice(ids + [""]),
        }
        for index in range(rng.randint(0, 4))
    ]
    materials = [
        {
            "id": f"m{index}",
            "text": "Note " + tricky_text(rng),
            "category": rng.choice(project_data.IDEA_CATEGORIES),
            "status": rng.choice(project_data.MATERIAL_STATUSES),
            "source": "file " + tricky_text(rng, 4),
        }
        for index in range(rng.randint(0, 2))
    ]
    return {
        "title": tricky_text(rng),
        "answers": answers,
        "question_states": states,
        "ideas": ideas,
        "materials": materials,
        "comparisons": comparisons,
        "consistency": consistency,
        "theme": "dark",
    }


@pytest.mark.skipif(node is None, reason="Node.js is required for the browser-logic comparison")
def test_browser_and_server_exports_agree_on_awkward_text():
    rng = random.Random(20261212)
    raw = [random_project(rng) for _ in range(60)]
    validated = [validate_project_data(project) for project in raw]
    script = (
        "const logic = require('./web/planner-logic.js');"
        "let input = ''; process.stdin.on('data', (c) => input += c);"
        "process.stdin.on('end', () => { const p = JSON.parse(input);"
        "process.stdout.write(JSON.stringify(p.projects.map((project) =>"
        " logic.buildMarkdown(project, p.questions, p.stages, p.blueprint)))); });"
    )
    payload = {
        "projects": validated + raw,
        "questions": question_catalog(),
        "stages": build_planning_stages(),
        "blueprint": generate_static_assets.blueprint(),
    }
    browser = json.loads(run_node(script, payload))
    for index, data in enumerate(validated):
        server = build_markdown(data)
        assert browser[index] == server, f"saved project {index} exports differently in the browser"
        # The static site exports what the browser holds, which the server never normalized.
        assert browser[len(validated) + index] == server, f"unsaved project {index} exports differently in the browser"


@pytest.mark.skipif(node is None, reason="Node.js is required for the browser-logic comparison")
def test_browser_limits_match_the_server():
    script = "process.stdout.write(JSON.stringify(require('./web/planner-logic.js')))"
    logic = json.loads(run_node(script, {}))
    assert logic["LIMITS"] == {
        "requestBytes": project_data.MAX_REQUEST_BYTES,
        "title": project_data.MAX_TITLE_LENGTH,
        "answer": project_data.MAX_ANSWER_LENGTH,
        "idea": project_data.MAX_IDEA_LENGTH,
        "material": project_data.MAX_MATERIAL_LENGTH,
        "source": project_data.MAX_SOURCE_LENGTH,
        "items": project_data.MAX_ITEMS,
        "alternatives": project_data.MAX_ALTERNATIVES,
        "note": project_data.MAX_NOTE_LENGTH,
    }
    assert logic["IDEA_CATEGORIES"] == list(project_data.IDEA_CATEGORIES)
    assert logic["MATERIAL_STATUSES"] == list(project_data.MATERIAL_STATUSES)
    assert logic["PLANNING_LEVELS"] == list(project_data.PLANNING_LEVELS)
    assert logic["CERTAINTIES"] == list(project_data.CERTAINTIES)
    assert logic["THEMES"] == list(project_data.THEMES)
    assert logic["IDEA_FATES"] == list(project_data.IDEA_FATES)
    assert logic["IDEA_FATE_LABELS"] == project_data.IDEA_FATE_LABELS
    assert logic["CHECK_STATUSES"] == list(project_data.CHECK_STATUSES)
    assert logic["CHECK_STATUS_LABELS"] == project_data.CHECK_STATUS_LABELS
