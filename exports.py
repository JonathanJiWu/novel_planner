"""Markdown and PDF exports of a validated project document."""
from __future__ import annotations

import logging
import re
import threading
from datetime import datetime, timezone
from io import BytesIO
from typing import Any
from xml.sax.saxutils import escape

from config import PROJECT_ROOT
from novel_architect import (
    blueprint_sections,
    build_planning_stages,
    consistency_checks,
    markdown_list_item,
    planning_label,
    question_catalog,
    trim,
)
from project_data import CHECK_STATUS_LABELS, IDEA_FATE_LABELS
from readiness import (
    SECTIONS,
    address_entries,
    assess,
    check_review,
    checklist_lines,
    dimension_line,
    effective_state,
    is_settled,
    other_open_line,
    readiness_lines,
    to_review_line,
    unplaced_ideas_line,
    verdict,
)


logger = logging.getLogger("novel_architect.exports")
FONT_DIR = PROJECT_ROOT / "fonts"

# CJK text is set in the standard Adobe Asian fonts (referenced by name, not
# embedded): PDF viewers supply them, so the export stays small. Everything else
# uses the bundled DejaVu Sans, which covers Latin, Greek, and Cyrillic.
_CJK_RUN = re.compile(
    "["
    "ᄀ-ᇿ"  # Hangul Jamo
    "⺀-⿟"  # CJK radicals
    "　-〿"  # CJK symbols and punctuation
    "぀-ヿ"  # Hiragana, Katakana
    "㄀-ㇿ"  # Bopomofo, Hangul compatibility Jamo, Kanbun, Katakana extensions
    "㈀-䶿"  # Enclosed CJK, CJK compatibility, Extension A
    "一-鿿"  # CJK unified ideographs
    "ꥠ-꥿"  # Hangul Jamo extended A
    "가-퟿"  # Hangul syllables, Jamo extended B
    "豈-﫿"  # CJK compatibility ideographs
    "︰-﹏"  # CJK compatibility forms
    "＀-￯"  # Half-width and full-width forms
    "]+"
)
_HANGUL = re.compile("[ᄀ-ᇿ㄰-㆏ꥠ-꥿가-퟿]")
_KANA = re.compile("[぀-ヿㇰ-ㇿｦ-ﾟ]")
_CJK_FONTS = {"chinese": "STSong-Light", "japanese": "HeiseiKakuGo-W5", "korean": "HYGothic-Medium"}

_font_lock = threading.Lock()
_fonts: dict[str, str] | None = None


def pdf_fonts() -> dict[str, str]:
    """Register PDF fonts once and return the names used for body and bold text."""
    global _fonts
    with _font_lock:
        if _fonts is not None:
            return _fonts
        from reportlab.pdfbase import pdfmetrics
        from reportlab.pdfbase.cidfonts import UnicodeCIDFont
        from reportlab.pdfbase.ttfonts import TTFont

        fonts = {"regular": "Helvetica", "bold": "Helvetica-Bold"}
        try:
            pdfmetrics.registerFont(TTFont("NovelSans", str(FONT_DIR / "DejaVuSans.ttf")))
            pdfmetrics.registerFont(TTFont("NovelSans-Bold", str(FONT_DIR / "DejaVuSans-Bold.ttf")))
            pdfmetrics.registerFontFamily(
                "NovelSans",
                normal="NovelSans",
                bold="NovelSans-Bold",
                italic="NovelSans",
                boldItalic="NovelSans-Bold",
            )
            fonts = {"regular": "NovelSans", "bold": "NovelSans-Bold"}
        except Exception:  # pragma: no cover - only when the bundled fonts are missing
            logger.warning("Bundled PDF fonts are unavailable; non-Latin text may not render.", exc_info=True)
        for name in _CJK_FONTS.values():
            pdfmetrics.registerFont(UnicodeCIDFont(name))
            pdfmetrics.registerFontFamily(name, normal=name, bold=name, italic=name, boldItalic=name)
        _fonts = fonts
        return fonts


def _cjk_font(run: str, context: str) -> str:
    if _HANGUL.search(run):
        return _CJK_FONTS["korean"]
    if _KANA.search(context):
        return _CJK_FONTS["japanese"]
    return _CJK_FONTS["chinese"]


def has_cjk(text: str) -> bool:
    return bool(_CJK_RUN.search(text))


def pdf_markup(text: str) -> str:
    """Escape author text for a reportlab Paragraph, switching fonts for CJK runs."""
    escaped = escape(text)
    marked = _CJK_RUN.sub(
        lambda match: f'<font name="{_cjk_font(match.group(0), text)}">{match.group(0)}</font>',
        escaped,
    )
    return marked.replace("\n", "<br/>")


# The Project Snapshot at the top of the blueprint: (label, question id).
SNAPSHOT = (
    ("Premise", "story_identity"),
    ("Genre", "genre"),
    ("Reading experience", "reading_experience"),
    ("Intended audience", "target_audience"),
    ("Tone and atmosphere", "tone_atmosphere"),
    ("Protagonist", "protagonist"),
    ("World system", "world_system"),
    ("Central conflict", "central_conflict"),
    ("Core theme", "core_theme"),
    ("Style charter", "style_charter"),
)
# Ideas that found a place in this novel, as opposed to unplaced or set aside.
PLACED_FATES = ("used", "adapted", "repositioned", "subplot")
GAINS_LABEL = "What it gives the story"
COSTS_LABEL = "What it costs or risks"
STALE_NOTE = " (answers changed since this was judged)"


def _text(value: Any) -> str:
    return trim(value)


def readiness_report(data: dict[str, Any]) -> dict[str, Any]:
    return assess(data, question_catalog(), build_planning_stages(), consistency_checks())


def alternatives_count(count: int) -> str:
    return "1 alternative" if count == 1 else f"{count} alternatives"


def blueprint_document(data: dict[str, Any]) -> dict[str, Any]:
    """The master blueprint (readme §7) as data. web/planner-logic.js builds the same document."""
    questions = question_catalog()
    by_id = {question["question_id"]: question for question in questions}
    stages = build_planning_stages()
    stage_labels = {stage["title"]: stage["label"] for stage in stages}
    checks = consistency_checks()
    answers = data.get("answers") or {}
    states = data.get("question_states") or {}
    comparisons = data.get("comparisons") or {}
    ideas = data.get("ideas") or []

    def entry(question_id: str) -> dict[str, Any]:
        question = by_id[question_id]
        state = effective_state(question, states)
        comparison = comparisons.get(question_id) or {}
        alternatives = [
            {"text": _text(item.get("text")), "gains": _text(item.get("gains")), "costs": _text(item.get("costs"))}
            for item in comparison.get("alternatives") or []
        ]
        return {
            "question_id": question_id,
            "label": question["label"],
            "prompt": question["prompt"],
            "stage": stage_labels[question["section"]],
            "answer": _text(answers.get(question_id)),
            "planning_level": state["planning_level"],
            "certainty": state["certainty"],
            "settled": is_settled(question, answers, states),
            "gains": _text(comparison.get("gains")),
            "costs": _text(comparison.get("costs")),
            "alternatives": [item for item in alternatives if item["text"] or item["gains"] or item["costs"]],
        }

    reviews = [(check, check_review(check, data)) for check in checks]
    sections = []
    for section in blueprint_sections():
        part = {**section, "entries": [entry(question_id) for question_id in section["questions"]]}
        if section["id"] == "integration":
            part["subplot_ideas"] = [_text(idea.get("text")) for idea in ideas if idea.get("fate") == "subplot"]
        elif section["id"] == "unresolved":
            part["tensions"] = [
                {"check_id": check["id"], "title": check["title"], "note": review["note"], "stale": review["stale"]}
                for check, review in reviews
                if review["status"] == "tension"
            ]
            choices = [entry(question["question_id"]) for question in questions]
            part["open_choices"] = [
                {"question_id": item["question_id"], "label": item["label"], "count": len(item["alternatives"])}
                for item in choices
                if item["alternatives"] and not item["settled"]
            ]
        elif section["id"] == "rules":
            part["checks"] = [
                {
                    "check_id": check["id"],
                    "title": check["title"],
                    "status": review["status"],
                    "status_label": CHECK_STATUS_LABELS[review["status"]],
                    "note": review["note"],
                    "stale": review["stale"],
                }
                for check, review in reviews
                if review["status"] not in ("unchecked", "tension")
            ]
        sections.append(part)

    def placed_in(idea: dict[str, Any]) -> str:
        question = by_id.get(idea.get("question_id") or "")
        return question["label"] if question and idea.get("fate") in PLACED_FATES else ""

    return {
        "title": data["title"],
        "snapshot": [(label, _text(answers.get(question_id)) or "Not yet defined") for label, question_id in SNAPSHOT],
        "sections": sections,
        "report": assess(data, questions, stages, checks),
        "ideas": [
            {
                "category": idea["category"],
                "fate": idea.get("fate") or "open",
                "fate_label": IDEA_FATE_LABELS[idea.get("fate") or "open"],
                "placed_in": placed_in(idea),
                "text": _text(idea["text"]),
            }
            for idea in ideas
        ],
        "materials": [
            {
                "category": material["category"],
                "status_label": planning_label(material["status"]),
                "source": _text(material["source"]),
                "text": _text(material["text"]),
            }
            for material in data.get("materials") or []
        ],
        "method": [(stage["title"], stage["sources"]) for stage in stages],
    }


def _entry_markdown(entry: dict[str, Any]) -> list[str]:
    lines = [
        f"### {entry['label']}",
        "",
        entry["answer"] or "Not yet answered.",
        "",
        f"_{planning_label(entry['planning_level'])} · {planning_label(entry['certainty'])}_",
        "",
    ]
    tradeoffs = [
        markdown_list_item(f"{label}: {text}", "")
        for label, text in ((GAINS_LABEL, entry["gains"]), (COSTS_LABEL, entry["costs"]))
        if text
    ]
    if tradeoffs:
        lines += [*tradeoffs, ""]
    if entry["alternatives"]:
        lines += ["Alternatives considered:", ""]
        for alternative in entry["alternatives"]:
            lines.append(markdown_list_item(alternative["text"] or "Not yet described.", ""))
            lines += [
                markdown_list_item(f"{label}: {text}", "  ")
                for label, text in ((GAINS_LABEL, alternative["gains"]), (COSTS_LABEL, alternative["costs"]))
                if text
            ]
        lines.append("")
    return lines


def _judged_markdown(title: str, note: str, stale: bool) -> list[str]:
    lines = [markdown_list_item(title + (STALE_NOTE if stale else ""), "")]
    if note:
        lines.append(markdown_list_item(note, "  "))
    return lines


def build_markdown(data: dict[str, Any]) -> str:
    document = blueprint_document(data)
    lines = [f"# {document['title']}", "", "## Project Snapshot", ""]
    lines += [markdown_list_item(f"{label}: {value}", "") for label, value in document["snapshot"]]
    lines.append("")
    for section in document["sections"]:
        lines += [f"## {section['number']}. {section['title']}", ""]
        for entry in section["entries"]:
            lines += _entry_markdown(entry)
        if section.get("subplot_ideas"):
            lines += ["### Ideas developed into subplots", ""]
            lines += [markdown_list_item(text, "") for text in section["subplot_ideas"]]
            lines.append("")
        if section.get("tensions"):
            lines += ["### Tensions to resolve", ""]
            for tension in section["tensions"]:
                lines += _judged_markdown(tension["title"], tension["note"], tension["stale"])
            lines.append("")
        if section.get("open_choices"):
            lines += ["### Choices still open", ""]
            lines += [
                f"- {choice['label']}: {alternatives_count(choice['count'])} under consideration"
                for choice in section["open_choices"]
            ]
            lines.append("")
        if section.get("checks"):
            lines += ["### Consistency checks", ""]
            for check in section["checks"]:
                lines += _judged_markdown(f"{check['title']} — {check['status_label']}", check["note"], check["stale"])
            lines.append("")
        if section["id"] == "checklist":
            lines += [*checklist_lines(document["report"]), ""]
    lines += [*readiness_lines(document["report"]), ""]
    if document["ideas"]:
        lines += ["## Appendix: Idea inbox", ""]
        for idea in document["ideas"]:
            lines += [f"### {idea['category']} — {idea['fate_label']}", ""]
            if idea["placed_in"]:
                lines += [f"Placed in: {idea['placed_in']}", ""]
            lines += [idea["text"], ""]
    if document["materials"]:
        lines += ["## Appendix: Original materials", ""]
        for material in document["materials"]:
            lines += [
                f"### {material['category']} — {material['status_label']}",
                "",
                f"Source: {material['source']}",
                "",
                material["text"],
                "",
            ]
    lines += ["## Appendix: Planning method and sources", ""]
    lines += [f"- {title}: {sources}" for title, sources in document["method"]]
    return "\n".join(lines) + "\n"


def build_pdf(data: dict[str, Any]) -> bytes:
    try:
        from reportlab.lib.enums import TA_CENTER
        from reportlab.lib.pagesizes import letter
        from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
        from reportlab.lib.units import inch
        from reportlab.platypus import PageBreak, Paragraph, SimpleDocTemplate, Spacer
    except ImportError as exc:
        raise RuntimeError("PDF export requires the reportlab package.") from exc

    fonts = pdf_fonts()
    styles = getSampleStyleSheet()
    styles.add(ParagraphStyle(
        name="BlueprintTitle",
        parent=styles["Title"],
        alignment=TA_CENTER,
        fontName=fonts["bold"],
        fontSize=24,
        leading=30,
        spaceAfter=24,
    ))
    styles.add(ParagraphStyle(
        name="BlueprintSubtitle",
        parent=styles["Heading2"],
        alignment=TA_CENTER,
        fontName=fonts["regular"],
    ))
    styles.add(ParagraphStyle(
        name="BlueprintMeta",
        parent=styles["BodyText"],
        alignment=TA_CENTER,
        fontName=fonts["regular"],
        fontSize=9,
        textColor="#555555",
    ))
    styles.add(ParagraphStyle(
        name="BlueprintHeading",
        parent=styles["Heading2"],
        fontName=fonts["bold"],
        fontSize=15,
        leading=19,
        spaceBefore=14,
        spaceAfter=8,
    ))
    styles.add(ParagraphStyle(
        name="BlueprintQuestion",
        parent=styles["Heading3"],
        fontName=fonts["bold"],
        fontSize=10,
        leading=13,
        spaceBefore=8,
        spaceAfter=3,
    ))
    styles.add(ParagraphStyle(
        name="BlueprintBody",
        parent=styles["BodyText"],
        fontName=fonts["regular"],
        fontSize=9.5,
        leading=14,
        spaceAfter=6,
    ))

    def paragraph(text: str, style_name: str, prefix: str = "") -> Paragraph:
        style = styles[style_name]
        if has_cjk(text):
            # Allow line breaks between CJK characters, which have no spaces.
            style = ParagraphStyle(name=f"{style_name}CJK", parent=style, wordWrap="CJK")
        return Paragraph(prefix + pdf_markup(text), style)

    def footer(canvas, document) -> None:
        canvas.saveState()
        canvas.setFont(fonts["regular"], 8)
        canvas.setFillColorRGB(0.35, 0.38, 0.35)
        canvas.drawString(0.7 * inch, 0.45 * inch, "Novel Architect")
        canvas.drawRightString(7.8 * inch, 0.45 * inch, f"Page {document.page}")
        canvas.restoreState()

    exported_at = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
    meta = f"Exported {exported_at}"
    if data.get("revision"):
        meta += f" · revision {data['revision']}"
    document = blueprint_document(data)
    story = [
        paragraph(document["title"], "BlueprintTitle"),
        Paragraph("Novel Development Blueprint", styles["BlueprintSubtitle"]),
        Paragraph(escape(meta), styles["BlueprintMeta"]),
        Spacer(1, 0.2 * inch),
        Paragraph("Contents", styles["BlueprintHeading"]),
    ]
    for section in document["sections"]:
        story.append(paragraph(f"{section['number']}. {section['title']}", "BlueprintBody", prefix="• "))
    story.append(paragraph("Ready to Write Chapter One?", "BlueprintBody", prefix="• "))
    story.append(PageBreak())

    story.append(Paragraph("Project Snapshot", styles["BlueprintHeading"]))
    for label, value in document["snapshot"]:
        story.append(paragraph(value, "BlueprintBody", prefix=f"<b>{escape(label)}:</b> "))

    def bullet(text: str, depth: int = 0) -> Paragraph:
        return paragraph(text, "BlueprintBody", prefix="&nbsp;" * (4 * depth) + "• ")

    def judged(title: str, note: str, stale: bool) -> None:
        story.append(bullet(title + (STALE_NOTE if stale else "")))
        if note:
            story.append(bullet(note, 1))

    for section in document["sections"]:
        story.append(paragraph(f"{section['number']}. {section['title']}", "BlueprintHeading"))
        for entry in section["entries"]:
            status = f"{planning_label(entry['planning_level'])} · {planning_label(entry['certainty'])}"
            story.append(paragraph(entry["label"], "BlueprintQuestion"))
            story.append(paragraph(entry["answer"] or "Not yet answered", "BlueprintBody", prefix=f"<b>{escape(status)}</b><br/>"))
            for label, text in ((GAINS_LABEL, entry["gains"]), (COSTS_LABEL, entry["costs"])):
                if text:
                    story.append(paragraph(text, "BlueprintBody", prefix=f"<b>{escape(label)}:</b> "))
            if entry["alternatives"]:
                story.append(Paragraph("<b>Alternatives considered</b>", styles["BlueprintBody"]))
                for alternative in entry["alternatives"]:
                    story.append(bullet(alternative["text"] or "Not yet described."))
                    for label, text in ((GAINS_LABEL, alternative["gains"]), (COSTS_LABEL, alternative["costs"])):
                        if text:
                            story.append(bullet(f"{label}: {text}", 1))
        if section.get("subplot_ideas"):
            story.append(Paragraph("Ideas developed into subplots", styles["BlueprintQuestion"]))
            for text in section["subplot_ideas"]:
                story.append(bullet(text))
        if section.get("tensions"):
            story.append(Paragraph("Tensions to resolve", styles["BlueprintQuestion"]))
            for tension in section["tensions"]:
                judged(tension["title"], tension["note"], tension["stale"])
        if section.get("open_choices"):
            story.append(Paragraph("Choices still open", styles["BlueprintQuestion"]))
            for choice in section["open_choices"]:
                story.append(bullet(f"{choice['label']}: {alternatives_count(choice['count'])} under consideration"))
        if section.get("checks"):
            story.append(Paragraph("Consistency checks", styles["BlueprintQuestion"]))
            for check in section["checks"]:
                judged(f"{check['title']} — {check['status_label']}", check["note"], check["stale"])
        if section["id"] == "checklist":
            report = document["report"]
            items = [(item["done"], f"{item['stage']}: {item['prompt']}") for item in report["checklist"]]
            items += [(False, f"Consistency: {tension['title']}") for tension in report["tensions"]]
            for done, label in items or [(False, "No decisions are currently marked essential.")]:
                story.append(paragraph(label, "BlueprintBody", prefix="☑ " if done else "☐ "))

    report = document["report"]
    story.append(PageBreak())
    story.append(Paragraph("Ready to Write Chapter One?", styles["BlueprintHeading"]))
    story.append(paragraph(verdict(report), "BlueprintBody"))
    for dimension in report["dimensions"]:
        story.append(bullet(dimension_line(dimension)))
    for key, heading in SECTIONS:
        entries = address_entries(report) if key == "address" else [f"{entry['stage']}: {entry['prompt']}" for entry in report[key]]
        if entries:
            story.append(Paragraph(heading, styles["BlueprintQuestion"]))
            for text in entries:
                story.append(bullet(text))
    if report["other_open"]:
        story.append(paragraph(other_open_line(report["other_open"]), "BlueprintBody"))
    if report["to_review"]:
        story.append(paragraph(to_review_line(report["to_review"]), "BlueprintBody"))
    if report["unplaced_ideas"]:
        story.append(paragraph(unplaced_ideas_line(report["unplaced_ideas"]), "BlueprintBody"))
    story.append(Paragraph("Your assessment", styles["BlueprintQuestion"]))
    story.append(paragraph(report["assessment"] or "Not yet written.", "BlueprintBody"))

    if document["ideas"] or document["materials"]:
        story.append(PageBreak())
    if document["ideas"]:
        story.append(Paragraph("Appendix: Idea inbox", styles["BlueprintHeading"]))
        for idea in document["ideas"]:
            label = f"{idea['category']} · {idea['fate_label']}"
            if idea["placed_in"]:
                label += f" → {idea['placed_in']}"
            story.append(paragraph(label, "BlueprintQuestion"))
            story.append(paragraph(idea["text"], "BlueprintBody"))
    if document["materials"]:
        story.append(Paragraph("Appendix: Original materials", styles["BlueprintHeading"]))
        for material in document["materials"]:
            story.append(paragraph(f"{material['category']} · {material['status_label']} ({material['source']})", "BlueprintQuestion"))
            story.append(paragraph(material["text"], "BlueprintBody"))
    story.append(Paragraph("Appendix: Planning method and sources", styles["BlueprintHeading"]))
    for title, sources in document["method"]:
        story.append(paragraph(sources, "BlueprintBody", prefix=f"<b>{escape(title)}:</b> "))

    buffer = BytesIO()
    document = SimpleDocTemplate(
        buffer,
        pagesize=letter,
        rightMargin=0.7 * inch,
        leftMargin=0.7 * inch,
        topMargin=0.7 * inch,
        bottomMargin=0.7 * inch,
        title=document["title"],
        author="Novel Architect",
        initialFontName=fonts["regular"],
    )
    document.build(story, onFirstPage=footer, onLaterPages=footer)
    return buffer.getvalue()
