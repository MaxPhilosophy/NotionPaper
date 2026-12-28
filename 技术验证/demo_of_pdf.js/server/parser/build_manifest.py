#!/usr/bin/env python3
"""NotionPaper 解析验证脚本：原始 PDF -> PaperManifest JSON

流水线（对应《技术路径.md》第二节）：
  1. 版面分析：用 PyMuPDF rawdict 读取每页的文本行 / 字符级 bbox / 图片区域，
     识别标题、章节标题、段落、图表、公式、脚注、参考文献，并重建阅读顺序与逻辑分章。
  2. 词级坐标：每个字符的 bbox 直接来自 PDF 指令流；段落内跨行连字符会被还原。
  3. 语义增强回填：读取 enrichment.json 中的中文精讲与 Wiki 词条，
     在确定性字符流中匹配术语，再映射回原始坐标。

输出坐标统一归一化为左上角原点的 [0, 1] 比例坐标。
"""
from __future__ import annotations

import argparse
import json
import re
import shutil
from collections import Counter
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import fitz  # PyMuPDF

LIGATURES = {
    "\ufb00": "ff",
    "\ufb01": "fi",
    "\ufb02": "fl",
    "\ufb03": "ffi",
    "\ufb04": "ffl",
    "\ufb05": "st",
    "\ufb06": "st",
}

# 行尾连字符：只有这些“真复合词”在被行末断开时保留连字符，其余视为排版断词直接拼接。
KEEP_HYPHEN_PAIRS = {
    ("english", "to"),
    ("sequence", "aligned"),
    ("source", "target"),
    ("attention", "based"),
    ("position", "wise"),
    ("multi", "head"),  # 仅在确实出现 multi-\\nhead 时兜底
}

MATH_FONT_PREFIXES = ("CMMI", "CMSY", "CMEX", "CMR", "CMBX", "CMSL", "SFTT")
TERMINAL_PUNCT = (".", "!", "?", ";")


# --------------------------------------------------------------------------- #
# 基础数据结构
# --------------------------------------------------------------------------- #
@dataclass
class Line:
    page: int
    block_idx: int
    line_idx: int
    bbox: tuple[float, float, float, float]
    text: str
    chars: list[tuple[str, tuple[float, float, float, float], str, float]]  # (ch, bbox, font, size)
    max_size: float
    min_size: float
    bold_ratio: float
    math_ratio: float
    fonts: Counter = field(default_factory=Counter)

    @property
    def y0(self) -> float:
        return self.bbox[1]

    @property
    def y1(self) -> float:
        return self.bbox[3]

    @property
    def x0(self) -> float:
        return self.bbox[0]

    @property
    def x1(self) -> float:
        return self.bbox[2]


@dataclass
class Fragment:
    """一个原始版面片段（通常是一个 PyMuPDF 文本块，或拆分后的列表项）。"""

    kind: str
    page: int
    bbox: tuple[float, float, float, float]
    lines: list[Line]

    @property
    def x0(self) -> float:
        return self.bbox[0]

    @property
    def y0(self) -> float:
        return self.bbox[1]

    @property
    def x1(self) -> float:
        return self.bbox[2]

    @property
    def y1(self) -> float:
        return self.bbox[3]


def is_bold(font: str, flags: int) -> bool:
    return bool(flags & 16) or ("Medi" in font) or ("Bold" in font) or ("Black" in font)


def is_math_font(font: str) -> bool:
    return font.startswith(MATH_FONT_PREFIXES)


def is_page_number(line: Line, page_h: float, page_w: float) -> bool:
    t = line.text.strip()
    if not re.fullmatch(r"\d{1,3}", t):
        return False
    return line.y0 > page_h - 60 and abs((line.x0 + line.x1) / 2 - page_w / 2) < 40


def bbox_union(boxes: list[tuple[float, float, float, float]]) -> tuple[float, float, float, float]:
    return (
        min(b[0] for b in boxes),
        min(b[1] for b in boxes),
        max(b[2] for b in boxes),
        max(b[3] for b in boxes),
    )


def y_overlap_ratio(a: tuple[float, float, float, float], b: tuple[float, float, float, float]) -> float:
    inter = min(a[3], b[3]) - max(a[1], b[1])
    if inter <= 0:
        return 0.0
    return inter / max(1e-6, min(a[3] - a[1], b[3] - b[1]))


def x_gap(a: tuple[float, float, float, float], b: tuple[float, float, float, float]) -> float:
    return max(a[0], b[0]) - min(a[2], b[2])


def norm_rect(
    page_w: float, page_h: float, bbox: tuple[float, float, float, float]
) -> tuple[float, float, float, float]:
    return (
        round(max(0.0, min(1.0, bbox[0] / page_w)), 6),
        round(max(0.0, min(1.0, bbox[1] / page_h)), 6),
        round(max(0.0, min(1.0, bbox[2] / page_w)), 6),
        round(max(0.0, min(1.0, bbox[3] / page_h)), 6),
    )


# --------------------------------------------------------------------------- #
# 文本拼接（断词连字符还原）
# --------------------------------------------------------------------------- #
def _last_word_prefix(text: str) -> str:
    m = re.search(r"([A-Za-z]+)-$", text)
    return m.group(1).lower() if m else ""


def _first_word(text: str) -> str:
    m = re.match(r"\s*([A-Za-z]+)", text)
    return m.group(1).lower() if m else ""


def join_text_parts(parts: list[str], *, drop_linebreak_hyphen: bool = True) -> str:
    """把多行/多段（已去首尾空白）拼成连续文本。"""
    out = ""
    for raw in parts:
        t = raw.strip()
        if not t:
            continue
        if not out:
            out = t
            continue
        if out.endswith("-") and t[:1].isalpha():
            prefix = _last_word_prefix(out)
            nxt = _first_word(t)
            if not drop_linebreak_hyphen or (prefix, nxt) in KEEP_HYPHEN_PAIRS or t[:1].isupper():
                out += t
            else:
                out = out[:-1] + t
        elif out.endswith("/"):
            out += t
        else:
            out += " " + t
    return re.sub(r"[ \t]+", " ", out).strip()


# --------------------------------------------------------------------------- #
# 1. 读取 PDF：行级 / 字符级
# --------------------------------------------------------------------------- #
def extract_lines(doc: fitz.Document) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    pages: list[dict[str, Any]] = []
    for pno, page in enumerate(doc):
        raw = page.get_text("rawdict")
        lines: list[Line] = []
        images: list[dict[str, Any]] = []
        page_w, page_h = page.rect.width, page.rect.height
        for bi, block in enumerate(raw["blocks"]):
            if block["type"] == 1:
                images.append({"page": pno + 1, "bbox": tuple(block["bbox"])})
                continue
            for li, raw_line in enumerate(block.get("lines", [])):
                chars: list[tuple[str, tuple[float, float, float, float], str, float]] = []
                fonts: Counter = Counter()
                sizes: list[float] = []
                weights: list[tuple[float, float]] = []  # (weight, is_bold)
                for span in raw_line["spans"]:
                    font = span["font"]
                    size = float(span["size"])
                    flags = int(span.get("flags", 0))
                    for c in span["chars"]:
                        ch = c["c"]
                        for nch in LIGATURES.get(ch, ch):
                            chars.append((nch, tuple(c["bbox"]), font, size))
                        fonts[font] += 1
                        sizes.append(size)
                        weights.append((max(1, len(ch)), 1.0 if is_bold(font, flags) else 0.0))
                text = "".join(c[0] for c in chars).replace("\u00a0", " ").strip()
                if not text:
                    continue
                total_w = sum(w for w, _ in weights) or 1.0
                bold_ratio = sum(w * b for w, b in weights) / total_w
                math_ratio = sum(1 for c in chars if is_math_font(c[2])) / max(1, len(chars))
                lines.append(
                    Line(
                        page=pno + 1,
                        block_idx=bi,
                        line_idx=li,
                        bbox=tuple(raw_line["bbox"]),
                        text=text,
                        chars=chars,
                        max_size=max(sizes),
                        min_size=min(sizes),
                        bold_ratio=bold_ratio,
                        math_ratio=math_ratio,
                        fonts=fonts,
                    )
                )
        pages.append({"page": pno + 1, "width": page_w, "height": page_h, "lines": lines, "images": images})
    return pages, []


# --------------------------------------------------------------------------- #
# 2. 元素识别：表格 / 图 / 脚注 / 标题
# --------------------------------------------------------------------------- #
def detect_tables(pages: list[dict[str, Any]], consumed: set[tuple[int, int]]) -> list[dict[str, Any]]:
    tables: list[dict[str, Any]] = []
    for pg in pages:
        lines = sorted([l for l in pg["lines"] if (l.page, id(l)) not in consumed], key=lambda l: (l.y0, l.x0))
        # consumed 以对象 id 记录（Line 为 dataclass，不可哈希）
        by_page_all = sorted(pg["lines"], key=lambda l: (l.y0, l.x0))
        i = 0
        while i < len(by_page_all):
            line = by_page_all[i]
            m = re.match(r"^Table\s+(\d+)\s*[:.]", line.text)
            if not m or id(line) in consumed:
                i += 1
                continue
            cap_lines = [line]
            region_lines = [line]
            max_y1 = line.y1
            j = i + 1
            caption_phase = True
            while j < len(by_page_all):
                nxt = by_page_all[j]
                gap = nxt.y0 - max_y1
                if caption_phase:
                    if gap <= 3.2:
                        cap_lines.append(nxt)
                        region_lines.append(nxt)
                        max_y1 = max(max_y1, nxt.y1)
                        j += 1
                        continue
                    caption_phase = False
                if gap > 24.0:
                    break
                region_lines.append(nxt)
                max_y1 = max(max_y1, nxt.y1)
                j += 1
            for l in region_lines:
                consumed.add(id(l))
            bbox = bbox_union([l.bbox for l in region_lines])
            cap_bbox = bbox_union([l.bbox for l in cap_lines])
            caption_text = join_text_parts([l.text for l in cap_lines])
            body_lines = region_lines[len(cap_lines):]
            # 表格正文按行（y 分带）拼成可检索文本
            body_rows: list[list[Line]] = []
            for l in sorted(body_lines, key=lambda l: (l.y0, l.x0)):
                if body_rows and abs(l.y0 - body_rows[-1][0].y0) < 4.0:
                    body_rows[-1].append(l)
                else:
                    body_rows.append([l])
            body_text_parts = []
            for row in body_rows:
                row_sorted = sorted(row, key=lambda l: l.x0)
                body_text_parts.append(" ".join(l.text for l in row_sorted))
            tables.append(
                {
                    "kind": "table",
                    "page": pg["page"],
                    "bbox": bbox,
                    "cap_bbox": cap_bbox,
                    "number": int(m.group(1)),
                    "label": f"Table {m.group(1)}",
                    "text": (caption_text + "\n" + "\n".join(body_text_parts)).strip(),
                    "caption": caption_text,
                    "lines": region_lines,
                }
            )
            i = j
    return tables


def detect_figures(pages: list[dict[str, Any]], consumed_lines: set[int], consumed_images: set[tuple[int, int]]) -> list[dict[str, Any]]:
    figures: list[dict[str, Any]] = []
    for pg in pages:
        all_lines = sorted(pg["lines"], key=lambda l: (l.y0, l.x0))
        images = pg["images"]
        for idx, line in enumerate(all_lines):
            if id(line) in consumed_lines:
                continue
            m = re.match(r"^Figure\s+(\d+)\s*[:.]", line.text)
            if not m:
                continue
            cap_lines = [line]
            max_y1 = line.y1
            j = idx + 1
            while j < len(all_lines):
                nxt = all_lines[j]
                if id(nxt) in consumed_lines:
                    j += 1
                    continue
                gap = nxt.y0 - max_y1
                if gap <= 3.2:
                    # 仅当不是正文首行时才并入 caption；caption 行通常字号 ~10 且紧跟
                    cap_lines.append(nxt)
                    max_y1 = max(max_y1, nxt.y1)
                    j += 1
                    continue
                break
            cap_top = min(l.y0 for l in cap_lines)
            # 标题上方的图片（同一图的多张子图均并入）
            img_candidates = [
                (ii, img)
                for ii, img in enumerate(images)
                if (pg["page"], ii) not in consumed_images and img["bbox"][3] <= cap_top + 2 and cap_top - img["bbox"][3] < 150
            ]
            if not img_candidates:
                continue
            img_boxes = [img["bbox"] for _, img in img_candidates]
            min_img_y0 = min(b[1] for b in img_boxes)
            max_img_y1 = max(b[3] for b in img_boxes)
            min_img_x0 = min(b[0] for b in img_boxes)
            max_img_x1 = max(b[2] for b in img_boxes)
            # 图内标注文字：位于图片纵向范围内或紧贴其上方的非正文行
            label_lines: list[Line] = []
            for l in all_lines:
                if l in cap_lines or id(l) in consumed_lines:
                    continue
                if (min_img_y0 - 18) <= l.y0 <= (max_img_y1 + 2) and l.x1 >= min_img_x0 - 60 and l.x0 <= max_img_x1 + 60:
                    label_lines.append(l)
            for l in cap_lines + label_lines:
                consumed_lines.add(id(l))
            for ii, _ in img_candidates:
                consumed_images.add((pg["page"], ii))
            boxes = img_boxes + [l.bbox for l in cap_lines] + [l.bbox for l in label_lines]
            bbox = bbox_union(boxes)
            caption_text = join_text_parts([l.text for l in cap_lines])
            label_text = join_text_parts([l.text for l in sorted(label_lines, key=lambda l: (l.y0, l.x0))])
            figures.append(
                {
                    "kind": "figure",
                    "page": pg["page"],
                    "bbox": bbox,
                    "number": int(m.group(1)),
                    "label": f"Figure {m.group(1)}",
                    "text": (label_text + " " + caption_text).strip(),
                    "caption": caption_text,
                    "imageRects": [norm_rect(pg["width"], pg["height"], b) for b in img_boxes],
                    "lines": cap_lines + label_lines,
                }
            )
    return figures


def detect_footnotes(pages: list[dict[str, Any]], consumed_lines: set[int]) -> list[dict[str, Any]]:
    footnotes: list[dict[str, Any]] = []
    for pg in pages:
        small = [
            l
            for l in sorted(pg["lines"], key=lambda l: (l.y0, l.x0))
            if id(l) not in consumed_lines
            and l.max_size <= 9.45
            and l.y0 > pg["height"] * 0.74
            and not is_page_number(l, pg["height"], pg["width"])
        ]
        if not small:
            continue
        groups: list[list[Line]] = []
        for l in small:
            if groups and l.y0 - max(x.y1 for x in groups[-1]) <= 3.5:
                groups[-1].append(l)
            else:
                groups.append([l])
        for grp in groups:
            for l in grp:
                consumed_lines.add(id(l))
            footnotes.append(
                {
                    "kind": "footnote",
                    "page": pg["page"],
                    "bbox": bbox_union([l.bbox for l in grp]),
                    "text": join_text_parts([l.text for l in grp]),
                    "lines": grp,
                }
            )
    return footnotes


def group_raw_blocks(pages: list[dict[str, Any]], consumed_lines: set[int]) -> list[Fragment]:
    frags: list[Fragment] = []
    for pg in pages:
        by_block: dict[int, list[Line]] = {}
        for l in pg["lines"]:
            if id(l) in consumed_lines or is_page_number(l, pg["height"], pg["width"]):
                continue
            by_block.setdefault(l.block_idx, []).append(l)
        for bi, ls in by_block.items():
            ls = sorted(ls, key=lambda l: (l.y0, l.x0))
            frags.append(Fragment(kind="raw", page=pg["page"], bbox=bbox_union([l.bbox for l in ls]), lines=ls))
    return frags


def merge_same_line_blocks(frags: list[Fragment]) -> list[Fragment]:
    """把被 PDF 文本流拆开、但处于同一视觉行带的相邻块合并（如公式上下标、行内数学符号碎片）。"""
    out: list[Fragment] = []
    for frag in frags:
        merged = False
        for target in reversed(out):
            if target.page != frag.page:
                continue
            if target.y0 - frag.y1 > 30:
                continue
            ov = y_overlap_ratio(target.bbox, frag.bbox)
            gap = x_gap(target.bbox, frag.bbox)
            if ov >= 0.45 and gap <= 28:
                target.lines.extend(frag.lines)
                target.bbox = bbox_union([target.bbox, frag.bbox])
                merged = True
            break
        if not merged:
            out.append(frag)
    for f in out:
        f.lines.sort(key=lambda l: (l.y0, l.x0))
    return out


def cluster_visual_lines(lines: list[Line], *, tol: float = 6.0, max_hgap: float = 48.0) -> list[list[Line]]:
    """把同一视觉行上的多个文本碎片聚成一类（处理行内公式、上下标、粗体标签造成的碎片）。"""
    clusters: list[dict[str, Any]] = []
    for l in sorted(lines, key=lambda l: ((l.y0 + l.y1) / 2, l.x0)):
        cy = (l.y0 + l.y1) / 2
        placed = False
        for cl in clusters:
            if abs(cy - cl["cy"]) <= tol and not (l.x1 < cl["x0"] - max_hgap or l.x0 > cl["x1"] + max_hgap):
                cl["items"].append(l)
                cl["cy"] = sum((x.y0 + x.y1) / 2 for x in cl["items"]) / len(cl["items"])
                cl["x0"] = min(cl["x0"], l.x0)
                cl["x1"] = max(cl["x1"], l.x1)
                placed = True
                break
        if not placed:
            clusters.append({"cy": cy, "x0": l.x0, "x1": l.x1, "items": [l]})
    clusters.sort(key=lambda c: c["cy"])
    return [sorted(c["items"], key=lambda l: l.x0) for c in clusters]


def cluster_text(items: list[Line], *, for_equation: bool = False) -> str:
    """把一个视觉行内的碎片按 x 顺序拼成文本。"""
    txt = ""
    prev_x1: float | None = None
    for it in items:
        t = it.text.strip()
        if not t:
            continue
        if not txt:
            txt = t
        else:
            gap = (it.x0 - prev_x1) if prev_x1 is not None else 99.0
            if for_equation:
                txt += " " + t
            elif gap > 1.6:
                if txt.endswith("-") and t[:1].isalpha():
                    prefix = _last_word_prefix(txt)
                    nxt = _first_word(t)
                    if (prefix, nxt) in KEEP_HYPHEN_PAIRS or t[:1].isupper():
                        txt += t
                    else:
                        txt = txt[:-1] + t
                elif txt.endswith("/"):
                    txt += t
                else:
                    txt += " " + t
            else:
                if txt.endswith("-") and t[:1].isalpha():
                    prefix = _last_word_prefix(txt)
                    nxt = _first_word(t)
                    if not ((prefix, nxt) in KEEP_HYPHEN_PAIRS or t[:1].isupper()):
                        txt = txt[:-1]
                txt += t
        prev_x1 = it.x1
    return re.sub(r"[ \t]+", " ", txt).strip()


def visual_lines_compose(lines: list[Line], *, for_equation: bool = False) -> tuple[str, list[list[Line]]]:
    clusters = cluster_visual_lines(lines)
    texts = [cluster_text(c, for_equation=for_equation) for c in clusters]
    if for_equation:
        return " ".join(t for t in texts if t), clusters
    return join_text_parts(texts), clusters


def visual_line_texts(lines: list[Line], *, for_equation: bool = False) -> list[str]:
    return [cluster_text(c, for_equation=for_equation) for c in cluster_visual_lines(lines)]


def build_body_fragments(frags: list[Fragment]) -> tuple[list[dict[str, Any]], list[Fragment]]:
    """区分正文段落 / 公式片段。返回 (body_fragments, equation_fragments)。"""
    body: list[dict[str, Any]] = []
    eqs: list[Fragment] = []
    for f in frags:
        text_rough = " ".join(l.text for l in f.lines)
        math_chars = sum(1 for l in f.lines for c in l.chars if is_math_font(c[2]))
        total_chars = sum(len(l.chars) for l in f.lines) or 1
        is_mathish = (f.x0 > 140 and math_chars / total_chars > 0.06) or (f.x0 > 160 and math_chars > 0 and not text_rough.strip().startswith("•"))
        if is_mathish:
            eqs.append(f)
            continue
        # 列表项拆分（• 开头另起一段）
        line_groups: list[list[Line]] = []
        for l in f.lines:
            if l.text.lstrip().startswith("•"):
                line_groups.append([l])
            elif line_groups:
                line_groups[-1].append(l)
            else:
                line_groups.append([l])
        for grp in line_groups:
            if not grp:
                continue
            grp = sorted(grp, key=lambda l: (l.y0, l.x0))
            line_texts = []
            for l in grp:
                # 同一 raw line 内还可能含上下标碎片（例如 Encoder: 与正文在同一行却同属一个 raw line）
                line_texts.append(l.text)
            joined = join_text_parts(line_texts)
            if not joined:
                continue
            body.append(
                {
                    "kind": "paragraph",
                    "page": f.page,
                    "bbox": bbox_union([l.bbox for l in grp]),
                    "text": joined,
                    "lines": grp,
                }
            )
    return body, eqs


# --------------------------------------------------------------------------- #
# 3. 事件序列：标题 / 图 / 表 / 公式 / 段落 / 参考文献
# --------------------------------------------------------------------------- #
def classify_structural(frags: list[Fragment]) -> list[dict[str, Any]]:
    events: list[dict[str, Any]] = []
    for f in frags:
        lines = sorted(f.lines, key=lambda l: (l.y0, l.x0))
        text = join_text_parts([l.text for l in lines])
        sizes = [l.max_size for l in lines]
        bold_ratio = sum(l.bold_ratio * len(l.text) for l in lines) / max(1, sum(len(l.text) for l in lines))
        max_size = max(sizes)
        # 标题（首页大字号）
        if f.page == 1 and max_size >= 15 and bold_ratio > 0.6:
            events.append({"kind": "title", "page": f.page, "bbox": f.bbox, "text": text, "lines": lines})
            continue
        # 首页作者 / 单位信息（标题与 Abstract 之间）
        if f.page == 1 and 170 <= f.y0 <= 355 and max_size < 14:
            events.append({"kind": "meta", "page": f.page, "bbox": f.bbox, "text": text, "lines": lines})
            continue
        # 章节标题：整块几乎全为粗体，字号 >= 9.8，且为编号标题或 Abstract
        is_heading = bold_ratio > 0.82 and max_size >= 9.8 and (
            re.match(r"^\d+(?:\.\d+)*\s+\S", text) or text in {"Abstract"}
        )
        if is_heading:
            m = re.match(r"^(\d+(?:\.\d+)*)\s+(.*)$", text)
            if m:
                number = m.group(1)
                level = number.count(".") + 1
                cid = "sec_" + number.replace(".", "_")
            else:
                number = None
                level = 1
                cid = text.lower().replace(" ", "_")
            events.append(
                {
                    "kind": "heading",
                    "page": f.page,
                    "bbox": f.bbox,
                    "text": text,
                    "lines": lines,
                    "level": level,
                    "number": number,
                    "chapterId": cid,
                }
            )
            continue
        events.append({"kind": "body", "page": f.page, "bbox": f.bbox, "lines": lines})
    return events


def make_literal_block(ev: dict[str, Any], kind: str, text: str | None = None, **extra: Any) -> dict[str, Any]:
    b = {
        "kind": kind,
        "page": ev["page"],
        "rects_pt": [ev["bbox"]],
        "text": text if text is not None else ev["text"],
        "segments": [{"page": ev["page"], "bbox": ev["bbox"], "lines": ev["lines"]}],
        "extra": extra,
    }
    return b


def build_events_and_merge(
    raw_frags: list[Fragment],
    structural_tables: list[dict[str, Any]],
    structural_figures: list[dict[str, Any]],
    structural_footnotes: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """把所有元素按阅读顺序排好，并按论文的排版续行规则合并跨页/跨公式段落。"""
    # 先处理 tables/figures/footnotes 的 line 列表参与排序
    events: list[dict[str, Any]] = []
    for f in raw_frags:
        text = join_text_parts([l.text for l in sorted(f.lines, key=lambda l: (l.y0, l.x0))])
        events.append({"kind": "rawbody", "page": f.page, "bbox": f.bbox, "text": text, "lines": f.lines})
    for tb in structural_tables:
        events.append(
            {
                "kind": "table",
                "page": tb["page"],
                "bbox": tb["bbox"],
                "text": tb["text"],
                "cap_bbox": tb["cap_bbox"],
                "lines": tb["lines"],
                "number": tb["number"],
                "label": tb["label"],
                "caption": tb["caption"],
            }
        )
    for fg in structural_figures:
        events.append(
            {
                "kind": "figure",
                "page": fg["page"],
                "bbox": fg["bbox"],
                "text": fg["text"],
                "lines": fg["lines"],
                "number": fg["number"],
                "label": fg["label"],
                "caption": fg["caption"],
                "imageRects": fg["imageRects"],
            }
        )
    for fn in structural_footnotes:
        events.append(
            {"kind": "footnote", "page": fn["page"], "bbox": fn["bbox"], "text": fn["text"], "lines": fn["lines"]}
        )

    def sort_key(ev: dict[str, Any]) -> tuple[Any, ...]:
        return (ev["page"], round(ev["bbox"][1], 1), round(ev["bbox"][0], 1), 0 if ev["kind"] != "rawbody" else 1)

    events.sort(key=sort_key)

    # 二次分类 rawbody：标题 / meta / 公式 / 正文
    refined: list[dict[str, Any]] = []
    for ev in events:
        if ev["kind"] != "rawbody":
            refined.append(ev)
            continue
        lines = sorted(ev["lines"], key=lambda l: (l.y0, l.x0))
        text = visual_lines_compose(lines)[0]
        total_len = sum(len(l.text) for l in lines) or 1
        bold_ratio = sum(l.bold_ratio * len(l.text) for l in lines) / total_len
        max_size = max(l.max_size for l in lines)
        if ev["page"] == 1 and max_size >= 15 and bold_ratio > 0.6:
            refined.append({**ev, "kind": "title", "text": text})
            continue
        if ev["page"] == 1 and 170 <= ev["bbox"][1] <= 325 and max_size < 14:
            refined.append({**ev, "kind": "meta", "text": text})
            continue
        is_heading = bold_ratio > 0.82 and max_size >= 9.8 and (
            re.match(r"^\d+(?:\.\d+)*\s+\S", text) or text in {"Abstract", "References"}
        )
        if is_heading:
            m = re.match(r"^(\d+(?:\.\d+)*)\s+(.*)$", text)
            if m:
                number = m.group(1)
                level = number.count(".") + 1
                cid = "sec_" + number.replace(".", "_")
            else:
                number = None
                level = 1
                cid = text.lower().replace(" ", "_")
            refined.append({**ev, "kind": "heading", "text": text, "level": level, "number": number, "chapterId": cid})
            continue
        # 公式判断
        math_chars = sum(1 for l in lines for c in l.chars if is_math_font(c[2]))
        total_chars = sum(len(l.chars) for l in lines) or 1
        math_ratio = math_chars / total_chars
        is_eq = ev["bbox"][0] > 140 and math_ratio > 0.06
        if is_eq:
            refined.append({**ev, "kind": "equation"})
            continue
        # 正文 -> 按视觉行重组，再拆分列表项
        groups: list[list[Line]] = []
        for cluster in cluster_visual_lines(lines):
            ctext = cluster_text(cluster)
            if ctext.lstrip().startswith("•"):
                groups.append(list(cluster))
            elif groups:
                groups[-1].extend(cluster)
            else:
                groups.append(list(cluster))
        for grp in groups:
            gtext = visual_lines_compose(grp)[0]
            if not gtext:
                continue
            refined.append(
                {
                    "kind": "body",
                    "page": ev["page"],
                    "bbox": bbox_union([l.bbox for l in grp]),
                    "text": gtext,
                    "lines": grp,
                }
            )
    refined.sort(key=lambda ev: (ev["page"], round(ev["bbox"][1], 1), round(ev["bbox"][0], 1), 0 if ev["kind"] != "body" else 1))

    # ---------------- 顺序扫描并合并段落 ----------------
    result: list[dict[str, Any]] = []
    prev_para: dict[str, Any] | None = None
    gap = {"blocking": False, "equation": False, "float": False}
    in_refs = False
    ref_current: dict[str, Any] | None = None

    def reset_gap() -> None:
        gap["blocking"] = gap["equation"] = gap["float"] = False

    def should_merge(prev: dict[str, Any], ev: dict[str, Any]) -> bool:
        if gap["blocking"] or prev_para is None:
            return False
        ptext = prev["text"].rstrip()
        ntext = ev["text"].lstrip()
        if not ptext or not ntext:
            return False
        ends_hyphen = ptext.endswith("-")
        terminal = ptext.endswith(TERMINAL_PUNCT)
        starts_lower = ntext[:1].islower() or ntext.startswith(("where ", "Where "))
        if gap["equation"] or gap["float"]:
            if ends_hyphen and (starts_lower or ntext[:1].isalpha()):
                return True
            if not terminal and starts_lower:
                return True
            if starts_lower:
                return True
            if ntext.startswith(("Where ", "where ", "This corresponds")):
                return True
            return False
        # 仅跨页
        if ends_hyphen and (starts_lower or ntext[:1].isalpha()):
            return True
        if not terminal and starts_lower:
            return True
        return False

    for ev in refined:
        kind = ev["kind"]

        # 参考文献状态：References 标题之后全部按 [n] 分组
        if in_refs and kind in ("body", "equation", "footnote", "meta"):
            # 参考条目以 [n] 开头；否则为续行
            lines = sorted(ev.get("lines", []), key=lambda l: (l.y0, l.x0))
            for l in lines:
                if re.match(r"^\[\d+\]", l.text.strip()):
                    if ref_current is not None:
                        result.append(ref_current)
                    num = int(re.match(r"^\[(\d+)\]", l.text.strip()).group(1))
                    ref_current = {
                        "kind": "reference",
                        "number": num,
                        "page": ev["page"],
                        "rects_pt": [l.bbox],
                        "lines": [l],
                        "extra": {},
                    }
                elif ref_current is not None:
                    ref_current["lines"].append(l)
                    ref_current["rects_pt"].append(l.bbox)
            continue

        if kind == "heading":
            prev_para = None
            reset_gap()
            if ev["text"].strip() == "References":
                in_refs = True
                ref_current = None
            result.append(
                {
                    "kind": "heading",
                    "page": ev["page"],
                    "rects_pt": [ev["bbox"]],
                    "text": ev["text"],
                    "lines": ev["lines"],
                    "extra": {"level": ev["level"], "number": ev.get("number"), "chapterId": ev["chapterId"]},
                }
            )
            continue

        if kind in ("title", "meta", "footnote", "figure", "table", "equation", "reference"):
            extra: dict[str, Any] = {}
            if kind == "figure":
                extra = {"label": ev["label"], "number": ev["number"], "caption": ev["caption"], "imageRects": ev.get("imageRects", [])}
            if kind == "table":
                extra = {"label": ev["label"], "number": ev["number"], "caption": ev["caption"]}
            if kind == "equation":
                pass
            result.append(
                {
                    "kind": kind,
                    "page": ev["page"],
                    "rects_pt": [ev["bbox"]],
                    "text": ev["text"],
                    "lines": ev["lines"],
                    "extra": extra,
                }
            )
            if kind == "title":
                prev_para = None
                gap["blocking"] = True
            elif kind == "equation":
                gap["equation"] = True
            elif kind in ("figure", "table"):
                gap["float"] = True
            # footnote / meta 不打断段落续接
            continue

        if kind == "body":
            if should_merge(prev_para, ev) and prev_para is not None:
                prev_para["text"] = join_text_parts([prev_para["text"], ev["text"]])
                prev_para["rects_pt"].append(ev["bbox"])
                prev_para["segments"].append({"page": ev["page"], "bbox": ev["bbox"], "lines": ev["lines"]})
                reset_gap()
                continue
            block = {
                "kind": "paragraph",
                "page": ev["page"],
                "rects_pt": [ev["bbox"]],
                "text": ev["text"],
                "segments": [{"page": ev["page"], "bbox": ev["bbox"], "lines": ev["lines"]}],
                "extra": {},
            }
            result.append(block)
            prev_para = block
            reset_gap()
            continue

    if ref_current is not None:
        result.append(ref_current)

    # 合并连续公式块
    merged_result: list[dict[str, Any]] = []
    for blk in result:
        if (
            blk["kind"] == "equation"
            and merged_result
            and merged_result[-1]["kind"] == "equation"
            and merged_result[-1]["page"] == blk["page"]
            and blk["rects_pt"][0][1] - max(r[3] for r in merged_result[-1]["rects_pt"]) <= 12
        ):
            prev = merged_result[-1]
            prev["lines"].extend(blk["lines"])
            prev["rects_pt"] = [bbox_union(prev["rects_pt"] + blk["rects_pt"])]
            continue
        merged_result.append(blk)
    result = merged_result

    # 为每个段落块构建 segment 的展示用文本行；公式块重组视觉行
    for blk in result:
        if blk["kind"] == "equation":
            lines = sorted(blk["lines"], key=lambda l: (l.y0, l.x0))
            vlines = visual_line_texts(lines, for_equation=True)
            blk["text"] = " ".join(v for v in vlines if v.strip())
            blk["extra"]["latex"] = None
            m = re.search(r"\((\d+)\)\s*$", blk["text"])
            if m:
                blk["extra"]["equationNumber"] = int(m.group(1))
            blk["segments"] = [{"page": blk["page"], "bbox": blk["rects_pt"][0], "lines": lines}]
        elif blk["kind"] == "reference":
            lines = sorted(blk["lines"], key=lambda l: (l.y0, l.x0))
            blk["text"] = join_text_parts([l.text for l in lines])
            blk["rects_pt"] = [bbox_union([l.bbox for l in lines])]
            blk["segments"] = [{"page": blk["page"], "bbox": blk["rects_pt"][0], "lines": lines}]
            blk["extra"] = {"refNumber": blk["number"]}
            del blk["number"]
        elif blk["kind"] in ("figure", "table"):
            blk["segments"] = [{"page": blk["page"], "bbox": blk["rects_pt"][0], "lines": blk["lines"]}]
        elif blk["kind"] in ("title", "meta", "footnote", "heading"):
            blk["segments"] = [{"page": blk["page"], "bbox": blk["rects_pt"][0], "lines": blk["lines"]}]
    return result


# --------------------------------------------------------------------------- #
# 4. 章节树 / 归一化坐标 / Wiki 词条
# --------------------------------------------------------------------------- #
def normalize_blocks(result: list[dict[str, Any]], pages: list[dict[str, Any]]) -> list[dict[str, Any]]:
    # 排序：按每个块的首个 rect 所在页与 y 坐标
    def _first_key(b: dict[str, Any]) -> tuple[Any, ...]:
        # 按“第一个段落片段（首屏首位置）”排序：跨页段落必须按起始页定位，不能取所有页里的最小 y
        seg = b["segments"][0] if b.get("segments") else None
        fpage = seg["page"] if seg else b["page"]
        fbbox = seg["bbox"] if seg else b["rects_pt"][0]
        return (fpage, round(fbbox[1], 1), round(fbbox[0], 1), 0 if b["kind"] != "body" else 1)

    result.sort(key=_first_key)
    per_page_seq: dict[int, int] = {}
    blocks: list[dict[str, Any]] = []
    for blk in result:
        first_page = min(r[0] for r in [(min(seg["page"] for seg in blk["segments"]),)]) if blk["segments"] else blk["page"]
        # ID 依据段落第一个 rect 所在页
        id_page = blk["page"]
        per_page_seq[id_page] = per_page_seq.get(id_page, 0) + 1
        bid = f"blk_p{id_page}_{per_page_seq[id_page]:02d}"
        rects: list[dict[str, Any]] = []
        for seg in blk["segments"]:
            pg = pages[seg["page"] - 1]
            for bbox in seg.get("bboxes", [seg["bbox"]]):
                x0, y0, x1, y1 = norm_rect(pg["width"], pg["height"], bbox)
                rects.append({"page": seg["page"], "x0": x0, "y0": y0, "x1": x1, "y1": y1})
        # 同一页内如果多个 rect 去重
        seen = set()
        uniq_rects = []
        for r in rects:
            key = (r["page"], round(r["x0"], 4), round(r["y0"], 4), round(r["x1"], 4), round(r["y1"], 4))
            if key in seen:
                continue
            seen.add(key)
            uniq_rects.append(r)
        out: dict[str, Any] = {
            "id": bid,
            "type": blk["kind"],
            "rects": uniq_rects,
            "text": blk["text"],
            "page": id_page,
        }
        extra = blk.get("extra") or {}
        for k in ("level", "number", "chapterId", "equationNumber", "refNumber", "label", "caption", "imageRects"):
            if k in extra and extra[k] not in (None, [], ""):
                out[k] = extra[k]
        if blk["kind"] == "heading":
            out["type"] = "heading"
        # 保留内部结构用于 Wiki 绑定 / 章节，不进入最终 JSON
        out["_segments"] = blk["segments"]
        blocks.append(out)
    return blocks


def clean_blocks_for_output(blocks: list[dict[str, Any]]) -> list[dict[str, Any]]:
    cleaned = []
    for b in blocks:
        cleaned.append({k: v for k, v in b.items() if not k.startswith("_")})
    return cleaned


def resolve_chapter_id_from_title(text: str) -> tuple[str, int, str | None]:
    m = re.match(r"^(\d+(?:\.\d+)*)\s+(.*)$", text)
    if m:
        number = m.group(1)
        return "sec_" + number.replace(".", "_"), number.count(".") + 1, number
    return text.lower().replace(" ", "_"), 1, None


def build_chapters(blocks: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], list[str]]:
    """按标题层级构建章节树。父章节 blockIds 含其全部后代块（严格阅读顺序）。"""
    chapters: list[dict[str, Any]] = []
    stack: list[dict[str, Any]] = []
    current: dict[str, Any] | None = None
    front_ids: list[str] = []

    def start_chapter(cid: str, title: str, level: int, number: str | None, anchor_block: str | None) -> dict[str, Any]:
        nonlocal current
        while stack and stack[-1]["level"] >= level:
            stack.pop()
        parent = stack[-1] if stack else None
        ch = {
            "id": cid,
            "title": title,
            "level": level,
            "number": number,
            "parentId": parent["id"] if parent else None,
            "children": [],
            "startPage": None,
            "endPage": None,
            "anchorBlockId": anchor_block,
            "headingBlockId": anchor_block if anchor_block else None,
            "blockIds": [],
            "_direct": [],
        }
        if parent:
            parent["children"].append(cid)
        chapters.append(ch)
        stack.append(ch)
        current = ch
        return ch

    for b in blocks:
        if b["type"] == "heading":
            title = b["text"]
            cid = b.get("chapterId") or resolve_chapter_id_from_title(title)[0]
            level = int(b.get("level", 1))
            number = b.get("number")
            # References 之后的标题不会再出现；这里直接开新章
            start_chapter(cid, title, level, number, b["id"])
            for ch in stack:
                ch["blockIds"].append(b["id"])
            continue

        # 致谢段落以 "Acknowledgements" 开头（原文中为行内粗体小标题）
        if b["type"] == "paragraph" and b["text"].startswith("Acknowledgements"):
            start_chapter("acknowledgements", "Acknowledgements", 1, None, b["id"])
            b["_ack"] = True

        if current is None:
            front_ids.append(b["id"])
        else:
            for ch in stack:
                ch["blockIds"].append(b["id"])

    # 补全页码范围
    block_by_id = {b["id"]: b for b in blocks}
    for ch in chapters:
        pages_ = []
        for bid in ch["blockIds"]:
            bb = block_by_id.get(bid)
            if bb:
                pages_.extend(r["page"] for r in bb["rects"])
        if pages_:
            ch["startPage"] = min(pages_)
            ch["endPage"] = max(pages_)
        else:
            ch["startPage"] = ch["endPage"] = 1
    for ch in chapters:
        ch.pop("_direct", None)
    # 按层级整理输出（章节树平坦数组 + parentId / children，前端可自行建树）
    return chapters, front_ids


# --------------------------------------------------------------------------- #
# 5. 字符流（供 Wiki 词条确定性反查坐标）
# --------------------------------------------------------------------------- #
def build_char_stream(block: dict[str, Any], pages: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """返回字符流：每个元素 {ch, page, bbox, line}；跨行连接处的空格为虚拟字符（bbox=None）。
    与段落文本的视觉行重组 / 断词连字符还原规则保持一致，使 block['text'] 与字符流一一对应。
    """
    stream: list[dict[str, Any]] = []
    line_counter = 0
    for si, seg in enumerate(block["_segments"]):
        page = seg["page"]
        clusters = cluster_visual_lines(seg["lines"])
        for cluster in clusters:
            tokens: list[dict[str, Any]] = []
            prev_x1: float | None = None
            for it in sorted(cluster, key=lambda l: l.x0):
                line_key = f"{si}:{line_counter}"
                line_counter += 1
                chars = list(it.chars)
                while chars and chars[0][0].isspace():
                    chars.pop(0)
                while chars and chars[-1][0].isspace():
                    chars.pop()
                if not chars:
                    continue
                if tokens and prev_x1 is not None and (it.x0 - prev_x1) > 1.6:
                    if tokens[-1]["ch"] not in (" ", "-", "/"):
                        tokens.append({"ch": " ", "page": page, "bbox": None, "line": -1})
                for ch, bbox, _font, _size in chars:
                    if ch.isspace():
                        if tokens and tokens[-1]["ch"] != " ":
                            tokens.append({"ch": " ", "page": page, "bbox": None, "line": line_key})
                    else:
                        tokens.append({"ch": ch, "page": page, "bbox": bbox, "line": line_key})
                prev_x1 = it.x1
            while tokens and tokens[0]["ch"] == " ":
                tokens.pop(0)
            while tokens and tokens[-1]["ch"] == " ":
                tokens.pop()
            if not tokens:
                continue
            if stream:
                prev_end = stream[-1]["ch"]
                first_ch = tokens[0]["ch"]
                if prev_end == "-" and first_ch.isalpha():
                    tail = []
                    for x in reversed(stream):
                        if x["ch"] == " ":
                            break
                        tail.append(x["ch"])
                    tail_str = "".join(reversed(tail))
                    m = re.search(r"([A-Za-z]+)-$", tail_str)
                    prefix = m.group(1).lower() if m else ""
                    m2 = re.match(r"([A-Za-z]+)", "".join(t["ch"] for t in tokens))
                    nxt = m2.group(1).lower() if m2 else ""
                    keep = (prefix, nxt) in KEEP_HYPHEN_PAIRS or first_ch.isupper()
                    if not keep:
                        stream.pop()
                elif prev_end == "/":
                    pass
                else:
                    stream.append({"ch": " ", "page": page, "bbox": None, "line": -1})
            stream.extend(tokens)
    folded: list[dict[str, Any]] = []
    for x in stream:
        if x["ch"] == " " and folded and folded[-1]["ch"] == " ":
            continue
        folded.append(x)
    return folded


def ground_term(
    stream: list[dict[str, Any]],
    pattern: re.Pattern[str],
    pages: list[dict[str, Any]],
    *,
    start: int = 0,
) -> list[dict[str, Any]]:
    """在字符流中查找 pattern，返回 [{rects, start, end}]（归一化坐标，按行合并矩形）。"""
    text = "".join(x["ch"] for x in stream)
    out = []
    for m in pattern.finditer(text, start):
        if any(x["ch"].isspace() for x in stream[m.start():m.end()]) and not text[m.start():m.end()].strip():
            continue
        # 逐行合并 bbox
        by_line: dict[str, list[tuple[float, float, float, float]]] = {}
        by_line_page: dict[str, int] = {}
        for x in stream[m.start():m.end()]:
            if x["bbox"] is None:
                continue
            key = x["line"]
            by_line.setdefault(key, []).append(x["bbox"])
            by_line_page[key] = x["page"]
        rects = []
        for key, boxes in by_line.items():
            pg = pages[by_line_page[key] - 1]
            bb = bbox_union(boxes)
            x0, y0, x1, y1 = norm_rect(pg["width"], pg["height"], bb)
            rects.append({"page": by_line_page[key], "x0": x0, "y0": y0, "x1": x1, "y1": y1})
        if rects:
            out.append({"rects": rects, "start": m.start(), "end": m.end()})
    return out


def term_pattern(term: str) -> re.Pattern[str]:
    """为术语生成宽松正则：忽略大小写，词间允许空格/连字符/换行，连字符可选。"""
    # 引用编号（如 [12]）按字面量精确匹配，避免 "12" 命中年份或数字
    if re.fullmatch(r"\[\d+\]", term.strip()):
        return re.compile(re.escape(term.strip()))
    # 拆分为字母数字片段
    parts = re.findall(r"[A-Za-z0-9]+", term)
    escaped = []
    for p in parts:
        escaped.append(re.escape(p))
    body = r"[\s\-]*".join(escaped)
    # 词边界：两端若为字母数字，则要求边界
    prefix = r"(?<![A-Za-z0-9])" if re.match(r"[A-Za-z0-9]", term) else ""
    suffix = r"(?![A-Za-z0-9])" if re.search(r"[A-Za-z0-9]$", term) else ""
    return re.compile(prefix + body + suffix, re.IGNORECASE)


def build_wiki_entities(
    blocks: list[dict[str, Any]],
    pages: list[dict[str, Any]],
    enrichment: dict[str, Any],
) -> list[dict[str, Any]]:
    wiki_specs = enrichment.get("wiki", [])
    if not wiki_specs:
        return []
    # 解析 refTarget
    targets: dict[str, str] = {}
    for b in blocks:
        if b["type"] == "figure" and b.get("label"):
            targets[f"@{b['label'].lower().replace(' ', ':')}"] = b["id"]
        if b["type"] == "table" and b.get("label"):
            targets[f"@{b['label'].lower().replace(' ', ':')}"] = b["id"]
        if b["type"] == "reference" and b.get("refNumber") is not None:
            targets[f"@ref:{b['refNumber']}"] = b["id"]
        if b["type"] == "heading" and b.get("number"):
            targets[f"@sec:{b['number']}"] = b["id"]

    # 为每个块预建字符流（只对 paragraph / heading / caption 之类非参考文献、非公式、非标题进行绑定）
    # 词条只绑定在正文段落上：标题/图表题注/参考文献不挂热区，避免与聚焦/图表交互冲突。
    block_streams: dict[str, list[dict[str, Any]]] = {}
    for b in blocks:
        if b["type"] == "paragraph":
            block_streams[b["id"]] = build_char_stream(b, pages)

    # 按术语长度降序，长术语优先占用字符区间，避免 "attention" 抢占 "Multi-Head Attention"
    specs = sorted(wiki_specs, key=lambda s: -len(s.get("term", "")))
    occupied: dict[str, list[tuple[int, int]]] = {bid: [] for bid in block_streams}
    entities: list[dict[str, Any]] = []
    eid_counter = 0

    for spec in specs:
        term = spec["term"]
        patterns = [term_pattern(a) for a in spec.get("aliases", [term])]
        limit = int(spec.get("limit", 2))
        per_block = int(spec.get("perBlock", 1))
        scope_pages = set(spec.get("pages", [])) if spec.get("pages") else None
        placed = 0
        ref_target_spec = spec.get("refTarget")
        ref_target = targets.get(ref_target_spec) if ref_target_spec else None
        summary = spec.get("summary", "")
        if not summary and ref_target_spec and ref_target_spec.startswith("@ref:"):
            # 用参考文献原文兜底
            for b in blocks:
                if b["id"] == ref_target:
                    summary = "参考文献 " + b["text"]
                    break
        for b in blocks:
            bid = b["id"]
            stream = block_streams.get(bid)
            if stream is None:
                continue
            if scope_pages is not None:
                if not any(r["page"] in scope_pages for r in b["rects"]):
                    continue
            if placed >= limit:
                break
            block_count = 0
            text_lower = None
            # 目标词与块文本快速剪枝
            for pat in patterns:
                if placed >= limit or block_count >= per_block:
                    break
                for hit in ground_term(stream, pat, pages):
                    if placed >= limit or block_count >= per_block:
                        break
                    s, e = hit["start"], hit["end"]
                    if any(not (e <= os_ or s >= oe_) for os_, oe_ in occupied[bid]):
                        continue
                    if any(r["page"] not in [rr["page"] for rr in b["rects"]] for r in hit["rects"]):
                        # 命中跨出块范围（几乎不会发生），过滤
                        continue
                    occupied[bid].append((s, e))
                    eid_counter += 1
                    ent: dict[str, Any] = {
                        "id": f"wiki_{eid_counter:03d}",
                        "term": term,
                        "kind": spec.get("kind", "concept"),
                        "blockId": bid,
                        "rects": hit["rects"],
                        "summary": summary,
                    }
                    if ref_target:
                        ent["refTarget"] = ref_target
                        ent["refLabel"] = ref_target_spec
                    entities.append(ent)
                    placed += 1
                    block_count += 1
                    break  # 每个 pattern 在一个块里最多命中一次
    return entities


# --------------------------------------------------------------------------- #
# 6. 主流程
# --------------------------------------------------------------------------- #
def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--pdf", required=True)
    ap.add_argument("--enrichment", default=None)
    ap.add_argument("--out", required=True)
    ap.add_argument("--copy-pdf", default=None)
    ap.add_argument("--doc-id", default="attention-is-all-you-need")
    args = ap.parse_args()

    pdf_path = Path(args.pdf)
    doc = fitz.open(pdf_path)
    pages, _ = extract_lines(doc)
    page_widths = {p["page"]: p["width"] for p in pages}
    page_heights = {p["page"]: p["height"] for p in pages}

    consumed_lines: set[int] = set()
    consumed_images: set[tuple[int, int]] = set()

    tables = detect_tables(pages, consumed_lines)
    figures = detect_figures(pages, consumed_lines, consumed_images)
    for tbl in tables:
        for l in tbl["lines"]:
            consumed_lines.add(id(l))
    footnotes = detect_footnotes(pages, consumed_lines)

    raw_frags = group_raw_blocks(pages, consumed_lines)
    raw_frags = merge_same_line_blocks(raw_frags)

    result = build_events_and_merge(raw_frags, tables, figures, footnotes)
    blocks = normalize_blocks(result, pages)

    # 章节树
    chapters, front_ids = build_chapters(blocks)

    # 语义增强：译文 / 精讲
    enrichment: dict[str, Any] = {}
    if args.enrichment and Path(args.enrichment).exists():
        enrichment = json.loads(Path(args.enrichment).read_text(encoding="utf-8"))
    enrich_blocks = enrichment.get("blocks", {})
    for b in blocks:
        e = enrich_blocks.get(b["id"])
        if not e:
            continue
        if e.get("translation"):
            b["translation"] = e["translation"]
        if e.get("insight"):
            b["insight"] = e["insight"]
        if e.get("title"):
            b["enrichTitle"] = e["title"]

    wiki_entities = build_wiki_entities(blocks, pages, enrichment)

    # v1.1 数据契约增量字段：稳定的 MinerU 风格定位符 / 解析档位 / 是否含视觉资产。
    # 本轮解析代理层由 PyMuPDF 模拟 MinerU 输出契约，parseTier 标记为 proxy，不冒充 MinerU。
    for b in blocks:
        m_id = re.match(r"blk_p(\d+)_(\d+)$", b["id"])
        pno = int(m_id.group(1)) if m_id else b["page"]
        bno = int(m_id.group(2)) if m_id else 0
        b["mineruLocator"] = f"doc:attn17/tier:proxy/page:{pno}/block:{bno:02d}"
        b["parseTier"] = "proxy"
        b["hasVisualAsset"] = b["type"] in ("figure", "table", "equation")

    meta = dict(enrichment.get("meta", {}))
    meta["parser"] = "pymupdf-proxy"  # 解析代理层如实自报，不冒充 MinerU
    manifest = {
        "docId": args.doc_id,
        "title": next((b["text"] for b in blocks if b["type"] == "title"), enrichment.get("meta", {}).get("title", "")),
        "meta": meta,
        "pdfUrl": "/pdf/paper.pdf",
        "pageMeta": [
            {"page": p["page"], "widthPt": p["width"], "heightPt": p["height"]} for p in pages
        ],
        "frontBlockIds": front_ids,
        "chapters": chapters,
        "blocks": {b["id"]: clean_blocks_for_output([b])[0] for b in blocks},
        "blockOrder": [b["id"] for b in blocks],
        "wikiEntities": wiki_entities,
    }

    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")

    if args.copy_pdf:
        dest = Path(args.copy_pdf)
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(pdf_path, dest)

    # 便于人审的摘要
    counts = Counter(b["type"] for b in manifest["blocks"].values())
    print(f"[manifest] pages={len(pages)} blocks={len(blocks)} {dict(counts)} wiki={len(wiki_entities)} chapters={len(chapters)}")
    for ch in chapters:
        print(f"  {'  ' * (ch['level'] - 1)}{ch['id']:<14} L{ch['level']} p{ch['startPage']}-{ch['endPage']} blocks={len(ch['blockIds'])}  {ch['title']}")


if __name__ == "__main__":
    main()
