#!/usr/bin/env python3
"""Render PNG charts from a visualize-suite-comparison data.json. Uses Pillow only."""
from __future__ import annotations

import json
import math
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

BG = (15, 20, 26)
SURFACE = (26, 33, 43)
TEXT = (231, 236, 241)
MUTED = (154, 168, 181)
GRID = (45, 56, 70)
PASS = (62, 207, 142)
PARTIAL = (245, 197, 66)
FAIL = (240, 113, 120)
ERROR = (196, 75, 75)
MISSING = (90, 104, 118)
INPUT = (108, 182, 255)
OUTPUT = (232, 168, 124)
CACHE = (155, 137, 219)
REASON = (94, 201, 196)
WRITE = (232, 201, 124)
MODEL_COLORS = {
    "gemini-4-neon": (108, 182, 255),
    "claude-opus-5-5": (232, 168, 124),
    "gpt-6.1-sol": (154, 168, 181),
    "gpt-5.6-sol": (94, 201, 196),
    "grok-4.7": (237, 171, 79),
    "claude-haiku-5-5": (167, 139, 250),
}

FONT_DIR = Path("/usr/share/fonts/truetype/dejavu")


def font(size: int, bold: bool = False) -> ImageFont.FreeTypeFont:
    name = "DejaVuSans-Bold.ttf" if bold else "DejaVuSans.ttf"
    path = FONT_DIR / name
    if path.exists():
        return ImageFont.truetype(str(path), size)
    return ImageFont.load_default()


def text_size(draw: ImageDraw.ImageDraw, text: str, fnt) -> tuple[int, int]:
    box = draw.textbbox((0, 0), text, font=fnt)
    return box[2] - box[0], box[3] - box[1]


def rounded_rect(draw, xy, radius, fill):
    draw.rounded_rectangle(xy, radius=radius, fill=fill)


def model_color(model_id: str) -> tuple[int, int, int]:
    return MODEL_COLORS.get(model_id, (180, 190, 200))


def model_label(model: dict) -> str:
    return model.get("label") or model["id"]


def run_label(suite: dict, run: dict) -> str:
    mid = run.get("model") or "unknown"
    short = run.get("label") or {
        "gemini-4-neon": "Gemini 4 Neon",
        "claude-opus-5-5": "Claude Opus 5.5",
        "gpt-6.1-sol": "GPT Sol 6.1",
        "gpt-5.6-sol": "GPT Sol 5.6",
        "grok-4.7": "Grok 4.7",
        "claude-haiku-5-5": "Claude Haiku 5.5",
    }.get(mid, mid)
    suite_short = "Coding" if "coding" in (suite.get("theme") or "") else "Classifier"
    if run.get("status") == "not_run":
        return f"{short} / {suite_short} (not run)"
    return f"{short} / {suite_short}"


def iter_runs(data: dict):
    for suite in data.get("suites", []):
        for run in suite.get("runs", []):
            yield suite, run


def new_canvas(w: int, h: int) -> tuple[Image.Image, ImageDraw.ImageDraw]:
    img = Image.new("RGB", (w, h), BG)
    draw = ImageDraw.Draw(img)
    rounded_rect(draw, (16, 16, w - 16, h - 16), 16, SURFACE)
    return img, draw


def legend(draw, items, x, y, fnt):
    cx = x
    for label, color in items:
        draw.rounded_rectangle((cx, y, cx + 12, y + 12), 2, fill=color)
        draw.text((cx + 18, y - 2), label, font=fnt, fill=TEXT)
        w, _ = text_size(draw, label, fnt)
        cx += 18 + w + 18


def completion_chart(data: dict, dest: Path) -> None:
    rows = []
    for suite, run in iter_runs(data):
        comp = run.get("completion") or {}
        rows.append(
            (
                run_label(suite, run),
                int(comp.get("done") or 0),
                int(comp.get("errored") or 0),
                int(comp.get("missing") or 0),
                int(comp.get("n") or 0),
                run.get("model"),
            )
        )
    w, h = 1500, max(420, 120 + 48 * max(len(rows), 1) + 80)
    img, draw = new_canvas(w, h)
    title_f, label_f, small_f = font(22, True), font(14), font(12)
    draw.text((40, 36), "Completion by suite and model", font=title_f, fill=TEXT)
    legend(draw, [("Done", PASS), ("Errored", ERROR), ("Missing / not run", MISSING)], 40, 76, small_f)

    left, right, top, bottom = 340, w - 180, 110, h - 50
    max_n = max((r[4] for r in rows), default=1) or 1
    bar_h = 22
    for i, (label, done, errored, missing, n, _mid) in enumerate(rows):
        y = top + i * 48
        draw.text((40, y + 2), label, font=label_f, fill=TEXT)
        x = left
        scale = (right - left) / max_n
        parts = [(done, PASS), (errored, ERROR), (missing, MISSING)]
        for value, color in parts:
            if value <= 0:
                continue
            x2 = x + value * scale
            rounded_rect(draw, (x, y, x2, y + bar_h), 4, color)
            x = x2
        draw.text((right + 8, y + 2), f"{done}/{n} done", font=small_f, fill=MUTED)
    img.save(dest)


def verdict_chart(data: dict, dest: Path) -> None:
    rows = []
    for suite, run in iter_runs(data):
        s = run.get("summary") or {}
        comp = run.get("completion") or {}
        if run.get("status") == "not_run":
            rows.append((run_label(suite, run), 0, 0, 0, 0, run.get("model"), True))
            continue
        rows.append(
            (
                run_label(suite, run),
                int(s.get("pass") or 0),
                int(s.get("partial") or 0),
                max(int(s.get("fail") or 0) - int(comp.get("errored") or 0), 0),
                int(comp.get("errored") or 0),
                run.get("model"),
                False,
            )
        )
    w, h = 1500, max(420, 120 + 48 * max(len(rows), 1) + 80)
    img, draw = new_canvas(w, h)
    title_f, label_f, small_f = font(22, True), font(14), font(12)
    draw.text((40, 36), "Scores by suite and model", font=title_f, fill=TEXT)
    legend(
        draw,
        [("Pass", PASS), ("Partial", PARTIAL), ("Fail (complete)", FAIL), ("Incomplete / error", ERROR)],
        40,
        76,
        small_f,
    )
    left, right, top = 340, w - 180, 110
    max_n = max((sum(r[1:5]) or 1 for r in rows), default=1) or 1
    bar_h = 22
    for i, (label, p, part, fail, err, _mid, skipped) in enumerate(rows):
        y = top + i * 48
        draw.text((40, y + 2), label, font=label_f, fill=TEXT)
        if skipped:
            draw.text((left, y + 2), "Not run", font=small_f, fill=MUTED)
            continue
        x = left
        scale = (right - left) / max_n
        for value, color in ((p, PASS), (part, PARTIAL), (fail, FAIL), (err, ERROR)):
            if value <= 0:
                continue
            x2 = x + value * scale
            rounded_rect(draw, (x, y, x2, y + bar_h), 4, color)
            if value * scale > 28:
                draw.text((x + 6, y + 3), str(value), font=small_f, fill=BG)
            x = x2
    img.save(dest)


def token_chart(data: dict, dest: Path) -> None:
    keys = [
        ("uncached_input_tokens", "Uncached input", INPUT),
        ("cache_read_tokens", "Cache read (subset of input)", CACHE),
        ("cache_write_tokens", "Cache write (subset of input)", WRITE),
        ("output_tokens", "Output (includes reasoning)", OUTPUT),
    ]
    rows = []
    for suite, run in iter_runs(data):
        usage = run.get("usage") or {}
        total = int(usage.get("unique_tokens") or usage.get("total_tokens") or 0)
        parts = [int(usage.get(k) or 0) for k, _l, _c in keys]
        rows.append((run_label(suite, run), parts, total, run.get("status")))
    w, h = 1600, max(460, 150 + 52 * max(len(rows), 1) + 80)
    img, draw = new_canvas(w, h)
    title_f, label_f, small_f = font(22, True), font(14), font(12)
    draw.text((40, 36), "Unique tokens (input + output) by suite and model", font=title_f, fill=TEXT)
    legend(draw, [(lab, col) for _k, lab, col in keys], 40, 70, small_f)
    draw.text((40, 96), "Bars sum to Unique tokens. cache_read/cache_write are already inside input; SDK total_tokens double-counts them.", font=small_f, fill=MUTED)
    left, right, top = 340, w - 200, 130
    max_n = max((r[2] for r in rows), default=1) or 1
    bar_h = 22
    for i, (label, parts, total, status) in enumerate(rows):
        y = top + i * 52
        draw.text((40, y + 2), label, font=label_f, fill=TEXT)
        if status == "not_run" or total == 0:
            draw.text((left, y + 2), "No usage data" if status != "not_run" else "Not run", font=small_f, fill=MUTED)
            continue
        x = left
        scale = (right - left) / max_n
        for value, (_k, _lab, color) in zip(parts, keys):
            if value <= 0:
                continue
            x2 = x + value * scale
            rounded_rect(draw, (x, y, x2, y + bar_h), 4, color)
            x = x2
        draw.text((right + 8, y + 2), f"{total:,}", font=small_f, fill=MUTED)
    img.save(dest)


def category_chart(data: dict, dest: Path) -> None:
    suites = data.get("suites") or []
    ran_models = [m for m in data.get("models", []) if m.get("status") != "not_run"]
    title_f, label_f, small_f, tiny_f = font(22, True), font(14, True), font(13), font(11)

    panels = []
    for suite in suites:
        cats = []
        for run in suite.get("runs", []):
            for cat in (run.get("by_category") or {}):
                if cat not in cats:
                    cats.append(cat)
        panels.append((suite, cats))

    n_models = max(len(ran_models), 1)
    bar_h = 8
    row_h = max(28, n_models * (bar_h + 2) + 10)
    panel_gaps = 70
    header = 110
    height = header + sum(panel_gaps + max(len(cats), 1) * row_h for _s, cats in panels) + 40
    width = 1600
    img = Image.new("RGB", (width, height), BG)
    draw = ImageDraw.Draw(img)
    rounded_rect(draw, (16, 16, width - 16, height - 16), 16, SURFACE)
    draw.text((40, 28), "Category Pass Rate (pass only; partials annotated)", font=title_f, fill=TEXT)
    cx = 40
    for model in ran_models:
        color = model_color(model["id"])
        draw.rounded_rectangle((cx, 66, cx + 12, 78), 2, fill=color)
        draw.text((cx + 18, 62), model_label(model), font=small_f, fill=TEXT)
        tw, _ = text_size(draw, model_label(model), small_f)
        cx += 18 + tw + 22

    y = header
    left, right = 340, width - 320
    # bar_h already set above to keep 5-model rows from overlapping
    for suite, cats in panels:
        draw.text((40, y), suite.get("label") or suite.get("suite_id") or "Suite", font=label_f, fill=TEXT)
        y += 28
        if not cats:
            draw.text((40, y), "No category scores", font=small_f, fill=MUTED)
            y += 36
            continue
        for cat in cats:
            # 100% grid line + 50%
            draw.line((left, y + 10, right, y + 10), fill=GRID, width=1)
            draw.text((40, y), cat.replace("_", " "), font=tiny_f, fill=TEXT)
            for m_i, model in enumerate(ran_models):
                run = next((r for r in suite.get("runs", []) if r.get("model") == model["id"]), None)
                rate = None
                if run and run.get("by_category") and cat in run["by_category"]:
                    rate = run["by_category"][cat].get("pass_rate")
                stats = run["by_category"][cat] if run and run.get("by_category") and cat in run["by_category"] else None
                if rate is None:
                    continue
                bw = float(rate) * (right - left)
                y1 = y + m_i * (bar_h + 2)
                draw.rectangle((left, y1, left + max(bw, 1 if rate else 0), y1 + bar_h), fill=model_color(model["id"]))
                if rate is not None:
                    label = f"{rate*100:.0f}%"
                    if stats:
                        partial = int(stats.get("partial") or 0)
                        fail = int(stats.get("fail") or 0)
                        if partial or (rate == 0 and fail == 0):
                            label = f"{rate*100:.0f}% pass ({partial} partial, {fail} fail)"
                    draw.text((left + max(bw, 0) + 6, y1 - 2), label, font=tiny_f, fill=MUTED)
            y += row_h
        y += 24
    # axis caption
    draw.text((left, height - 36), "0%", font=tiny_f, fill=MUTED)
    draw.text((left + (right - left) // 2 - 10, height - 36), "50%", font=tiny_f, fill=MUTED)
    draw.text((right - 24, height - 36), "100%", font=tiny_f, fill=MUTED)
    img.save(dest)



def cost_chart(data: dict, dest: Path) -> None:
    rows = []
    for suite, run in iter_runs(data):
        cost = run.get("inferred_cost") or {}
        labels = run.get("metric_labels") or {}
        usd = cost.get("usd") if run.get("status") != "not_run" else None
        summary = run.get("summary") or {}
        n = summary.get("n") or 0
        pas = summary.get("pass") or 0
        partial = summary.get("partial") or 0
        if run.get("status") == "not_run" or not n:
            rate = labels.get("strict_pass_rate") or ""
        else:
            rate = f"{pas / n * 100:.1f}% ({pas}/{n}"
            rate = f"{rate}; {partial} Partial)" if partial else f"{rate})"
        rows.append((run_label(suite, run), usd, rate, run.get("status"), run.get("model")))
    w, h = 1700, max(460, 140 + 52 * max(len(rows), 1) + 80)
    img, draw = new_canvas(w, h)
    title_f, label_f, small_f = font(22, True), font(14), font(12)
    draw.text((40, 36), "Inferred list-price cost vs Strict Pass Rate", font=title_f, fill=TEXT)
    draw.text((40, 72), "Inferred list-price cost (cursor.com/docs/models-and-pricing, not billed invoices)", font=small_f, fill=MUTED)
    left, right, top = 360, w - 420, 110
    max_n = max((r[1] or 0 for r in rows), default=1) or 1
    bar_h = 22
    for i, (label, usd, rate, status, mid) in enumerate(rows):
        y = top + i * 52
        draw.text((40, y + 2), label, font=label_f, fill=TEXT)
        if status == "not_run" or usd is None:
            draw.text((left, y + 2), "Not run" if status == "not_run" else "No inferred cost", font=small_f, fill=MUTED)
            continue
        x2 = left + (usd / max_n) * (right - left)
        rounded_rect(draw, (left, y, max(x2, left + 2), y + bar_h), 4, model_color(mid))
        draw.text((max(x2, left) + 8, y + 2), f"${usd:,.2f}  {rate}", font=small_f, fill=MUTED)
    img.save(dest)


def main(argv: list[str]) -> int:
    if len(argv) < 3:
        sys.stderr.write("Usage: visualize-suite-comparison-charts.py <data.json> <out-dir>\n")
        return 2
    data_path = Path(argv[1])
    out_dir = Path(argv[2])
    out_dir.mkdir(parents=True, exist_ok=True)
    data = json.loads(data_path.read_text(encoding="utf-8"))
    completion_chart(data, out_dir / "completion.png")
    verdict_chart(data, out_dir / "scores.png")
    token_chart(data, out_dir / "tokens.png")
    category_chart(data, out_dir / "categories.png")
    cost_chart(data, out_dir / "costs.png")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
