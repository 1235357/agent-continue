"""Deterministic stdlib Draw.io XML -> standalone portable SVG compiler for Kunling 2-panel diagrams."""
from __future__ import annotations

import argparse
from dataclasses import dataclass
from html import escape, unescape
from html.parser import HTMLParser
from pathlib import Path
import re
import sys
import xml.etree.ElementTree as ET


REPO_ROOT = Path(__file__).resolve().parents[1]
DEFAULT_FIGURES_DIR = REPO_ROOT / "docs" / "figures"

FONT_STACK = "'Inter', 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', system-ui, -apple-system, sans-serif"

FORBIDDEN_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("personal host alias", re.compile(r"\bzye-(?:15|18)\b", re.IGNORECASE)),
    ("private vendor name", re.compile(r"\bEasyConnect\b", re.IGNORECASE)),
    ("private slash command", re.compile(r"/elephant-goldfish\b", re.IGNORECASE)),
    ("external arrow glyph", re.compile(r"↗")),
    ("OpenAI admin key prefix", re.compile(r"\bsk-admin-[A-Za-z0-9_-]{8,}")),
    ("private LAN octet leak", re.compile(r"(?<!\d)(?:10\.\d{1,3}|192\.168|129\.105)\.\d{1,3}\.\d{1,3}(?!\d)")),
)


@dataclass(frozen=True)
class TextSegment:
    text: str
    bold: bool = False
    italic: bool = False
    color: str | None = None


@dataclass(frozen=True)
class Vertex:
    cid: str
    parent: str
    value: str
    style: dict[str, str]
    x: float
    y: float
    w: float
    h: float


@dataclass(frozen=True)
class Edge:
    cid: str
    value: str
    style: dict[str, str]
    source: str
    target: str
    points: list[tuple[float, float]]
    offset: tuple[float, float]


class _RichLabelParser(HTMLParser):
    """Parses Draw.io HTML-lite labels (<b>, <i>, <br>, <div>, <font color>) into styled lines."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=False)
        self.lines: list[list[TextSegment]] = [[]]
        self._bold_depth = 0
        self._italic_depth = 0
        self._color_stack: list[str] = []

    def _new_line(self) -> None:
        self.lines.append([])

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        t = tag.lower()
        if t in ("b", "strong"):
            self._bold_depth += 1
        elif t in ("i", "em"):
            self._italic_depth += 1
        elif t == "br":
            self._new_line()
        elif t == "div":
            if self.lines[-1]:
                self._new_line()
        elif t == "font":
            attr_map = dict(attrs)
            col = attr_map.get("color")
            self._color_stack.append(col.strip() if col else "")

    def handle_endtag(self, tag: str) -> None:
        t = tag.lower()
        if t in ("b", "strong"):
            self._bold_depth = max(0, self._bold_depth - 1)
        elif t in ("i", "em"):
            self._italic_depth = max(0, self._italic_depth - 1)
        elif t == "font" and self._color_stack:
            self._color_stack.pop()

    def handle_data(self, data: str) -> None:
        if not data:
            return
        chunks = data.split("\n")
        color = next((c for c in reversed(self._color_stack) if c), None)
        for idx, chunk in enumerate(chunks):
            if idx > 0:
                self._new_line()
            cleaned = chunk
            if cleaned:
                self.lines[-1].append(
                    TextSegment(
                        text=cleaned,
                        bold=self._bold_depth > 0,
                        italic=self._italic_depth > 0,
                        color=color,
                    )
                )

    def handle_entityref(self, name: str) -> None:
        ch = "\xa0" if name == "nbsp" else unescape(f"&{name};")
        self.handle_data(ch)

    def handle_charref(self, name: str) -> None:
        self.handle_data(unescape(f"&#{name};"))


def parse_rich_label(raw: str) -> list[list[TextSegment]]:
    if not raw:
        return []
    text = unescape(raw)
    parser = _RichLabelParser()
    parser.feed(text)
    parser.close()
    lines = parser.lines
    while lines and not lines[-1]:
        lines.pop()
    return lines


def parse_style(style_str: str) -> dict[str, str]:
    out: dict[str, str] = {}
    for item in (style_str or "").split(";"):
        part = item.strip()
        if not part:
            continue
        if "=" in part:
            k, v = part.split("=", 1)
            out[k.strip()] = v.strip()
        else:
            out[part] = "1"
    return out


def _color_id(hex_color: str) -> str:
    return re.sub(r"[^0-9a-zA-Z]", "", hex_color or "333333") or "333333"


def _estimate_line_width(segments: list[TextSegment], font_size: float) -> float:
    total = 0.0
    for seg in segments:
        factor = 0.60 if seg.bold else 0.54
        for ch in seg.text:
            code = ord(ch)
            if code >= 0x2E80:
                total += font_size * (1.02 if seg.bold else 0.96)
            elif ch in "mwMW@%&":
                total += font_size * (factor + 0.18)
            elif ch in "ilI1.,:;|!'` ":
                total += font_size * 0.34
            elif ch in "①②③④⑤⑥⑦⑧⑨⑩":
                total += font_size * 1.05
            else:
                total += font_size * factor
    return total


def _rects_overlap(
    a: tuple[float, float, float, float],
    b: tuple[float, float, float, float],
    pad: float = 0.0,
) -> bool:
    return (
        a[0] < b[2] + pad
        and a[2] > b[0] - pad
        and a[1] < b[3] + pad
        and a[3] > b[1] - pad
    )


def _is_container_vertex(v: Vertex) -> bool:
    style = v.style
    if v.cid.startswith("lane") and style.get("horizontal") != "0":
        return True
    if v.cid in ("panel", "tiers", "subpanel") or style.get("verticalAlign") == "top":
        return True
    if style.get("fillColor") == "none" and not v.value.strip():
        return True
    return False


def _render_tspan_line(segments: list[TextSegment], default_color: str) -> str:
    if not segments:
        return "&#160;"
    parts: list[str] = []
    for seg in segments:
        attrs: list[str] = []
        if seg.bold:
            attrs.append('font-weight="700"')
        if seg.italic:
            attrs.append('font-style="italic"')
        if seg.color and seg.color != default_color:
            attrs.append(f'fill="{escape(seg.color)}"')
        if attrs:
            parts.append(f"<tspan {' '.join(attrs)}>{escape(seg.text)}</tspan>")
        else:
            parts.append(escape(seg.text))
    return "".join(parts)


def _clamp_pill_center(
    cx: float,
    cy: float,
    lbl_w: float,
    lbl_h: float,
    width: int,
    height: int,
) -> tuple[float, float]:
    min_x = 12.0 + lbl_w / 2.0
    max_x = float(width) - 12.0 - lbl_w / 2.0
    min_y = 42.0 + lbl_h / 2.0
    max_y = float(height) - 34.0 - lbl_h / 2.0
    clamped_x = min(max(cx, min_x), max_x) if min_x <= max_x else cx
    clamped_y = min(max(cy, min_y), max_y) if min_y <= max_y else cy
    return clamped_x, clamped_y


def _choose_edge_pill(
    mx: float,
    my: float,
    lbl_w: float,
    lbl_h: float,
    width: int,
    height: int,
    obstacle_rects: list[tuple[float, float, float, float]],
    placed_pills: list[tuple[float, float, float, float]],
    other_wire_rects: list[tuple[float, float, float, float]] | None = None,
) -> tuple[float, float]:
    def _pill_for(cx: float, cy: float) -> tuple[float, float, float, float]:
        return (cx - lbl_w / 2.0, cy - lbl_h / 2.0, cx + lbl_w / 2.0, cy + lbl_h / 2.0)

    candidates: list[tuple[float, float]] = [(mx, my)]
    for dy in (-22.0, 22.0, -38.0, 38.0, 0.0, -56.0, 56.0):
        for dx in (0.0, -80.0, 80.0, -140.0, 140.0, -210.0, 210.0):
            candidates.append((mx + dx, my + dy))

    mid_pill = _pill_for(mx, my)
    hit_boxes = [r for r in obstacle_rects if _rects_overlap(mid_pill, r, pad=2.0)]
    if hit_boxes:
        top_cy = min(r[1] for r in hit_boxes) - lbl_h / 2.0 - 4.0
        bot_cy = max(r[3] for r in hit_boxes) + lbl_h / 2.0 + 4.0
        left_cx = min(r[0] for r in hit_boxes) - lbl_w / 2.0 - 6.0
        right_cx = max(r[2] for r in hit_boxes) + lbl_w / 2.0 + 6.0
        candidates.extend(
            [
                (mx, top_cy),
                (mx, bot_cy),
                (left_cx, my),
                (right_cx, my),
            ]
        )

    wires = other_wire_rects or []
    for raw_cx, raw_cy in candidates:
        cx, cy = _clamp_pill_center(raw_cx, raw_cy, lbl_w, lbl_h, width, height)
        pill = _pill_for(cx, cy)
        if any(_rects_overlap(pill, vr, pad=2.0) for vr in obstacle_rects):
            continue
        if any(_rects_overlap(pill, pr, pad=2.0) for pr in placed_pills):
            continue
        if any(_rects_overlap(pill, wr, pad=3.0) for wr in wires):
            continue
        return cx, cy

    # Fallback: allow touching wires only if avoiding leaf boxes and other pills leaves no choice.
    for raw_cx, raw_cy in candidates:
        cx, cy = _clamp_pill_center(raw_cx, raw_cy, lbl_w, lbl_h, width, height)
        pill = _pill_for(cx, cy)
        if any(_rects_overlap(pill, vr, pad=2.0) for vr in obstacle_rects):
            continue
        if any(_rects_overlap(pill, pr, pad=2.0) for pr in placed_pills):
            continue
        return cx, cy

    return _clamp_pill_center(mx, my, lbl_w, lbl_h, width, height)


def _anchor_point(v: Vertex, x_ratio: float, y_ratio: float) -> tuple[float, float]:
    return (v.x + x_ratio * v.w, v.y + y_ratio * v.h)


def _route_edge_points(edge: Edge, vertex_map: dict[str, Vertex]) -> list[tuple[float, float]]:
    pts: list[tuple[float, float]] = []
    style = edge.style
    src = vertex_map.get(edge.source)
    dst = vertex_map.get(edge.target)

    if src is not None:
        ex = float(style.get("exitX", "0.5"))
        ey = float(style.get("exitY", "1.0"))
        pts.append(_anchor_point(src, ex, ey))

    pts.extend(edge.points)

    if dst is not None:
        nx = float(style.get("entryX", "0.5"))
        ny = float(style.get("entryY", "0.0"))
        pts.append(_anchor_point(dst, nx, ny))

    if len(pts) == 2:
        (sx, sy), (tx, ty) = pts
        if abs(sx - tx) > 2.0 and abs(sy - ty) > 2.0:
            ex = float(style.get("exitX", "0.5"))
            ey = float(style.get("exitY", "1.0"))
            nx = float(style.get("entryX", "0.5"))
            ny = float(style.get("entryY", "0.0"))
            horiz_exit = ex in (0.0, 1.0) and ey not in (0.0, 1.0)
            horiz_entry = nx in (0.0, 1.0) and ny not in (0.0, 1.0)
            if horiz_exit and not horiz_entry:
                pts = [(sx, sy), (tx, sy), (tx, ty)]
            elif not horiz_exit and horiz_entry:
                pts = [(sx, sy), (sx, ty), (tx, ty)]
            elif horiz_exit and horiz_entry:
                mid_x = (sx + tx) / 2.0
                pts = [(sx, sy), (mid_x, sy), (mid_x, ty), (tx, ty)]
            else:
                mid_y = (sy + ty) / 2.0
                pts = [(sx, sy), (sx, mid_y), (tx, mid_y), (tx, ty)]

    deduped: list[tuple[float, float]] = []
    for pt in pts:
        if not deduped or abs(pt[0] - deduped[-1][0]) > 0.5 or abs(pt[1] - deduped[-1][1]) > 0.5:
            deduped.append(pt)
    return deduped


def _validate_vertex_text_fit(v: Vertex, lines: list[list[TextSegment]], font_size: float) -> None:
    if not lines or "text" in v.style or v.style.get("horizontal") == "0":
        return
    if _is_container_vertex(v):
        return
    line_h = font_size * 1.38
    total_h = len(lines) * line_h
    if total_h > v.h - 4.0:
        raise ValueError(
            f"Vertex '{v.cid}' text height ({total_h:.1f}px) exceeds box height ({v.h:.1f}px)"
        )
    is_rhombus = "rhombus" in v.style
    start_dy = -total_h / 2.0 + line_h / 2.0
    for idx, line in enumerate(lines):
        est_w = _estimate_line_width(line, font_size)
        if is_rhombus:
            dy = start_dy + idx * line_h
            avail_w = v.w * max(0.0, 1.0 - 2.0 * abs(dy) / max(1.0, v.h)) - 12.0
            if est_w > avail_w:
                text_preview = "".join(s.text for s in line)
                raise ValueError(
                    f"Diamond '{v.cid}' line {idx + 1} ('{text_preview}') width {est_w:.1f}px exceeds diamond span {avail_w:.1f}px"
                )
        else:
            avail_w = v.w - 14.0
            if est_w > avail_w:
                text_preview = "".join(s.text for s in line)
                raise ValueError(
                    f"Vertex '{v.cid}' line {idx + 1} ('{text_preview}') width {est_w:.1f}px exceeds box width {avail_w:.1f}px"
                )


def _scan_sanitization(text: str, label: str) -> None:
    for desc, pat in FORBIDDEN_PATTERNS:
        m = pat.search(text)
        if m:
            raise ValueError(f"{label} failed sanitization ({desc}: {m.group(0)!r})")


def render_drawio_to_svg(drawio_path: Path) -> str:
    raw_xml = drawio_path.read_text(encoding="utf-8")
    _scan_sanitization(raw_xml, drawio_path.name)
    root = ET.fromstring(raw_xml)
    model = root.find(".//mxGraphModel")
    if model is None:
        raise ValueError(f"Missing mxGraphModel in {drawio_path}")

    width = int(float(model.attrib.get("pageWidth", "1440")))
    height = int(float(model.attrib.get("pageHeight", "720")))
    bg = model.attrib.get("background", "#ffffff")

    vertices: list[Vertex] = []
    vertex_map: dict[str, Vertex] = {}
    edges: list[Edge] = []

    for cell in root.findall(".//mxCell"):
        cid = cell.attrib.get("id", "")
        style = parse_style(cell.attrib.get("style", ""))
        val = cell.attrib.get("value", "")
        geo = cell.find("mxGeometry")
        if geo is None:
            continue
        if cell.attrib.get("vertex") == "1":
            v = Vertex(
                cid=cid,
                parent=cell.attrib.get("parent", "1"),
                value=val,
                style=style,
                x=float(geo.attrib.get("x", "0")),
                y=float(geo.attrib.get("y", "0")),
                w=float(geo.attrib.get("width", "0")),
                h=float(geo.attrib.get("height", "0")),
            )
            vertices.append(v)
            vertex_map[cid] = v
        elif cell.attrib.get("edge") == "1":
            pts: list[tuple[float, float]] = []
            arr = geo.find("Array[@as='points']")
            if arr is not None:
                for pt in arr.findall("mxPoint"):
                    pts.append((float(pt.attrib["x"]), float(pt.attrib["y"])))
            off_x, off_y = 0.0, 0.0
            off_el = geo.find("mxPoint[@as='offset']")
            if off_el is not None:
                off_x = float(off_el.attrib.get("x", "0"))
                off_y = float(off_el.attrib.get("y", "0"))
            edges.append(
                Edge(
                    cid=cid,
                    value=val,
                    style=style,
                    source=cell.attrib.get("source", ""),
                    target=cell.attrib.get("target", ""),
                    points=pts,
                    offset=(off_x, off_y),
                )
            )

    edge_colors = sorted({e.style.get("strokeColor", "#333333") for e in edges})
    defs_lines = [
        f'    <marker id="arrow-{_color_id(col)}" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto">'
        f'<path d="M 0 1 L 10 5 L 0 9 z" fill="{escape(col)}" /></marker>'
        for col in edge_colors
    ]

    svg_parts: list[str] = [
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" viewBox="0 0 {width} {height}" role="img" aria-label="{escape(drawio_path.stem)}">',
        "  <style>",
        f"    text {{ font-family: {FONT_STACK}; }}",
        "  </style>",
        "  <defs>\n" + "\n".join(defs_lines) + "\n  </defs>",
        f'  <rect x="0" y="0" width="{width}" height="{height}" fill="{escape(bg)}" />',
    ]

    leaf_rects: list[tuple[float, float, float, float]] = []

    for v in vertices:
        st = v.style
        fill = st.get("fillColor", "#ffffff")
        stroke = st.get("strokeColor", "#6c8ebf")
        stroke_w = float(st.get("strokeWidth", "1.5" if _is_container_vertex(v) else "2"))
        font_size = float(st.get("fontSize", "12"))
        ink = st.get("fontColor", "#172033")
        lines = parse_rich_label(v.value)
        _validate_vertex_text_fit(v, lines, font_size)

        if "text" in st:
            align = st.get("align", "left")
            anchor = "middle" if align == "center" else ("end" if align == "right" else "start")
            tx = v.x + v.w / 2.0 if anchor == "middle" else (v.x + v.w if anchor == "end" else v.x)
            line_h = font_size * 1.35
            start_y = v.y + v.h / 2.0 - ((len(lines) - 1) * line_h) / 2.0 + font_size * 0.35
            for idx, segs in enumerate(lines):
                ty = start_y + idx * line_h
                svg_parts.append(
                    f'  <text x="{tx:.1f}" y="{ty:.1f}" font-size="{font_size:.1f}" text-anchor="{anchor}" fill="{escape(ink)}">'
                    + _render_tspan_line(segs, ink)
                    + "</text>"
                )
            continue

        if st.get("horizontal") == "0":
            fill_attr = "none" if fill == "none" else escape(fill)
            svg_parts.append(
                f'  <g data-vertex="{escape(v.cid)}">'
                f'<rect x="{v.x:.1f}" y="{v.y:.1f}" width="{v.w:.1f}" height="{v.h:.1f}" rx="4" fill="{fill_attr}" stroke="{escape(stroke)}" stroke-width="{stroke_w:.1f}" />'
            )
            cx = v.x + v.w / 2.0
            cy = v.y + v.h / 2.0
            line_h = font_size * 1.25
            start_dy = -((len(lines) - 1) * line_h) / 2.0
            for idx, segs in enumerate(lines):
                ly = cy + start_dy + idx * line_h
                svg_parts.append(
                    f'<text x="{cx:.1f}" y="{ly:.1f}" font-size="{font_size:.1f}" font-weight="700" text-anchor="middle" dominant-baseline="central" fill="{escape(ink)}" '
                    f'transform="rotate(-90 {cx:.1f} {cy:.1f})">'
                    + _render_tspan_line(segs, ink)
                    + "</text>"
                )
            svg_parts.append("</g>")
            continue

        dash_attr = ""
        if st.get("dashed") == "1":
            pat = st.get("dashPattern", "8 4").replace(" ", " ")
            dash_attr = f' stroke-dasharray="{escape(pat)}"'
        fill_attr = "none" if fill == "none" else escape(fill)

        if "rhombus" in st:
            cx = v.x + v.w / 2.0
            cy = v.y + v.h / 2.0
            poly = f"{cx:.1f},{v.y:.1f} {v.x + v.w:.1f},{cy:.1f} {cx:.1f},{v.y + v.h:.1f} {v.x:.1f},{cy:.1f}"
            leaf_rects.append((v.x, v.y, v.x + v.w, v.y + v.h))
            text_nodes: list[str] = []
            line_h = font_size * 1.38
            start_y = cy - ((len(lines) - 1) * line_h) / 2.0 + font_size * 0.34
            for idx, segs in enumerate(lines):
                ly = start_y + idx * line_h
                text_nodes.append(
                    f'<text x="{cx:.1f}" y="{ly:.1f}" font-size="{font_size:.1f}" text-anchor="middle" fill="{escape(ink)}">'
                    + _render_tspan_line(segs, ink)
                    + "</text>"
                )
            svg_parts.append(
                f'  <g data-vertex="{escape(v.cid)}">'
                f'<polygon points="{poly}" fill="{fill_attr}" stroke="{escape(stroke)}" stroke-width="{stroke_w:.1f}" stroke-linejoin="round"{dash_attr} />'
                + "".join(text_nodes)
                + "</g>"
            )
            continue

        rx = 0.0
        if st.get("rounded") == "1":
            arc = float(st.get("arcSize", "10"))
            rx = min(v.w, v.h) * (arc / 200.0) * 1.6 if arc >= 18 else min(10.0, arc * 0.8)

        is_container = _is_container_vertex(v)
        if not is_container:
            leaf_rects.append((v.x, v.y, v.x + v.w, v.y + v.h))

        shape_svg = (
            f'<rect x="{v.x:.1f}" y="{v.y:.1f}" width="{v.w:.1f}" height="{v.h:.1f}" '
            f'rx="{rx:.1f}" fill="{fill_attr}" stroke="{escape(stroke)}" stroke-width="{stroke_w:.1f}"{dash_attr} />'
        )
        text_nodes = []
        if lines:
            align = st.get("align", "center")
            anchor = "start" if align == "left" else ("end" if align == "right" else "middle")
            spacing_left = float(st.get("spacing", st.get("spacingLeft", "10")))
            tx = v.x + spacing_left if anchor == "start" else (v.x + v.w - spacing_left if anchor == "end" else v.x + v.w / 2.0)
            line_h = font_size * 1.38
            if st.get("verticalAlign") == "top":
                top_pad = float(st.get("spacingTop", "8"))
                start_y = v.y + top_pad + font_size * 1.05
            else:
                start_y = v.y + v.h / 2.0 - ((len(lines) - 1) * line_h) / 2.0 + font_size * 0.34
            font_weight = ' font-weight="700"' if st.get("fontStyle") == "1" else ""
            for idx, segs in enumerate(lines):
                ly = start_y + idx * line_h
                text_nodes.append(
                    f'<text x="{tx:.1f}" y="{ly:.1f}" font-size="{font_size:.1f}"{font_weight} text-anchor="{anchor}" fill="{escape(ink)}">'
                    + _render_tspan_line(segs, ink)
                    + "</text>"
                )
        svg_parts.append(f'  <g data-vertex="{escape(v.cid)}">{shape_svg}{"".join(text_nodes)}</g>')

    placed_pills: list[tuple[float, float, float, float]] = []
    routed_edges: list[tuple[Edge, list[tuple[float, float]], list[tuple[float, float, float, float]]]] = []
    for edge in edges:
        pts = _route_edge_points(edge, vertex_map)
        if len(pts) < 2:
            continue
        seg_rects: list[tuple[float, float, float, float]] = []
        for p1, p2 in zip(pts, pts[1:]):
            seg_rects.append((min(p1[0], p2[0]) - 2.0, min(p1[1], p2[1]) - 2.0, max(p1[0], p2[0]) + 2.0, max(p1[1], p2[1]) + 2.0))
        routed_edges.append((edge, pts, seg_rects))

    for idx_edge, (edge, pts, _segs) in enumerate(routed_edges):
        other_wires = [r for j, (_, _, srs) in enumerate(routed_edges) if j != idx_edge for r in srs]
        col = edge.style.get("strokeColor", "#333333")
        sw = float(edge.style.get("strokeWidth", "2.5"))
        dash = ""
        if edge.style.get("dashed") == "1":
            pat = edge.style.get("dashPattern", "8 4")
            dash = f' stroke-dasharray="{escape(pat)}"'
        pts_str = " ".join(f"{px:.1f},{py:.1f}" for px, py in pts)

        best_mid = ((pts[0][0] + pts[1][0]) / 2.0, (pts[0][1] + pts[1][1]) / 2.0)
        best_len = -1.0
        for p1, p2 in zip(pts, pts[1:]):
            seg_len = abs(p2[0] - p1[0]) + abs(p2[1] - p1[1])
            if seg_len > best_len:
                best_len = seg_len
                best_mid = ((p1[0] + p2[0]) / 2.0, (p1[1] + p2[1]) / 2.0)

        mx = best_mid[0] + edge.offset[0]
        my = best_mid[1] + edge.offset[1]

        pill_fragment = ""
        lines = parse_rich_label(edge.value)
        if lines:
            efont = float(edge.style.get("fontSize", "10.5"))
            line_h = efont * 1.32
            max_w = max(_estimate_line_width(ln, efont) for ln in lines)
            lbl_w = max(46.0, max_w + 14.0)
            lbl_h = max(18.0, len(lines) * line_h + 6.0)
            cx, cy = _choose_edge_pill(mx, my, lbl_w, lbl_h, width, height, leaf_rects, placed_pills, other_wires)
            placed_pills.append((cx - lbl_w / 2.0, cy - lbl_h / 2.0, cx + lbl_w / 2.0, cy + lbl_h / 2.0))
            bg_col = edge.style.get("labelBackgroundColor", "#ffffff")
            pill_lines: list[str] = []
            start_y = cy - ((len(lines) - 1) * line_h) / 2.0 + efont * 0.34
            for idx, segs in enumerate(lines):
                ly = start_y + idx * line_h
                pill_lines.append(
                    f'<text x="{cx:.1f}" y="{ly:.1f}" font-size="{efont:.1f}" text-anchor="middle" fill="#1e293b">'
                    + _render_tspan_line(segs, "#1e293b")
                    + "</text>"
                )
            pill_fragment = (
                f'<rect x="{cx - lbl_w / 2.0:.1f}" y="{cy - lbl_h / 2.0:.1f}" width="{lbl_w:.1f}" height="{lbl_h:.1f}" '
                f'rx="4" fill="{escape(bg_col)}" stroke="#e2e8f0" stroke-width="0.9" />'
                + "".join(pill_lines)
            )

        svg_parts.append(
            f'  <g data-edge="{escape(edge.cid)}">'
            f'<polyline points="{pts_str}" fill="none" stroke="{escape(col)}" stroke-width="{sw:.1f}" stroke-linejoin="round"{dash} marker-end="url(#arrow-{_color_id(col)})" />'
            + pill_fragment
            + "</g>"
        )

    svg_parts.append("</svg>")
    svg_text = "\n".join(svg_parts) + "\n"
    ET.fromstring(svg_text)
    _scan_sanitization(svg_text, f"{drawio_path.stem}.svg")
    return svg_text


def render_directory(figures_dir: Path = DEFAULT_FIGURES_DIR) -> list[Path]:
    written: list[Path] = []
    for drawio_path in sorted(figures_dir.glob("*.drawio")):
        svg_text = render_drawio_to_svg(drawio_path)
        out_path = drawio_path.with_suffix(".svg")
        with out_path.open("w", encoding="utf-8", newline="\n") as fh:
            fh.write(svg_text)
        written.append(out_path)
    return written


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Compile Kunling 2-panel .drawio diagrams into standalone SVGs.")
    parser.add_argument("figures_dir", nargs="?", default=str(DEFAULT_FIGURES_DIR))
    args = parser.parse_args(argv)
    written = render_directory(Path(args.figures_dir))
    if not written:
        print(f"No .drawio files found in {args.figures_dir}", file=sys.stderr)
        return 1
    for p in written:
        print(f"Rendered {p.relative_to(REPO_ROOT)} ({p.stat().st_size} B)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
