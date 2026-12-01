#!/usr/bin/env python3
"""
Targeted local-crop OCR for vectorized (exploded SHX) signal and shunt labels.
Only invoked when a detected real signal/shunt head has no nearby TEXT entity.

Usage:
  python signalLabelOcr.py <inputJsonPath> <outputJsonPath>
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
from PIL import Image, ImageDraw  # type: ignore[import-not-found]

try:
    import cv2  # type: ignore[import-not-found]
    import numpy as np  # type: ignore[import-not-found]
except ImportError:
    cv2 = None  # type: ignore[assignment]
    np = None  # type: ignore[assignment]

try:
    from rapidocr_onnxruntime import RapidOCR  # type: ignore[import-not-found]
    _rapid_ocr = RapidOCR()
except Exception:
    _rapid_ocr = None

try:
    import pytesseract  # type: ignore[import-not-found]
except ImportError:
    pytesseract = None  # type: ignore[assignment]

try:
    import pymupdf  # type: ignore[import-not-found]
except ImportError:
    import fitz as pymupdf  # type: ignore[import-not-found]


VALID_SIG_RE = re.compile(
    r'^(?:(?:S|SH|GS|C|IB|ID|D)[-]?\d{1,4}(?:\([12]\))?[A-D]?|[1-9]\d{3}\([12]\)|[1-9]\d{0,2}(?:\s*ID|D|A|CO)?|(?:S|D|ID)?\d{1,4}\/(?:(?:ID|D|S|C)[0-9]\d{0,3}[A-D]?|\d{1,4}\s*(?:ID|D)|ID))$',
    re.IGNORECASE,
)

VALID_POINT_RE = re.compile(r'^(?:P[-]?\d{1,3}[AB]?|PT[-]?\d{1,3}[AB]?|\d{1,3}[AB])$', re.IGNORECASE)
VALID_TC_RE = re.compile(r'^(?:\d{1,3}(?:\/\d{1,3})?[A-C]{0,2}T|C\d{1,2}T|H\d{1,2}[A-C]{0,2}T|\d{2,4}AC)$', re.IGNORECASE)


def normalize_ocr_token(clean: str, allow_points_tcs: bool = False) -> str:
    clean = (clean or '').strip().strip('-').upper()
    if not clean:
        return ''
    # Fix leading '1D' -> 'ID' (Inner Distant, e.g. 1D01 -> ID01, 1D206 -> ID206)
    if re.match(r'^1D[0-9OQ]{1,3}[A-Z]?$', clean):
        clean = 'ID' + clean[2:]
    # Fix leading '$' -> 'S'
    if re.match(r'^\$[0-9OQ]{1,4}[A-Z]?$', clean):
        clean = 'S' + clean[1:]
    # Fix trailing '1D' after numbers (e.g. 1011D -> 101 ID)
    m_tr = re.match(r'^([1-9]\d{1,2})1D$', clean)
    if m_tr:
        return f'{m_tr.group(1)} ID'
    # Fix trailing '0' after compound '/' (e.g. 52/1020 -> 52/102D)
    m_sl = re.match(r'^((?:[SD]?\d{1,3}|ID\d{1,3})\/[1-9]\d{1,2})0$', clean)
    if m_sl:
        return m_sl.group(1) + 'D'
    # Fix common CAD SHX OCR confusions in signal IDs (e.g. SO3 -> S03, CQO2 -> C02, COQ4 -> C04)
    m = re.match(r'^(SH|GS|IB|ID|S|C|D|A)[-]?([0-9OQ]{1,4}[A-Z]?)$', clean)
    if m:
        prefix, body = m.group(1), m.group(2)
        if re.search(r'[0-9]', body):
            body_num = re.sub(r'^([OQ]+)(\d)', lambda mm: '0' * len(mm.group(1)) + mm.group(2), body)
            body_num = re.sub(r'(\d)([OQ]+)$', lambda mm: mm.group(1) + '0' * len(mm.group(2)), body_num)
            if len(body_num) >= 3 and body_num.startswith('00') and not body.startswith('00'):
                body_num = '0' + body_num[2:]
            return f'{prefix}{body_num}'
    if allow_points_tcs and (VALID_POINT_RE.match(clean) or VALID_TC_RE.match(clean)):
        return clean
    return clean


def parse_ocr_tokens(raw_text: str, allow_points_tcs: bool = False):
    tokens = []
    for raw_part in re.split(r'[\s,;:|]+', raw_text or ''):
        part_up = raw_part.strip().strip('-').upper()
        if not part_up:
            continue
        # Preserve compound labels like 201/ID02 or 52/102D verbatim
        if re.match(r'^(?:S|D|ID)?\d{1,4}\/(?:(?:ID|D|S|C)\d{1,4}[A-D]?|\d{1,4}(?:ID|D))$', part_up):
            tok_c = normalize_ocr_token(part_up, allow_points_tcs)
            if tok_c:
                tokens.append(tok_c)
            continue
        for slash_part in part_up.split('/'):
            slash_part = slash_part.strip('-')
            if not slash_part:
                continue
            if re.match(r'^1D[0-9OQ]{1,3}[A-Z]?$', slash_part):
                sub_parts = [slash_part]
            else:
                sub_parts = re.split(r'(?<=[0-9])(?=(?:SH|GS|IB|ID|S|C|D)[0-9OQ])', slash_part)
            for part in sub_parts:
                clean = normalize_ocr_token(part.strip('-'), allow_points_tcs)
                if not clean or len(clean) > 14:
                    continue
                if clean.startswith('R-') or clean.startswith('N-') or clean in ('FM', 'UP', 'DN', 'KM', 'MAIN', 'LOOP'):
                    continue
                if VALID_SIG_RE.match(clean) or (allow_points_tcs and (VALID_POINT_RE.match(clean) or VALID_TC_RE.match(clean))):
                    tokens.append(clean)
    return tokens


_TESS_BIN = shutil.which('tesseract') or r'C:\Program Files\Tesseract-OCR\tesseract.exe'


def ocr_image_tsv(img: Image.Image, psm: int = 7, whitelist: str = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789/()-'):
    w, h = img.size
    scale = 1.0
    if w < 140 or h < 64:
        scale = float(max(2, 140 // max(1, w), 64 // max(1, h)))
        img = img.resize((int(round(w * scale)), int(round(h * scale))), Image.Resampling.BICUBIC)
    gray = img.convert('L')
    if pytesseract is not None:
        try:
            d = pytesseract.image_to_data(
                gray,
                config=f'--psm {psm} -c tessedit_char_whitelist={whitelist}',
                output_type=pytesseract.Output.DICT,
            )
            out = []
            for i in range(len(d['text'])):
                txt = (d['text'][i] or '').strip()
                conf = float(d['conf'][i])
                if not txt or conf < 42:
                    continue
                out.append((txt, conf, (float(d['left'][i]) + float(d['width'][i]) * 0.5) / scale, (float(d['top'][i]) + float(d['height'][i]) * 0.5) / scale))
            return out
        except Exception:
            pass
    if not os.path.exists(_TESS_BIN):
        return []
    tmp_path = ''
    try:
        with tempfile.NamedTemporaryFile(suffix='.png', delete=False) as tf:
            tmp_path = tf.name
        gray.save(tmp_path)
        proc = subprocess.run(
            [_TESS_BIN, tmp_path, 'stdout', '--psm', str(psm), '-c', f'tessedit_char_whitelist={whitelist}', 'tsv'],
            capture_output=True,
            text=True,
            timeout=12,
        )
        out = []
        for line in (proc.stdout or '').splitlines()[1:]:
            cols = line.split('\t')
            if len(cols) < 12:
                continue
            txt = cols[11].strip()
            if not txt:
                continue
            conf = float(cols[10])
            if conf < 28:
                continue
            out.append((txt, conf, (float(cols[6]) + float(cols[8]) * 0.5) / scale, (float(cols[7]) + float(cols[9]) * 0.5) / scale))
        return out
    except Exception:
        return []
    finally:
        if tmp_path and os.path.exists(tmp_path):
            try:
                os.unlink(tmp_path)
            except Exception:
                pass


def ocr_word_image(img: Image.Image, psm: int = 7, allow_points_tcs: bool = False):
    toks = []
    for raw_txt, conf, _, _ in ocr_image_tsv(img, psm=psm):
        for tok in parse_ocr_tokens(raw_txt, allow_points_tcs):
            if tok not in toks:
                toks.append(tok)
    return toks


def ocr_image_string_single(img: Image.Image, psm: int = 10, whitelist: str = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789/()-') -> str:
    gray = img.convert('L')
    if pytesseract is not None:
        try:
            return pytesseract.image_to_string(
                gray,
                config=f'--psm {psm} -c tessedit_char_whitelist={whitelist}',
            ).strip()
        except Exception:
            return ''
    if not os.path.exists(_TESS_BIN):
        return ''
    tmp_path = ''
    try:
        with tempfile.NamedTemporaryFile(suffix='.png', delete=False) as tf:
            tmp_path = tf.name
        gray.save(tmp_path)
        proc = subprocess.run(
            [_TESS_BIN, tmp_path, 'stdout', '--psm', str(psm), '-c', f'tessedit_char_whitelist={whitelist}'],
            capture_output=True,
            text=True,
            timeout=8,
        )
        return (proc.stdout or '').strip()
    except Exception:
        return ''
    finally:
        if tmp_path and os.path.exists(tmp_path):
            try:
                os.unlink(tmp_path)
            except Exception:
                pass


def extract_cc_word_hits(img: Image.Image, allow_points_tcs: bool = False, char_scale: float = 8.0):
    """Isolate crisp character/word bounding boxes cleanly away from colored track stripes and signal rings."""
    if cv2 is None or np is None:
        return []
    try:
        gray = cv2.cvtColor(np.array(img.convert('RGB')), cv2.COLOR_RGB2GRAY)
        _, bw = cv2.threshold(gray, 155, 255, cv2.THRESH_BINARY_INV)
        n_lbl, _, stats, _ = cv2.connectedComponentsWithStats(bw)
        min_h = max(8, int(char_scale * 1.8))
        max_h = max(64, int(char_scale * 9.0))
        max_w = max(60, int(char_scale * 8.5))
        max_area = max(1600, int(char_scale * char_scale * 32))
        boxes = []
        for k in range(1, n_lbl):
            x, y, w, h, area = stats[k]
            if min_h <= h <= max_h and 3 <= w <= max_w and area < max_area:
                boxes.append((int(x), int(y), int(w), int(h)))
        if not boxes:
            return []
        boxes.sort(key=lambda b: b[0])
        used = [False] * len(boxes)
        multi_words = []
        single_words = []
        for i, (bx, by, bw0, bh0) in enumerate(boxes):
            if used[i]:
                continue
            used[i] = True
            gx0, gy0, gx1, gy1 = bx, by, bx + bw0, by + bh0
            changed = True
            while changed:
                changed = False
                for j, (ox, oy, ow, oh) in enumerate(boxes):
                    if used[j]:
                        continue
                    ox1, oy1 = ox + ow, oy + oh
                    if abs((gy0 + gy1) / 2.0 - (oy + oy1) / 2.0) <= max(gy1 - gy0, oh) * 0.6 and min(abs(ox - gx1), abs(gx0 - ox1)) <= max(gy1 - gy0, oh) * 0.6:
                        used[j] = True
                        gx0, gy0 = min(gx0, ox), min(gy0, oy)
                        gx1, gy1 = max(gx1, ox1), max(gy1, oy1)
                        changed = True
            bh, bw_w = gy1 - gy0, gx1 - gx0
            if bh < max(16, int(char_scale * 2.5)) or bw_w < max(6, int(char_scale * 1.0)):
                continue
            if bw_w <= bh * 1.15:
                if bh >= max(14, int(char_scale * 2.2)) and bw_w >= bh * 0.32:
                    single_words.append((gx0, gy0, gx1, gy1))
            else:
                multi_words.append((gx0, gy0, gx1, gy1))

        out = []
        pil_l = img.convert('L')
        wl = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789/()-'

        # 1. Batch multi-character word boxes into a single pure-white collage sheet (fast 1-process call)
        if multi_words:
            pad_c = 22
            patches = []
            max_pw, row_h = 0, 0
            for gx0, gy0, gx1, gy1 in multi_words[:16]:
                sub = pil_l.crop((max(0, gx0 - 3), max(0, gy0 - 3), min(pil_l.width, gx1 + 3), min(pil_l.height, gy1 + 3)))
                if sub.height < 28:
                    sc_u = 36.0 / max(1, sub.height)
                    sub = sub.resize((int(round(sub.width * sc_u)), 36), Image.Resampling.BICUBIC)
                patches.append((sub, (gx0 + gx1) * 0.5, (gy0 + gy1) * 0.5))
                max_pw = max(max_pw, sub.width)
                row_h = max(row_h, sub.height)
            cols = min(4, len(patches))
            rows = (len(patches) + cols - 1) // cols
            cell_w = max_pw + pad_c * 2
            cell_h = row_h + pad_c * 2
            sheet = Image.new('L', (cols * cell_w, rows * cell_h), 255)
            meta = []
            for idx, (sub, cx0, cy0) in enumerate(patches):
                r, c = divmod(idx, cols)
                sheet.paste(sub, (c * cell_w + pad_c, r * cell_h + pad_c))
                meta.append((c * cell_w, r * cell_h, (c + 1) * cell_w, (r + 1) * cell_h, cx0, cy0))
            for psm_c in (11, 6):
                for raw, cf, tx, ty in ocr_image_tsv(sheet, psm=psm_c, whitelist=wl):
                    for x0, y0, x1, y1, ox, oy in meta:
                        if x0 <= tx <= x1 and y0 <= ty <= y1:
                            if parse_ocr_tokens(raw, allow_points_tcs):
                                out.append((raw, cf, ox, oy))
                            break
                if any(parse_ocr_tokens(r[0], False) for r in out):
                    break

        # 2. Isolated single-digit signal numbers (e.g. '3', '4', '5', '7', '9') beside signal circles
        img_cx, img_cy = pil_l.width * 0.5, pil_l.height * 0.5
        single_words.sort(key=lambda b: math.hypot((b[0] + b[2]) * 0.5 - img_cx, (b[1] + b[3]) * 0.5 - img_cy))
        for gx0, gy0, gx1, gy1 in single_words[:8]:
            sub = pil_l.crop((max(0, gx0 - 2), max(0, gy0 - 2), min(pil_l.width, gx1 + 2), min(pil_l.height, gy1 + 2)))
            if sub.height < 28:
                sc_u = 38.0 / max(1, sub.height)
                sub = sub.resize((int(round(sub.width * sc_u)), 38), Image.Resampling.BICUBIC)
            pad_s = Image.new('L', (sub.width + 20, sub.height + 20), 255)
            pad_s.paste(sub, (10, 10))
            raw_s = ocr_image_string_single(pad_s, psm=10, whitelist=wl)
            if raw_s and parse_ocr_tokens(raw_s, allow_points_tcs):
                out.append((raw_s, 78.0, (gx0 + gx1) * 0.5, (gy0 + gy1) * 0.5))
            elif not allow_points_tcs and (0.20 * pil_l.width <= (gx0 + gx1) * 0.5 <= 0.80 * pil_l.width):
                dig_s = ocr_image_string_single(pad_s, psm=8, whitelist='0123456789')
                if dig_s and re.match(r'^[1-9]\d?$', dig_s) and parse_ocr_tokens(dig_s, False):
                    out.append((dig_s, 70.0, (gx0 + gx1) * 0.5, (gy0 + gy1) * 0.5))

        return out
    except Exception:
        return []


def extract_clean_corridor_hits(img: Image.Image, allow_points_tcs: bool = False, char_scale: float = 8.0):
    """Strip long horizontal/vertical rail lines when OpenCV is available,
    then run RapidOCR first and Tesseract TSV + glyph-box OCR when needed."""
    raw_hits = []
    clean_pil = img
    if cv2 is not None and np is not None:
        try:
            gray = cv2.cvtColor(np.array(img.convert('RGB')), cv2.COLOR_RGB2GRAY)
            _, bin_inv = cv2.threshold(gray, 190, 255, cv2.THRESH_BINARY_INV)
            h_len = max(36, int(gray.shape[1] * 0.32))
            horiz_k = cv2.getStructuringElement(cv2.MORPH_RECT, (h_len, 1))
            horiz_lines = cv2.morphologyEx(bin_inv, cv2.MORPH_OPEN, horiz_k)
            cleaned_inv = cv2.subtract(bin_inv, horiz_lines)
            if np.count_nonzero(cleaned_inv) >= 12:
                clean_pil = Image.fromarray(255 - cleaned_inv)
            else:
                return []
        except Exception:
            clean_pil = img

    if _rapid_ocr is not None and np is not None:
        try:
            arr = np.array(clean_pil.convert('RGB'))
            res, _ = _rapid_ocr(arr)
            for box, txt, score in (res or []):
                if score >= 0.42 and txt:
                    xs_b = [p[0] for p in box]
                    ys_b = [p[1] for p in box]
                    raw_hits.append((txt.strip(), float(score) * 100.0, sum(xs_b) / 4.0, sum(ys_b) / 4.0))
        except Exception:
            pass

    has_main_sig_tok = any(
        bool(re.match(r'^(?:S|GS|IB|ID|D)[-]?\d+|^[1-9]\d{3}(?:\([12]\))?$|^\d{1,3}(?:\/\d{1,3})?\s*(?:ID|D)$', t, re.IGNORECASE))
        for rt in raw_hits
        for t in parse_ocr_tokens(rt[0], False)
    )
    if not has_main_sig_tok:
        if not raw_hits:
            raw_hits.extend(ocr_image_tsv(clean_pil, psm=11))
        has_main_after_11 = any(
            bool(re.match(r'^(?:S|GS|IB|ID|D)[-]?\d+|^[1-9]\d{3}(?:\([12]\))?$|^\d{1,3}(?:\/\d{1,3})?\s*(?:ID|D)$', t, re.IGNORECASE))
            for rt in raw_hits
            for t in parse_ocr_tokens(rt[0], False)
        )
        if not has_main_after_11:
            raw_hits.extend(ocr_image_tsv(clean_pil, psm=6))
            raw_hits.extend(extract_cc_word_hits(img, allow_points_tcs=allow_points_tcs, char_scale=char_scale))
            if not raw_hits:
                raw_hits.extend(ocr_image_tsv(img, psm=7))

    # Baseline token merge for split IDs ("SO"+"3"->"S03", "101"+"ID"->"101 ID", "101/1"+"ID"->"101/1 ID", "5"+"A"->"5A")
    extra_merged = []
    if len(raw_hits) >= 2:
        by_x = sorted(raw_hits, key=lambda it: it[2])
        for ai in range(len(by_x)):
            t1, c1, x1, y1 = by_x[ai]
            up1 = t1.strip().upper()
            for aj in range(ai + 1, len(by_x)):
                t2, c2, x2, y2 = by_x[aj]
                if x2 - x1 > 90:
                    break
                if abs(y2 - y1) > 18:
                    continue
                up2 = t2.strip().upper()
                if re.match(r'^S[O0Q]?$', up1) and re.match(r'^\d{1,3}$', up2):
                    d = up2.lstrip('0') or '0'
                    s_tok = f'S0{d}' if (up1 in ('SO', 'S0', 'SQ') and len(d) == 1) else f'S{up2}'
                    extra_merged.append((s_tok, min(c1, c2), (x1 + x2) * 0.5, (y1 + y2) * 0.5))
                elif re.match(r'^\d{1,3}$', up1) and up2 in ('ID', 'D', 'A', 'CO'):
                    sep = ' ' if up2 == 'ID' else ''
                    extra_merged.append((f'{up1}{sep}{up2}', min(c1, c2), (x1 + x2) * 0.5, (y1 + y2) * 0.5))
                elif re.match(r'^\d{1,3}\/\d{1,3}$', up1) and up2 in ('ID', 'D'):
                    sep = ' ' if up2 == 'ID' else ''
                    extra_merged.append((f'{up1}{sep}{up2}', min(c1, c2), (x1 + x2) * 0.5, (y1 + y2) * 0.5))

    toks = []
    for raw_txt, conf, px, py in (extra_merged + raw_hits):
        for tok in parse_ocr_tokens(raw_txt, allow_points_tcs):
            if re.match(r'^(?:C\d|\d{1,3}A|D\d[A-Z]?)$', tok, re.IGNORECASE) and conf < 45:
                continue
            toks.append((tok, conf, px, py))
    return toks


def run_pdf_ocr(pdf_path: str, page_num: int, targets: list, bounds_w: float = 0.0, bounds_h: float = 0.0):
    doc = pymupdf.open(pdf_path)
    jobs = []
    try:
        page = doc[max(0, min(page_num - 1, len(doc) - 1))]
        # Align PDF page rotation with the CAD coordinate frame used by extractPdfPageAsCadDocument
        if bounds_w > 0 and bounds_h > 0 and (bounds_w > bounds_h) != (page.rect.width > page.rect.height):
            best_rot = 90
            best_score = -1
            for rot in (90, 270):
                page.set_rotation(rot)
                rr = page.rect
                sc = min(1.5, 1600.0 / max(rr.width, rr.height, 1.0))
                p_img = page.get_pixmap(matrix=pymupdf.Matrix(sc, sc), alpha=False)
                pil_p = Image.frombytes('RGB', [p_img.width, p_img.height], p_img.samples)
                hits = ocr_image_tsv(pil_p, psm=11, whitelist='ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789/-.')
                score = sum(1 for t, cf, _, _ in hits if cf >= 55 and re.match(r'^[A-Z]{3,}$', t.upper()))
                if score > best_score:
                    best_score = score
                    best_rot = rot
            page.set_rotation(best_rot)

        page_h = float(page.rect.height)
        page_w = float(page.rect.width)
        for t in targets:
            tid = t['id']
            cx = float(t['x'])
            cy_cad = float(t['y'])
            min_x = float(t.get('minX', cx - 6.0))
            max_x = float(t.get('maxX', cx + 6.0))
            min_y = float(t.get('minY', cy_cad - 4.0))
            max_y = float(t.get('maxY', cy_cad + 4.0))
            allow_pt_tc = bool(t.get('allowPointsTcs', False))
            head_h = max(3.0, max_y - min_y)
            head_w = max(3.0, max_x - min_x)
            # Dynamic scale targeting crisp ~44px text height regardless of paper scale
            scale_fac = max(4.5, min(10.5, 90.0 / max(head_h, 3.5)))
            mat = pymupdf.Matrix(scale_fac, scale_fac)
            pad_x = float(t.get('padX', max(18.0, head_h * 4.2, head_w * 0.8)))
            corridor_h = max(18.0, head_h * 3.6)
            x0 = max(0.0, min_x - pad_x)
            x1 = min(page_w, max_x + pad_x)
            cy_pdf_top = page_h - max_y
            cy_pdf_bot = page_h - min_y
            # 4 exterior non-overlapping corridors (North, South, West tip, East tip)
            corridors = [
                (x0, max(0.0, cy_pdf_top - corridor_h), x1, min(page_h, cy_pdf_top + 2.0)),
                (x0, max(0.0, cy_pdf_bot - 2.0), x1, min(page_h, cy_pdf_bot + corridor_h)),
                (max(0.0, min_x - pad_x * 1.4), max(0.0, cy_pdf_top - corridor_h * 0.45), max(0.0, min_x + 2.0), min(page_h, cy_pdf_bot + corridor_h * 0.45)),
                (min(page_w, max_x - 2.0), max(0.0, cy_pdf_top - corridor_h * 0.45), min(page_w, max_x + pad_x * 1.4), min(page_h, cy_pdf_bot + corridor_h * 0.45)),
            ]
            for rx0, ry0, rx1, ry1 in corridors:
                if rx1 - rx0 < 4.0 or ry1 - ry0 < 4.0:
                    continue
                clip = pymupdf.Rect(rx0, ry0, rx1, ry1)
                pix = page.get_pixmap(matrix=mat, clip=clip, alpha=False)
                img = Image.frombytes('RGB', [pix.width, pix.height], pix.samples)
                jobs.append((tid, rx0, ry0, page_h, scale_fac, allow_pt_tc, img))
    finally:
        doc.close()

    results = {}
    if not jobs:
        return results

    def process_pdf_job(job):
        tid, rx0, ry0, page_h, sc, allow_pt_tc, img = job
        toks = extract_clean_corridor_hits(img, allow_points_tcs=allow_pt_tc, char_scale=sc)
        mapped = []
        for tok, conf, px, py in toks:
            wx = round(rx0 + px / sc, 2)
            wy = round(page_h - (ry0 + py / sc), 2)
            mapped.append((tok, conf, wx, wy))
        return tid, mapped

    with ThreadPoolExecutor(max_workers=6) as executor:
        for tid, mapped in executor.map(process_pdf_job, jobs):
            if not mapped:
                continue
            bucket = results.setdefault(tid, [])
            for tok, conf, wx, wy in mapped:
                existing = next((ft for ft in bucket if ft['text'] == tok and math.hypot(ft['x'] - wx, ft['y'] - wy) < 12.0), None)
                if existing is None:
                    bucket.append({'text': tok, 'x': wx, 'y': wy, 'confidence': round(conf, 1)})
                elif conf > existing.get('confidence', 0):
                    existing['confidence'] = round(conf, 1)
    return results


def run_dwg_ocr(targets: list):
    jobs = []
    for t in targets:
        tid = t['id']
        cx = float(t['x'])
        cy = float(t['y'])
        polylines = t.get('polylines', [])
        if not polylines:
            continue

        # Filter to text-sized character strokes (glyph outlines: w <= 2.5, h <= 2.5)
        glyph_polys = []
        for poly in polylines:
            if len(poly) < 2:
                continue
            xs = [float(p[0]) for p in poly]
            ys = [float(p[1]) for p in poly]
            w = max(xs) - min(xs)
            h = max(ys) - min(ys)
            if w <= 2.5 and h <= 2.5:
                glyph_polys.append((min(xs), max(xs), min(ys), max(ys), poly))

        # Scan label bands just below and just above the signal head
        for y0, y1 in [(cy - 8.0, cy - 0.8), (cy + 0.8, cy + 8.0)]:
            band = [g for g in glyph_polys if g[2] >= y0 and g[3] <= y1]
            if not band:
                continue

            # Split band into horizontal word groups whenever X gap > 1.1 units
            band.sort(key=lambda g: g[0])
            word_groups = []
            cur_grp = [band[0]]
            cur_max_x = band[0][1]
            for g in band[1:]:
                if g[0] - cur_max_x > 1.1:
                    word_groups.append(cur_grp)
                    cur_grp = [g]
                    cur_max_x = g[1]
                else:
                    cur_grp.append(g)
                    cur_max_x = max(cur_max_x, g[1])
            word_groups.append(cur_grp)

            for grp in word_groups:
                g_min_x = min(g[0] for g in grp)
                g_max_x = max(g[1] for g in grp)
                g_min_y = min(g[2] for g in grp)
                g_max_y = max(g[3] for g in grp)
                span_x = g_max_x - g_min_x
                span_y = g_max_y - g_min_y
                if span_y < 0.7 or span_x > 14.0 or (len(grp) == 1 and len(grp[0][4]) <= 2):
                    continue
                jobs.append((tid, g_min_x, g_max_x, g_min_y, g_max_y, grp))

    def process_job(job):
        tid, g_min_x, g_max_x, g_min_y, g_max_y, grp = job
        span_x = max(0.5, g_max_x - g_min_x)
        span_y = max(0.5, g_max_y - g_min_y)
        target_char_h = 48
        pad_x = 24
        pad_y = 18
        scale_px = target_char_h / span_y
        img_w = max(96, min(560, int(span_x * scale_px) + pad_x * 2))
        img_h = target_char_h + pad_y * 2
        draw_w = img_w - pad_x * 2
        draw_h = img_h - pad_y * 2
        img = Image.new('L', (img_w, img_h), 255)
        draw = ImageDraw.Draw(img)
        for _, _, _, _, poly in grp:
            pts = [
                (
                    (float(p[0]) - g_min_x) / span_x * draw_w + pad_x,
                    (g_max_y - float(p[1])) / span_y * draw_h + pad_y,
                )
                for p in poly
            ]
            if len(pts) >= 2:
                draw.line(pts, fill=0, width=3)
        toks = ocr_word_image(img, psm=8)
        for tok7 in ocr_word_image(img, psm=7):
            if tok7 not in toks:
                toks.append(tok7)
        wx = round((g_min_x + g_max_x) / 2.0, 2)
        wy = round((g_min_y + g_max_y) / 2.0, 2)
        return tid, toks, wx, wy

    results = {}
    if not jobs:
        return results

    with ThreadPoolExecutor(max_workers=6) as executor:
        for tid, toks, wx, wy in executor.map(process_job, jobs):
            if not toks:
                continue
            bucket = results.setdefault(tid, [])
            for tok in toks:
                if not any(ft['text'] == tok for ft in bucket):
                    bucket.append({'text': tok, 'x': wx, 'y': wy})
    return results


def main():
    if len(sys.argv) < 3:
        sys.stderr.write('Usage: signalLabelOcr.py <inputJsonPath> <outputJsonPath>\n')
        sys.exit(2)

    with open(sys.argv[1], 'r', encoding='utf-8') as f:
        payload = json.load(f)

    mode = payload.get('mode', 'dwg')
    targets = payload.get('targets', [])
    if mode == 'pdf':
        res = run_pdf_ocr(
            payload['filePath'],
            int(payload.get('pageNum', 1)),
            targets,
            float(payload.get('boundsWidth', 0.0) or 0.0),
            float(payload.get('boundsHeight', 0.0) or 0.0),
        )
    else:
        res = run_dwg_ocr(targets)

    with open(sys.argv[2], 'w', encoding='utf-8') as f:
        json.dump(res, f, ensure_ascii=False)


if __name__ == '__main__':
    main()
