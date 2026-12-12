"""The “Ready to Write Chapter One?” assessment (readme.txt §7).

Derived only from the author's own planning statuses: nothing is invented.
The same rules live in web/planner-logic.js for the browser; a test keeps the
Markdown both produce identical.
"""
from __future__ import annotations

from typing import Any

from novel_architect import trim


def effective_state(question: dict[str, Any], question_states: dict[str, Any]) -> dict[str, str]:
    saved = question_states.get(question["question_id"]) or {}
    default_level = question.get("planning_level") or ("essential" if question.get("required") else "important")
    return {
        "planning_level": saved.get("planning_level") or default_level,
        "certainty": saved.get("certainty") or "needs_work",
    }


def _answered(answers: dict[str, Any], question_id: str) -> bool:
    return bool(trim(answers.get(question_id)))


def stable_hash(text: str) -> str:
    """FNV-1a over UTF-16 code units, written in base 36: the browser's Logic.stableHash."""
    value = 0x811C9DC5
    data = text.encode("utf-16-le", "surrogatepass")
    for index in range(0, len(data), 2):
        value ^= data[index] | (data[index + 1] << 8)
        value = (value * 0x01000193) & 0xFFFFFFFF
    digits = "0123456789abcdefghijklmnopqrstuvwxyz"
    encoded = ""
    while True:
        value, remainder = divmod(value, 36)
        encoded = digits[remainder] + encoded
        if not value:
            return encoded


def check_basis(check: dict[str, Any], answers: dict[str, Any]) -> str:
    """Fingerprint of the answers a consistency check compares, recorded when the author judges it."""
    return stable_hash("\u001e".join(trim(answers.get(question_id)) for question_id in check["questions"]))


def check_review(check: dict[str, Any], project: dict[str, Any]) -> dict[str, Any]:
    """The author's judgment of a check, and whether its answers changed since."""
    answers = project.get("answers") or {}
    entry = (project.get("consistency") or {}).get(check["id"]) or {}
    status = entry.get("status") or "unchecked"
    return {
        "status": status,
        "note": trim(entry.get("note")),
        "stale": status != "unchecked" and entry.get("basis") != check_basis(check, answers),
        # Ready to judge once every decision it compares has an answer.
        "available": all(_answered(answers, question_id) for question_id in check["questions"]),
    }


def idea_fate(idea: dict[str, Any]) -> str:
    return idea.get("fate") or "open"


def counts_toward_progress(question: dict[str, Any], question_states: dict[str, Any]) -> bool:
    """Essential for this novel: marked essential, or an essential question kept intentionally unknown."""
    level = effective_state(question, question_states)["planning_level"]
    if level == "essential":
        return True
    return level == "intentionally_unknown" and (question.get("required") or question.get("planning_level") == "essential")


def is_settled(question: dict[str, Any], answers: dict[str, Any], question_states: dict[str, Any]) -> bool:
    state = effective_state(question, question_states)
    if state["certainty"] != "settled":
        return False
    return state["planning_level"] == "intentionally_unknown" or _answered(answers, question["question_id"])


def assess(
    project: dict[str, Any],
    questions: list[dict[str, Any]],
    stages: list[dict[str, Any]],
    checks: list[dict[str, Any]] | tuple = (),
) -> dict[str, Any]:
    answers = project.get("answers") or {}
    states = project.get("question_states") or {}
    stage_by_title = {stage["title"]: stage for stage in stages}
    dimensions: list[dict[str, Any]] = []
    by_name: dict[str, dict[str, Any]] = {}
    for stage in stages:
        if stage["dimension"] not in by_name:
            by_name[stage["dimension"]] = {"name": stage["dimension"], "settled": 0, "total": 0}
            dimensions.append(by_name[stage["dimension"]])

    lists: dict[str, list[dict[str, str]]] = {"address": [], "monitor": [], "discover": [], "unknown": []}
    checklist: list[dict[str, Any]] = []
    other_open = 0
    for question in questions:
        stage = stage_by_title[question["section"]]
        state = effective_state(question, states)
        entry = {"question_id": question["question_id"], "prompt": question["prompt"], "stage": stage["label"]}
        counted = counts_toward_progress(question, states)
        settled = is_settled(question, answers, states)
        if counted:
            dimension = by_name[stage["dimension"]]
            dimension["total"] += 1
            dimension["settled"] += int(settled)
            checklist.append({**entry, "done": settled})
        if counted and not settled:
            lists["address"].append(entry)
        elif state["planning_level"] == "deferred":
            lists["discover"].append(entry)
        elif state["planning_level"] == "intentionally_unknown":
            lists["unknown"].append(entry)
        elif _answered(answers, question["question_id"]) and state["certainty"] != "settled":
            lists["monitor"].append(entry)
        elif not _answered(answers, question["question_id"]):
            other_open += 1

    # A tension the author marked as needing resolution must be addressed before
    # drafting; a check whose answers changed since it was judged needs a new look.
    tensions: list[dict[str, str]] = []
    to_review = 0
    for check in checks:
        review = check_review(check, project)
        if review["status"] == "tension":
            tensions.append({"check_id": check["id"], "title": check["title"]})
        elif review["available"] and (review["status"] == "unchecked" or review["stale"]):
            to_review += 1

    total = sum(dimension["total"] for dimension in dimensions)
    return {
        "ready": not lists["address"] and not tensions,
        "settled": sum(dimension["settled"] for dimension in dimensions),
        "total": total,
        "dimensions": dimensions,
        "address": lists["address"],
        "monitor": lists["monitor"],
        "discover": lists["discover"],
        "unknown": lists["unknown"],
        "other_open": other_open,
        "tensions": tensions,
        "to_review": to_review,
        "unplaced_ideas": sum(1 for idea in project.get("ideas") or [] if idea_fate(idea) == "open"),
        "checklist": checklist,
        "assessment": trim(answers.get("readiness_assessment")),
    }


def tension_phrase(count: int) -> str:
    if count == 1:
        return "1 tension between decisions needs resolving"
    return f"{count} tensions between decisions need resolving"


def verdict(report: dict[str, Any]) -> str:
    tensions = len(report.get("tensions") or [])
    if report["ready"] and report["total"] == 0:
        return "Ready by your choices: no decision is currently marked essential. Review the deferred items before drafting."
    if report["ready"]:
        settled = "the one essential decision is" if report["total"] == 1 else f"all {report['total']} essential decisions are"
        return f"Ready: {settled} settled for now. Keep an eye on the items below while drafting."
    open_count = len(report["address"])
    noun = "decision is" if open_count == 1 else "decisions are"
    if not tensions:
        return (
            f"Not yet: {open_count} of {report['total']} essential {noun} still open. "
            "Settle them, or mark any you are comfortable discovering while drafting as Deferred."
        )
    if not open_count:
        pronoun = "it" if tensions == 1 else "each one"
        return f"Not yet: {tension_phrase(tensions)}. Resolve {pronoun}, or mark it as deliberate if the story needs it."
    return (
        f"Not yet: {open_count} of {report['total']} essential {noun} still open, and {tension_phrase(tensions)}. "
        "Settle or defer the decisions, and resolve each tension or mark it as deliberate."
    )


def dimension_line(dimension: dict[str, Any]) -> str:
    if not dimension["total"]:
        return f"{dimension['name']}: no essential decisions marked"
    noun = "decision" if dimension["total"] == 1 else "decisions"
    return f"{dimension['name']}: {dimension['settled']} of {dimension['total']} essential {noun} settled"


SECTIONS = (
    ("address", "Address before drafting"),
    ("monitor", "Monitor while drafting"),
    ("discover", "Discover through drafting"),
    ("unknown", "Intentionally unknown"),
)


def other_open_line(count: int) -> str:
    noun = "question is" if count == 1 else "questions are"
    return f"{count} other {noun} unanswered; none is essential, so they can be explored while drafting."


def to_review_line(count: int) -> str:
    if count == 1:
        return "1 consistency check is ready for a look: it compares decisions that depend on each other."
    return f"{count} consistency checks are ready for a look: they compare decisions that depend on each other."


def unplaced_ideas_line(count: int) -> str:
    if count == 1:
        return "1 idea in your inbox has not been placed yet: use it, adapt it, make it a subplot, save it for another work, or remove it."
    return (
        f"{count} ideas in your inbox have not been placed yet: use them, adapt them, make them subplots, "
        "save them for another work, or remove them."
    )


def address_entries(report: dict[str, Any]) -> list[str]:
    """“Address before drafting”: open essential decisions, then tensions between decisions."""
    lines = [f"{entry['stage']}: {entry['prompt']}" for entry in report["address"]]
    return lines + [f"Consistency: {tension['title']}" for tension in report.get("tensions") or []]


def readiness_lines(report: dict[str, Any]) -> list[str]:
    lines = ["## Ready to Write Chapter One?", "", verdict(report), ""]
    lines += [f"- {dimension_line(dimension)}" for dimension in report["dimensions"]]
    lines.append("")
    for key, heading in SECTIONS:
        entries = address_entries(report) if key == "address" else [f"{entry['stage']}: {entry['prompt']}" for entry in report[key]]
        if entries:
            lines += [f"### {heading}", ""]
            lines += [f"- {entry}" for entry in entries]
            lines.append("")
    if report["other_open"]:
        lines += [other_open_line(report["other_open"]), ""]
    if report.get("to_review"):
        lines += [to_review_line(report["to_review"]), ""]
    if report.get("unplaced_ideas"):
        lines += [unplaced_ideas_line(report["unplaced_ideas"]), ""]
    lines += ["### Your assessment", "", report["assessment"] or "Not yet written."]
    return lines


def checklist_lines(report: dict[str, Any]) -> list[str]:
    """Requirements to satisfy before drafting: essential decisions, then tensions to resolve."""
    lines = [f"- [{'x' if item['done'] else ' '}] {item['stage']}: {item['prompt']}" for item in report["checklist"]]
    lines += [f"- [ ] Consistency: {tension['title']}" for tension in report.get("tensions") or []]
    return lines or ["- No decisions are currently marked essential."]


def readiness_markdown(report: dict[str, Any]) -> str:
    return "\n".join(readiness_lines(report)) + "\n"
