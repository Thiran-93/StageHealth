#!/usr/bin/env python3
"""Update SP QBR User Guide PPT definitions while preserving theme.

Replaces metric definition text shapes when a metric name from the definitions
CSV appears on a slide. Does not alter slide masters, layouts, or theme colors.
Optionally swaps screenshots when files are provided in --screenshots-dir.
"""

from __future__ import annotations

import argparse
import csv
import re
import sys
from pathlib import Path

from pptx import Presentation
from pptx.enum.shapes import MSO_SHAPE_TYPE


def load_definitions(path: Path) -> list[dict[str, str]]:
    with path.open(encoding="utf-8-sig", newline="") as f:
        return list(csv.DictReader(f))


def normalize(text: str) -> str:
    return re.sub(r"\s+", " ", (text or "").strip()).lower()


def iter_text_shapes(shapes):
    for shape in shapes:
        if shape.shape_type == MSO_SHAPE_TYPE.GROUP:
            yield from iter_text_shapes(shape.shapes)
        elif getattr(shape, "has_text_frame", False):
            yield shape


def shape_text(shape) -> str:
    return "\n".join(p.text for p in shape.text_frame.paragraphs)


def set_shape_text_preserve_runs(shape, new_text: str) -> None:
    """Replace paragraph text while keeping the first run's formatting where possible."""
    tf = shape.text_frame
    paragraphs = list(tf.paragraphs)
    if not paragraphs:
        tf.text = new_text
        return

    first = paragraphs[0]
    if first.runs:
        first.runs[0].text = new_text
        for run in first.runs[1:]:
            run.text = ""
    else:
        first.text = new_text

    for p in paragraphs[1:]:
        for run in p.runs:
            run.text = ""
        if not p.runs:
            p.text = ""


def find_metric_on_slide(slide, metrics: list[str]) -> str | None:
    blob = "\n".join(shape_text(s) for s in iter_text_shapes(slide.shapes))
    blob_n = normalize(blob)
    # Prefer longer metric names first to avoid partial matches
    for metric in sorted(metrics, key=len, reverse=True):
        if normalize(metric) in blob_n:
            return metric
    return None


def update_definition_fields(slide, row: dict[str, str]) -> list[str]:
    """Update Definition / Data Source / Business Rules text near labels."""
    updated: list[str] = []
    field_map = {
        "definition": row.get("DEFINITION", ""),
        "data source": row.get("Data Source", ""),
        "business rules": row.get("Business Rules", ""),
        "business rule": row.get("Business Rules", ""),
    }

    shapes = list(iter_text_shapes(slide.shapes))
    for i, shape in enumerate(shapes):
        text_n = normalize(shape_text(shape))
        for label, value in field_map.items():
            if not value:
                continue
            # Label-only shape: put value in the next text shape if it isn't another label
            if text_n == label or text_n.endswith(label) and len(text_n) < len(label) + 8:
                if i + 1 < len(shapes):
                    nxt = shapes[i + 1]
                    nxt_n = normalize(shape_text(nxt))
                    if nxt_n not in field_map and nxt_n != normalize(row.get("METRIC", "")):
                        if shape_text(nxt).strip() != value:
                            set_shape_text_preserve_runs(nxt, value)
                            updated.append(label)
                continue
            # Combined "Definition: ..." in one shape
            if text_n.startswith(label):
                # Keep label prefix if present in original
                original = shape_text(shape)
                m = re.match(r"(?is)^(\s*" + re.escape(label) + r"\s*[:\-–]?\s*)", original)
                prefix = m.group(1) if m else ""
                new_val = f"{prefix}{value}" if prefix else value
                if original.strip() != new_val.strip():
                    set_shape_text_preserve_runs(shape, new_val)
                    updated.append(label)
    return updated


def replace_pictures(slide, image_path: Path) -> int:
    replaced = 0
    for shape in list(slide.shapes):
        if shape.shape_type == MSO_SHAPE_TYPE.PICTURE:
            # python-pptx has no direct replace; recreate picture in same box
            left, top, width, height = shape.left, shape.top, shape.width, shape.height
            sp = shape._element
            sp.getparent().remove(sp)
            slide.shapes.add_picture(str(image_path), left, top, width=width, height=height)
            replaced += 1
    return replaced


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pptx", required=True, type=Path, help="Source User Guide PPTX")
    parser.add_argument("--definitions", required=True, type=Path, help="Definitions CSV")
    parser.add_argument("--out", required=True, type=Path, help="Output PPTX path")
    parser.add_argument(
        "--screenshots-dir",
        type=Path,
        default=None,
        help="Optional folder of PNGs named like slide titles or page keys",
    )
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()

    if not args.pptx.exists():
        print(f"ERROR: PPTX not found: {args.pptx}", file=sys.stderr)
        print(
            "Upload SP_QBR_Dashboard_User_Guide.pptx to continue. "
            "Definitions pack is ready under docs/qbr/.",
            file=sys.stderr,
        )
        return 2

    definitions = load_definitions(args.definitions)
    by_metric = {r["METRIC"]: r for r in definitions if r.get("METRIC")}
    metrics = list(by_metric.keys())

    prs = Presentation(str(args.pptx))
    report: list[str] = []

    for idx, slide in enumerate(prs.slides, start=1):
        metric = find_metric_on_slide(slide, metrics)
        if metric:
            changed = update_definition_fields(slide, by_metric[metric])
            if changed:
                report.append(f"Slide {idx}: updated {metric} fields -> {', '.join(sorted(set(changed)))}")
            else:
                report.append(f"Slide {idx}: found {metric} but no labeled definition fields matched")

        if args.screenshots_dir and args.screenshots_dir.exists():
            # Match screenshot by metric slug or slide number
            candidates = []
            if metric:
                slug = re.sub(r"[^a-z0-9]+", "_", metric.lower()).strip("_")
                candidates.extend(args.screenshots_dir.glob(f"*{slug}*"))
            candidates.extend(args.screenshots_dir.glob(f"slide_{idx}.*"))
            candidates.extend(args.screenshots_dir.glob(f"{idx:02d}_*"))
            image = next((p for p in candidates if p.suffix.lower() in {".png", ".jpg", ".jpeg"}), None)
            if image:
                n = replace_pictures(slide, image)
                if n:
                    report.append(f"Slide {idx}: replaced {n} picture(s) with {image.name}")

    if args.dry_run:
        print("DRY RUN — no file written")
    else:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        prs.save(str(args.out))
        print(f"Wrote {args.out}")

    if report:
        print("\n".join(report))
    else:
        print("No matching definition slides found. Inspect slide text labels and re-run.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
