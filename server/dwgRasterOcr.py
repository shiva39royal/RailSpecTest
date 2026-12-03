#!/usr/bin/env python3
"""
Unified High-DPI Tiled Vector Rasterizer & Multi-Pass OCR Engine for DWG/DXF layouts.

Renders parsed CAD primitives cleanly into overlapping spatial tiles (scaling text strokes
dynamically to ~34px height, stripping interfering long horizontal/vertical rail & underline
strokes from text tiles) and runs parallel Tesseract v5 (+ optional RapidOCR cross-check),
dense-yard high-zoom refinement, and 4-direction local head zoom OCR with isolated word crops.

Supports streaming NDJSON input (header line + entity batches) so 100K-500K+ entity DWGs
process cleanly without hitting V8 JSON string limits.
"""
import json
import math
import os
import re
import shutil
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor

_user_site = os.path.expanduser(r"~\AppData\Local\Programs\Python\Python312\Lib\site-packages")
if os.path.exists(_user_site) and _user_site not in sys.path:
    sys.path.insert(0, _user_site)

import cv2  # type: ignore[import-not-found]
import numpy as np  # type: ignore[import-not-found]
from scipy.spatial import cKDTree  # type: ignore[import-not-found]

try:
    from rapidocr_onnxruntime import RapidOCR  # type: ignore[import-not-found]
    _rapid_ocr = RapidOCR()
except Exception:
    _rapid_ocr = None

_TESS_BIN = shutil.which("tesseract") or r"C:\Program Files\Tesseract-OCR\tesseract.exe"


def clean_dwg_ocr_token(raw: str) -> str:
    if not raw:
        return ""
    s = re.sub(r'^[\[\{\|\\"\'`_=~,;.-]+', '', raw.strip())
    while s and s[-1] in ']}\\|"\'`_=~,;.-)':
        if s[-1] == ')' and s.count('(') >= s.count(')') and '(' in s:
            break
        s = s[:-1]
    s = s.strip()
    if not s:
        return ""
    up = s.upper()
    if re.match(r'^\([A-Z]{2,6}\)$', up):
        return up
    if len(s) >= 3 and s.startswith('(') and s.endswith(')') and '(' not in s[1:-1]:
        s = s[1:-1].strip()
    elif len(s) >= 5 and s.startswith('(') and s.endswith('))'):
        s = s[1:-1].strip()
    if not s:
        return ""
    m_auto_unclosed = re.match(r'^(S?[1-9]\d{3})\(([12])$', s, re.IGNORECASE)
    if m_auto_unclosed:
        s = f"{m_auto_unclosed.group(1).upper()}({m_auto_unclosed.group(2)})"
    up = s.upper()

    if '/' in up:
        parts = []
        raw_parts = up.split('/')
        for idx_p, p in enumerate(raw_parts):
            if re.match(r'^\$[0-9OQ]{1,4}[A-Z]?$', p):
                p = 'S' + p[1:]
            if re.match(r'^1D[0-9OQ]{1,3}[A-Z]?$', p):
                p = 'ID' + p[2:]
            # Trailing 0 misread for D after slash on compound signal e.g. 52/1020 -> 52/102D
            if idx_p == 1 and re.match(r'^[1-9]\d{1,2}0$', p) and re.match(r'^(?:[SD]?\d{1,3}|ID\d{1,3})$', raw_parts[0]):
                p = p[:-1] + 'D'
            mp = re.match(r'^(SH|GS|IB|ID|S|C|D)([0-9OQ]{1,4}[A-Z]?)$', p)
            if mp and re.search(r'[0-9]', mp.group(2)):
                p = f"{mp.group(1)}{mp.group(2).replace('O', '0').replace('Q', '0')}"
            parts.append(p)
        return '/'.join(parts)

    if re.match(r'^\$[0-9OQ]{1,4}[A-Z]?$', up):
        up = 'S' + up[1:]
    if re.match(r'^1D[0-9OQ]{1,3}[A-Z]?$', up):
        up = 'ID' + up[2:]
    # Trailing '1D' OCR confusion for ' ID' (e.g. 1011D -> 101 ID)
    m_trail_id = re.match(r'^([1-9]\d{1,2})1D$', up)
    if m_trail_id:
        return f"{m_trail_id.group(1)} ID"

    # Leading 'S' misread for '5' in track circuits (e.g. S6BT -> 56BT, S9AT -> 59AT)
    m_stc = re.match(r'^S([0-9OQ]{1,2}[A-C]{0,2}T)$', up)
    if m_stc:
        return f"5{m_stc.group(1).replace('O', '0').replace('Q', '0')}"

    m_sig = re.match(r'^(SH|GS|IB|ID|S|C|D|P)([0-9OQ]{1,4}[A-Z]?)$', up)
    if m_sig and re.search(r'[0-9]', m_sig.group(2)):
        return f"{m_sig.group(1)}{m_sig.group(2).replace('O', '0').replace('Q', '0')}"

    m_tc = re.match(r'^([HC]?)([0-9OQ]{1,3}[A-C]{0,2}T)$', up)
    if m_tc and re.search(r'[0-9]', m_tc.group(2)):
        return f"{m_tc.group(1)}{m_tc.group(2).replace('O', '0').replace('Q', '0')}"

    return up if up != s.upper() else s


def ocr_image_tsv(img: np.ndarray, psm: int = 11, whitelist: str = ""):
    if not os.path.exists(_TESS_BIN):
        return []
    tmp_path = ""
    try:
        with tempfile.NamedTemporaryFile(suffix=".png", delete=False) as tf:
            tmp_path = tf.name
        cv2.imwrite(tmp_path, img)
        args = [_TESS_BIN, tmp_path, "stdout", "--psm", str(psm)]
        if whitelist:
            args.extend(["-c", f"tessedit_char_whitelist={whitelist}"])
        args.append("tsv")
        proc = subprocess.run(args, capture_output=True, text=True, timeout=45)
        out = []
        lines = (proc.stdout or "").splitlines()
        for line in lines[1:]:
            cols = line.split("\t")
            if len(cols) < 12:
                continue
            txt = cols[11].strip()
            if not txt:
                continue
            try:
                conf = float(cols[10])
                left = float(cols[6])
                top = float(cols[7])
                bw = float(cols[8])
                bh = float(cols[9])
            except Exception:
                continue
            if conf < 15:
                continue
            out.append((txt, conf, left + bw * 0.5, top + bh * 0.5, bh))
        return out
    except Exception:
        return []
    finally:
        if tmp_path and os.path.exists(tmp_path):
            try:
                os.unlink(tmp_path)
            except Exception:
                pass


def load_input(path: str):
    segs = []
    circles = []
    meta = {}

    def ingest_entity(ent):
        etype = ent.get("type", "")
        if etype == "CIRCLE" and "center" in ent:
            c = ent["center"]
            r = float(ent.get("radius", 0.0) or 0.0)
            if r > 0:
                circles.append((float(c["x"]), float(c["y"]), r))
            return
        pts = ent.get("points")
        if pts and len(pts) >= 2:
            px0 = min(float(p["x"] if isinstance(p, dict) else p[0]) for p in pts)
            px1 = max(float(p["x"] if isinstance(p, dict) else p[0]) for p in pts)
            py0 = min(float(p["y"] if isinstance(p, dict) else p[1]) for p in pts)
            py1 = max(float(p["y"] if isinstance(p, dict) else p[1]) for p in pts)
            bw, bh = px1 - px0, py1 - py0
            n_v = len(pts)
            # Treat closed circular SPLINEs (vectorized signal lamp rims) as circles, not text strokes
            if etype == "SPLINE" and n_v >= 8 and bw > 0.4 and bh > 0.4:
                p_first_x = float(pts[0]["x"] if isinstance(pts[0], dict) else pts[0][0])
                p_first_y = float(pts[0]["y"] if isinstance(pts[0], dict) else pts[0][1])
                p_last_x = float(pts[-1]["x"] if isinstance(pts[-1], dict) else pts[-1][0])
                p_last_y = float(pts[-1]["y"] if isinstance(pts[-1], dict) else pts[-1][1])
                close_d = math.hypot(p_last_x - p_first_x, p_last_y - p_first_y)
                if close_d <= max(bw, bh) * 0.28 and min(bw, bh) / max(bw, bh) >= 0.72:
                    circles.append(((px0 + px1) * 0.5, (py0 + py1) * 0.5, (bw + bh) * 0.25))
                    return
            for i in range(n_v - 1):
                p1, p2 = pts[i], pts[i + 1]
                x1 = float(p1["x"] if isinstance(p1, dict) else p1[0])
                y1 = float(p1["y"] if isinstance(p1, dict) else p1[1])
                x2 = float(p2["x"] if isinstance(p2, dict) else p2[0])
                y2 = float(p2["y"] if isinstance(p2, dict) else p2[1])
                if x1 != x2 or y1 != y2:
                    segs.append((x1, y1, x2, y2, bw, bh, n_v))
        elif "start" in ent and "end" in ent:
            s, e = ent["start"], ent["end"]
            x1, y1 = float(s["x"]), float(s["y"])
            x2, y2 = float(e["x"]), float(e["y"])
            if x1 != x2 or y1 != y2:
                segs.append((x1, y1, x2, y2, abs(x2 - x1), abs(y2 - y1), 2))

    with open(path, "r", encoding="utf-8") as f:
        first = f.readline().strip()
        if not first:
            return meta, segs, circles
        header = json.loads(first)
        if "entities" in header and isinstance(header["entities"], list):
            meta = {k: v for k, v in header.items() if k != "entities"}
            for ent in header["entities"]:
                ingest_entity(ent)
        else:
            meta = header
            for line in f:
                line = line.strip()
                if not line:
                    continue
                batch = json.loads(line)
                if isinstance(batch, list):
                    for ent in batch:
                        ingest_entity(ent)
                elif isinstance(batch, dict):
                    ingest_entity(batch)
    return meta, segs, circles


def estimate_char_height(segs, circles, bounds):
    span_w = max(1.0, float(bounds.get("width", 1000.0)))
    span_h = max(1.0, float(bounds.get("height", 300.0)))
    c_rads = sorted([r for _, _, r in circles if span_h * 0.001 <= r <= span_h * 0.05])
    if c_rads:
        med_r = c_rads[len(c_rads) // 2]
        return max(span_h * 0.003, min(span_h * 0.04, med_r * 1.15))
    hs = []
    max_cap = span_h * 0.05
    min_cap = span_h * 0.0025
    for x1, y1, x2, y2, bw, bh, _ in segs:
        if min_cap <= bh <= max_cap and bw <= max_cap * 1.6:
            hs.append(bh)
    if hs:
        hs.sort()
        return hs[int(len(hs) * 0.65)]
    return max(1.0, span_h * 0.008)


def render_tile(tile_bounds, tile_segs, tile_circles, char_h: float, scale_px: float, strip_long_rails: bool = True):
    x0, y0, x1, y1 = tile_bounds
    w_px = max(64, int(math.ceil((x1 - x0) * scale_px)))
    h_px = max(64, int(math.ceil((y1 - y0) * scale_px)))
    img = np.full((h_px, w_px), 255, dtype=np.uint8)
    rail_len_thresh = char_h * 8.5
    thick = 2 if scale_px * char_h >= 24 else 1

    for sx1, sy1, sx2, sy2, bw, bh, _ in tile_segs:
        dx = abs(sx2 - sx1)
        dy = abs(sy2 - sy1)
        if strip_long_rails:
            if (dx > rail_len_thresh and dy <= char_h * 0.25) or (dy > rail_len_thresh and dx <= char_h * 0.25):
                continue
            if bw > char_h * 12.0 and bh <= char_h * 0.35:
                continue
        px1 = int(round((sx1 - x0) * scale_px))
        py1 = int(round((y1 - sy1) * scale_px))
        px2 = int(round((sx2 - x0) * scale_px))
        py2 = int(round((y1 - sy2) * scale_px))
        cv2.line(img, (px1, py1), (px2, py2), 0, thickness=thick, lineType=cv2.LINE_AA)

    for cx, cy, r in tile_circles:
        if not strip_long_rails or r <= char_h * 3.5:
            pcx = int(round((cx - x0) * scale_px))
            pcy = int(round((y1 - cy) * scale_px))
            pr = max(1, int(round(r * scale_px)))
            cv2.circle(img, (pcx, pcy), pr, 0, thickness=1, lineType=cv2.LINE_AA)

    return img


def run_dwg_pipeline(meta, segs, circles):
    bounds = meta.get("bounds", {})
    if not segs and not circles:
        return {"annotations": [], "headLabels": {}}

    all_xs = [s[0] for s in segs] + [s[2] for s in segs] + [c[0] for c in circles]
    all_ys = [s[1] for s in segs] + [s[3] for s in segs] + [c[1] for c in circles]
    min_x = float(bounds.get("minX", min(all_xs)))
    min_y = float(bounds.get("minY", min(all_ys)))
    max_x = float(bounds.get("maxX", max(all_xs)))
    max_y = float(bounds.get("maxY", max(all_ys)))
    width = max(1.0, max_x - min_x)
    height = max(1.0, max_y - min_y)
    bounds_norm = {"minX": min_x, "minY": min_y, "maxX": max_x, "maxY": max_y, "width": width, "height": height}

    char_h = estimate_char_height(segs, circles, bounds_norm)
    base_scale = max(0.05, min(60.0, 34.0 / max(char_h, 1e-4)))

    max_tile_px_w = 3200.0
    max_tile_px_h = 2200.0
    n_cols = max(2, min(10, int(math.ceil((width * base_scale) / max_tile_px_w))))
    n_rows = max(1, min(6, int(math.ceil((height * base_scale) / max_tile_px_h))))
    tile_w = width / n_cols
    tile_h = height / n_rows
    ov_x = tile_w * 0.14
    ov_y = tile_h * 0.14

    tiles = []
    for ri in range(n_rows):
        ty0 = max(min_y, min_y + ri * tile_h - (ov_y if ri > 0 else 0.0))
        ty1 = min(max_y, min_y + (ri + 1) * tile_h + (ov_y if ri < n_rows - 1 else 0.0))
        for ci in range(n_cols):
            tx0 = max(min_x, min_x + ci * tile_w - (ov_x if ci > 0 else 0.0))
            tx1 = min(max_x, min_x + (ci + 1) * tile_w + (ov_x if ci < n_cols - 1 else 0.0))
            tile_scale = min(base_scale, 3800.0 / max(tx1 - tx0, 1e-3), 2800.0 / max(ty1 - ty0, 1e-3))
            tiles.append((ri, ci, (tx0, ty0, tx1, ty1), tile_scale))

    tile_seg_buckets = [[] for _ in tiles]
    tile_circ_buckets = [[] for _ in tiles]
    for seg in segs:
        sx0 = min(seg[0], seg[2])
        sx1 = max(seg[0], seg[2])
        sy0 = min(seg[1], seg[3])
        sy1 = max(seg[1], seg[3])
        if (sx1 - sx0) > width * 0.45 and (sy1 - sy0) < char_h * 0.4:
            continue
        c_start = max(0, min(n_cols - 1, int(math.floor((sx0 - ov_x - min_x) / max(tile_w, 1e-4)))))
        c_end = max(0, min(n_cols - 1, int(math.floor((sx1 + ov_x - min_x) / max(tile_w, 1e-4)))))
        r_start = max(0, min(n_rows - 1, int(math.floor((sy0 - ov_y - min_y) / max(tile_h, 1e-4)))))
        r_end = max(0, min(n_rows - 1, int(math.floor((sy1 + ov_y - min_y) / max(tile_h, 1e-4)))))
        for r_i in range(r_start, r_end + 1):
            for c_i in range(c_start, c_end + 1):
                t_idx = r_i * n_cols + c_i
                tx0, ty0, tx1, ty1 = tiles[t_idx][2]
                if sx1 >= tx0 and sx0 <= tx1 and sy1 >= ty0 and sy0 <= ty1:
                    tile_seg_buckets[t_idx].append(seg)

    for circ in circles:
        cx, cy, cr = circ
        c_start = max(0, min(n_cols - 1, int(math.floor((cx - cr - ov_x - min_x) / max(tile_w, 1e-4)))))
        c_end = max(0, min(n_cols - 1, int(math.floor((cx + cr + ov_x - min_x) / max(tile_w, 1e-4)))))
        r_start = max(0, min(n_rows - 1, int(math.floor((cy - cr - ov_y - min_y) / max(tile_h, 1e-4)))))
        r_end = max(0, min(n_rows - 1, int(math.floor((cy + cr + ov_y - min_y) / max(tile_h, 1e-4)))))
        for r_i in range(r_start, r_end + 1):
            for c_i in range(c_start, c_end + 1):
                t_idx = r_i * n_cols + c_i
                tx0, ty0, tx1, ty1 = tiles[t_idx][2]
                if cx + cr >= tx0 and cx - cr <= tx1 and cy + cr >= ty0 and cy - cr <= ty1:
                    tile_circ_buckets[t_idx].append(circ)

    jobs = []
    for idx, (ri, ci, tb, sc) in enumerate(tiles):
        if len(tile_seg_buckets[idx]) < 4:
            continue
        img = render_tile(tb, tile_seg_buckets[idx], tile_circ_buckets[idx], char_h, sc, strip_long_rails=True)
        if np.count_nonzero(img < 200) < 30:
            continue
        jobs.append((idx, tb, sc, img, 11))
        if ri == n_rows - 1 and _rapid_ocr is None:
            jobs.append((idx, tb, sc, img, 3))

    def exec_tile_ocr(job):
        idx, tb, sc, img, psm = job
        tx0, ty0, tx1, ty1 = tb
        raw_hits = []
        # Tight-crop to ink pixels to avoid scanning large empty margins in ONNX det
        dark_ys, dark_xs = np.where(img < 200)
        if dark_xs.size < 25:
            return []
        crop_x0 = max(0, int(dark_xs.min()) - 20)
        crop_y0 = max(0, int(dark_ys.min()) - 20)
        crop_x1 = min(img.shape[1], int(dark_xs.max()) + 21)
        crop_y1 = min(img.shape[0], int(dark_ys.max()) + 21)
        crop_img = img[crop_y0:crop_y1, crop_x0:crop_x1]
        if _rapid_ocr is not None:
            try:
                res, _ = _rapid_ocr(crop_img)
                for box, txt, score in (res or []):
                    if score >= 0.40 and txt:
                        xs_b = [p[0] for p in box]
                        ys_b = [p[1] for p in box]
                        raw_hits.append((
                            txt.strip(),
                            float(score) * 100.0,
                            crop_x0 + sum(xs_b) / 4.0,
                            crop_y0 + sum(ys_b) / 4.0,
                            max(ys_b) - min(ys_b),
                        ))
            except Exception:
                pass
        # Fall back to Tesseract only when PaddleOCR is unavailable or yields zero hits
        if not raw_hits:
            for rt, cf, rx, ry, rh in ocr_image_tsv(crop_img, psm=psm):
                raw_hits.append((rt, cf, crop_x0 + rx, crop_y0 + ry, rh))
        hits = []
        for raw_txt, conf, px, py, ph in raw_hits:
            clean = clean_dwg_ocr_token(raw_txt)
            if not clean:
                continue
            wx = tx0 + (px / sc)
            wy = ty1 - (py / sc)
            wh = ph / sc
            if conf < 20 and len(clean) <= 2:
                continue
            if re.match(r'^\d{1,2}$', clean) and (conf < 45 or wh < char_h * 0.4):
                continue
            if re.match(r'^(?:C\d|\d{1,3}A)$', clean, re.IGNORECASE) and conf < 45:
                continue
            hits.append((clean, wx, wy, max(0.5, wh), conf))
        return hits

    raw_annotations = []
    if jobs:
        if _rapid_ocr is not None:
            # Sequential calls avoid ONNXRuntime CPU thread thrashing across huge tiles
            for job in jobs:
                raw_annotations.extend(exec_tile_ocr(job))
        else:
            with ThreadPoolExecutor(max_workers=6) as ex:
                for tile_hits in ex.map(exec_tile_ocr, jobs):
                    raw_annotations.extend(tile_hits)

    head_labels = {}
    review_cands = meta.get("reviewCandidates", []) or []
    if review_cands and segs:
        non_rail_segs = []
        non_rail_pts = []
        rail_cap = char_h * 4.5
        for seg in segs:
            dx = abs(seg[2] - seg[0])
            dy = abs(seg[3] - seg[1])
            if (dx > rail_cap and dy <= char_h * 0.30) or (dy > rail_cap and dx <= char_h * 0.30):
                continue
            if seg[4] > char_h * 4.5 or seg[5] > char_h * 4.5:
                continue
            non_rail_segs.append(seg)
            non_rail_pts.append(((seg[0] + seg[2]) * 0.5, (seg[1] + seg[3]) * 0.5))

        if non_rail_pts:
            seg_tree = cKDTree(non_rail_pts)
            head_jobs = []
            for rc in review_cands:
                hid = rc["id"]
                hx = float(rc["x"])
                hy = float(rc["y"])
                h_min_x = float(rc.get("minX", hx - char_h))
                h_max_x = float(rc.get("maxX", hx + char_h))
                h_min_y = float(rc.get("minY", hy - char_h))
                h_max_y = float(rc.get("maxY", hy + char_h))
                reach = max(char_h * 14.0, (h_max_x - h_min_x) * 3.0)
                loc_idxs = seg_tree.query_ball_point((hx, hy), reach)
                loc_segs = []
                for li in loc_idxs:
                    s = non_rail_segs[li]
                    mx, my = non_rail_pts[li]
                    if (h_min_x - char_h * 0.25 <= mx <= h_max_x + char_h * 0.25) and (h_min_y - char_h * 0.25 <= my <= h_max_y + char_h * 0.25):
                        continue
                    loc_segs.append(s)
                if not loc_segs:
                    continue
                span_x = max(char_h * 11.0, (h_max_x - h_min_x) + char_h * 8.0)
                span_y = char_h * 5.2
                # Single unified clean window around each head (avoids 4x slow re-runs while keeping multi-token lines intact)
                box = (hx - span_x, hy - span_y, hx + span_x, hy + span_y)
                head_jobs.append((hid, box, loc_segs))

            def exec_head_job(hjob):
                hid, box, loc_segs = hjob
                cx0, cy0, cx1, cy1 = box
                glyph_bhs = sorted(
                    s[5] for s in loc_segs if char_h * 0.12 <= s[5] <= char_h * 0.95 and s[4] <= char_h * 0.95
                )
                label_char_h = (
                    max(char_h * 0.35, min(char_h * 0.90, glyph_bhs[int(len(glyph_bhs) * 0.65)]))
                    if glyph_bhs
                    else char_h * 0.55
                )
                z_scale = max(8.0, min(60.0, 28.0 / max(label_char_h, 1e-4)))
                c_segs = [s for s in loc_segs if max(s[0], s[2]) >= cx0 and min(s[0], s[2]) <= cx1 and max(s[1], s[3]) >= cy0 and min(s[1], s[3]) <= cy1]
                if len(c_segs) < 3:
                    return hid, []
                img = render_tile(box, c_segs, [], char_h, z_scale, strip_long_rails=True)
                if np.count_nonzero(img < 200) < 15:
                    return hid, []

                corridor_hits = []
                if _rapid_ocr is not None:
                    try:
                        res_c, _ = _rapid_ocr(img)
                        for rbox, txt, score in (res_c or []):
                            if txt and float(score) >= 0.35:
                                xs_b = [p[0] for p in rbox]
                                ys_b = [p[1] for p in rbox]
                                clean = clean_dwg_ocr_token(txt.strip())
                                if not clean:
                                    continue
                                wx = cx0 + (sum(xs_b) / 4.0 / z_scale)
                                wy = cy1 - (sum(ys_b) / 4.0 / z_scale)
                                wh = max(0.5, (max(ys_b) - min(ys_b)) / z_scale)
                                corridor_hits.append((clean, wx, wy, wh, float(score) * 100.0))
                    except Exception:
                        pass

                if not corridor_hits:
                    inv = (img < 200).astype(np.uint8) * 255
                    dil_w = max(3, int(round(label_char_h * z_scale * 0.36)))
                    dil_h = max(2, int(round(label_char_h * z_scale * 0.14)))
                    merged = cv2.dilate(inv, np.ones((dil_h, dil_w), np.uint8), iterations=1)
                    num_lbl, _, stats, _ = cv2.connectedComponentsWithStats(merged)
                    min_word_h_px = max(10, int(round(label_char_h * z_scale * 0.35)))
                    max_word_h_px = max(60, int(round(label_char_h * z_scale * 2.5)))
                    word_crops = []
                    for li in range(1, num_lbl):
                        bx, by, bw_px, bh_px, area = stats[li]
                        if bh_px < min_word_h_px or bh_px > max_word_h_px or bw_px < 8 or area < 28:
                            continue
                        crop = img[max(0, by - 4):min(img.shape[0], by + bh_px + 4), max(0, bx - 4):min(img.shape[1], bx + bw_px + 4)]
                        sc_c = 48.0 / max(1.0, float(bh_px))
                        resized = cv2.resize(crop, (max(32, int(round(crop.shape[1] * sc_c))), max(24, int(round(crop.shape[0] * sc_c)))), interpolation=cv2.INTER_CUBIC)
                        padded = cv2.copyMakeBorder(resized, 18, 18, 24, 24, cv2.BORDER_CONSTANT, value=255)
                        w_cx = cx0 + ((bx + bw_px * 0.5) / z_scale)
                        w_cy = cy1 - ((by + bh_px * 0.5) / z_scale)
                        word_crops.append((padded, w_cx, w_cy, bh_px / z_scale))
                    if not word_crops:
                        for psm in (11, 6):
                            for raw_txt, conf, px, py, ph in ocr_image_tsv(img, psm=psm, whitelist="ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789/()-"):
                                clean = clean_dwg_ocr_token(raw_txt)
                                if not clean:
                                    continue
                                if re.match(r'^\d{1,2}$', clean) and conf < 38:
                                    continue
                                corridor_hits.append((clean, cx0 + px / z_scale, cy1 - py / z_scale, max(0.5, ph / z_scale), conf))
                    else:
                        max_w = max(wc[0].shape[1] for wc in word_crops)
                        sep_h = 36
                        strip_parts = []
                        y_ranges = []
                        cur_y = 0
                        for wc_img, w_cx, w_cy, w_h in word_crops:
                            if wc_img.shape[1] < max_w:
                                wc_img = cv2.copyMakeBorder(wc_img, 0, 0, 0, max_w - wc_img.shape[1], cv2.BORDER_CONSTANT, value=255)
                            strip_parts.append(wc_img)
                            y_ranges.append((cur_y, cur_y + wc_img.shape[0], w_cx, w_cy, w_h))
                            cur_y += wc_img.shape[0] + sep_h
                            strip_parts.append(np.full((sep_h, max_w), 255, dtype=np.uint8))
                        stitched = np.vstack(strip_parts[:-1]) if len(strip_parts) > 1 else strip_parts[0]
                        for raw_txt, conf, _, py, _ in ocr_image_tsv(stitched, psm=6, whitelist="ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789/()-"):
                            clean = clean_dwg_ocr_token(raw_txt)
                            if not clean:
                                continue
                            if re.match(r'^\d{1,2}$', clean) and conf < 38:
                                continue
                            matched_meta = None
                            for y0_r, y1_r, w_cx, w_cy, w_h in y_ranges:
                                if y0_r - 8 <= py <= y1_r + 8:
                                    matched_meta = (w_cx, w_cy, w_h)
                                    break
                            if matched_meta:
                                corridor_hits.append((clean, matched_meta[0], matched_meta[1], max(0.5, matched_meta[2]), conf))

                # Merge adjacent or stacked space-separated head tokens (e.g. SO+3->S03, S+04->S04, 101+ID, S1+0->S10, 201+ID02)
                if len(corridor_hits) >= 2:
                    by_x = sorted(corridor_hits, key=lambda h: h[1])
                    merged_extra = []
                    for ai in range(len(by_x)):
                        t1, x1, y1, h1, c1 = by_x[ai]
                        up1 = t1.upper()
                        for aj in range(ai + 1, len(by_x)):
                            t2, x2, y2, h2, c2 = by_x[aj]
                            if x2 - x1 > label_char_h * 6.0:
                                break
                            up2 = t2.upper()
                            dy = abs(y2 - y1)
                            dx = x2 - x1
                            same_line = dy <= label_char_h * 0.85 and dx >= label_char_h * 0.12
                            stacked = dy <= label_char_h * 2.4 and dx <= label_char_h * 2.2
                            if not (same_line or stacked):
                                continue
                            if re.match(r'^(?:S|D|ID)?\d{1,3}$', up1) and up2 in ('ID', 'D') and same_line:
                                suf = 'ID' if up2 == 'ID' else 'D'
                                merged_extra.append((f"{up1} {suf}" if suf == 'ID' else f"{up1}{suf}", (x1 + x2) * 0.5, (y1 + y2) * 0.5, max(h1, h2), min(c1, c2)))
                            elif re.match(r'^S\d$', up1) and up2 in ('0', 'O') and same_line:
                                merged_extra.append((f"{up1}0", (x1 + x2) * 0.5, (y1 + y2) * 0.5, max(h1, h2), min(c1, c2)))
                            elif re.match(r'^\d{2,3}$', up1) and re.match(r'^(?:ID|D|S)\d{1,3}$', up2) and same_line:
                                merged_extra.append((f"{up1}/{up2}", (x1 + x2) * 0.5, (y1 + y2) * 0.5, max(h1, h2), min(c1, c2)))
                            elif re.match(r'^S[O0Q]$', up1) and re.match(r'^(?:0?[1-9]|\d{2,3})$', up2):
                                d_clean = up2.lstrip('0') or '0'
                                s_lbl = f"S0{d_clean}" if len(d_clean) == 1 else f"S{up2}"
                                merged_extra.append((s_lbl, (x1 + x2) * 0.5, (y1 + y2) * 0.5, max(h1, h2), min(c1, c2)))
                            elif re.match(r'^(?:0?[1-9]|\d{2,3})$', up1) and re.match(r'^S[O0Q]$', up2) and not same_line:
                                d_clean = up1.lstrip('0') or '0'
                                s_lbl = f"S0{d_clean}" if len(d_clean) == 1 else f"S{up1}"
                                merged_extra.append((s_lbl, (x1 + x2) * 0.5, (y1 + y2) * 0.5, max(h1, h2), min(c1, c2)))
                            elif up1 == 'S' and re.match(r'^(?:0?\d{1,3})$', up2):
                                s_lbl = f"S0{up2}" if len(up2) == 1 else f"S{up2}"
                                merged_extra.append((s_lbl, (x1 + x2) * 0.5, (y1 + y2) * 0.5, max(h1, h2), min(c1, c2)))
                            elif re.match(r'^(?:0?\d{1,3})$', up1) and up2 == 'S' and stacked and not same_line:
                                s_lbl = f"S0{up1}" if len(up1) == 1 else f"S{up1}"
                                merged_extra.append((s_lbl, (x1 + x2) * 0.5, (y1 + y2) * 0.5, max(h1, h2), min(c1, c2)))
                    corridor_hits.extend(merged_extra)
                return hid, corridor_hits

            if _rapid_ocr is not None:
                for hjob in head_jobs:
                    hid, hits = exec_head_job(hjob)
                    if hits:
                        head_labels[hid] = [
                            {"text": t, "x": round(x, 2), "y": round(y, 2), "confidence": round(cf, 1)}
                            for t, x, y, _, cf in hits
                        ]
                        raw_annotations.extend(hits)
            else:
                with ThreadPoolExecutor(max_workers=4) as ex:
                    for hid, hits in ex.map(exec_head_job, head_jobs):
                        if hits:
                            head_labels[hid] = [
                                {"text": t, "x": round(x, 2), "y": round(y, 2), "confidence": round(cf, 1)}
                                for t, x, y, _, cf in hits
                            ]
                            raw_annotations.extend(hits)

    deduped = []
    if raw_annotations:
        raw_annotations.sort(key=lambda a: (len(a[0]) >= 2, len(a[0]), a[4]), reverse=True)
        pts_dedup = []
        dup_r = char_h * 0.9
        for clean, wx, wy, wh, conf in raw_annotations:
            if pts_dedup:
                tree = cKDTree(pts_dedup) if len(pts_dedup) > 64 else None
                dup = False
                if tree is not None:
                    for ni in tree.query_ball_point((wx, wy), dup_r):
                        prev_txt = deduped[ni]["text"]
                        if prev_txt == clean or (len(clean) <= 2 and clean in prev_txt):
                            dup = True
                            break
                else:
                    for pi, (px, py) in enumerate(pts_dedup):
                        if math.hypot(px - wx, py - wy) <= dup_r:
                            prev_txt = deduped[pi]["text"]
                            if prev_txt == clean or (len(clean) <= 2 and clean in prev_txt):
                                dup = True
                                break
                if dup:
                    continue
            pts_dedup.append((wx, wy))
            deduped.append({
                "id": f"dwg_ocr_{len(deduped) + 1}",
                "text": clean,
                "x": round(wx, 2),
                "y": round(wy, 2),
                "height": round(wh, 2),
                "confidence": round(conf, 1),
                "layer": "DWG_OCR",
            })

    return {"annotations": deduped, "headLabels": head_labels}


def main():
    if len(sys.argv) < 3:
        sys.stderr.write("Usage: dwgRasterOcr.py <inputJsonOrNdjsonPath> <outputJsonPath>\n")
        sys.exit(2)
    meta, segs, circles = load_input(sys.argv[1])
    result = run_dwg_pipeline(meta, segs, circles)
    with open(sys.argv[2], "w", encoding="utf-8") as f:
        json.dump(result, f, ensure_ascii=False)


if __name__ == "__main__":
    main()
