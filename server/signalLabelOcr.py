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
    if len(clean) >= 3 and clean.startswith('(') and clean.endswith(')') and '(' not in clean[1:-1]:
        clean = clean[1:-1].strip()
    elif len(clean) >= 5 and clean.startswith('(') and clean.endswith('))'):
        clean = clean[1:-1].strip()
    m_auto_unclosed = re.match(r'^(S?[1-9]\d{3})\(([12])$', clean)
    if m_auto_unclosed:
        clean = f'{m_auto_unclosed.group(1)}({m_auto_unclosed.group(2)})'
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
    # Preserve space-separated Inner Distant / Distant suffixes like "101/1 ID" or "101 ID" before splitting on whitespace
    pre_text = re.sub(r'(\b\d{1,3}(?:\/\d{1,3})?)\s+(ID|D)\b', r'\1__\2', raw_text or '', flags=re.IGNORECASE)
    for raw_part in re.split(r'[\s,;:|]+', pre_text):
        part_up = raw_part.strip().strip('-').upper().replace('__ID', ' ID').replace('__D', 'D')
        if not part_up:
            continue
        # Preserve compound labels like 201/ID02, 52/102D, or 101/1 ID verbatim
        if re.match(r'^(?:S|D|ID)?\d{1,4}\/(?:(?:ID|D|S|C)\d{1,4}[A-D]?|\d{1,4}\s*(?:ID|D)|ID)$', part_up):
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
                if up1 == 'I' and re.match(r'^D\d{1,3}[A-Z]?$', up2):
                    extra_merged.append((f'ID{up2[1:]}', min(c1, c2), (x1 + x2) * 0.5, (y1 + y2) * 0.5))
                elif re.match(r'^S[O0Q]?$', up1) and re.match(r'^\d{1,3}$', up2):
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
                # PaddleOCR primary for orientation scoring, Tesseract TSV fallback
                hits = []
                if _rapid_ocr is not None and np is not None:
                    try:
                        arr_p = np.frombuffer(p_img.samples, dtype=np.uint8).reshape(p_img.height, p_img.width, p_img.n)
                        if p_img.n == 4:
                            arr_p = cv2.cvtColor(arr_p, cv2.COLOR_RGBA2RGB)
                        res_p, _ = _rapid_ocr(arr_p)
                        for box, txt, score in (res_p or []):
                            if txt and float(score) >= 0.40:
                                xs_b = [float(p[0]) for p in box]
                                ys_b = [float(p[1]) for p in box]
                                hits.append((txt.strip(), float(score) * 100.0, sum(xs_b) / 4.0, sum(ys_b) / 4.0))
                    except Exception:
                        pass
                if not hits:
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

    def consume_pdf_result(tid, mapped):
        if not mapped:
            return
        bucket = results.setdefault(tid, [])
        for tok, conf, wx, wy in mapped:
            existing = next((ft for ft in bucket if ft['text'] == tok and math.hypot(ft['x'] - wx, ft['y'] - wy) < 12.0), None)
            if existing is None:
                bucket.append({'text': tok, 'x': wx, 'y': wy, 'confidence': round(conf, 1)})
            elif conf > existing.get('confidence', 0):
                existing['confidence'] = round(conf, 1)

    if _rapid_ocr is not None:
        for job in jobs:
            tid, mapped = process_pdf_job(job)
            consume_pdf_result(tid, mapped)
    else:
        with ThreadPoolExecutor(max_workers=6) as executor:
            for tid, mapped in executor.map(process_pdf_job, jobs):
                consume_pdf_result(tid, mapped)
    return results


def run_dwg_ocr(targets: list):
    jobs = []
    for t in targets:
        tid = t['id']
        cx = float(t['x'])
        cy = float(t['y'])
        h_min_x = float(t.get('minX', cx - 2.0))
        h_max_x = float(t.get('maxX', cx + 2.0))
        h_min_y = float(t.get('minY', cy - 2.0))
        h_max_y = float(t.get('maxY', cy + 2.0))
        allow_pt_tc = bool(t.get('allowPointsTcs', False))
        polylines = t.get('polylines', [])
        if not polylines:
            continue

        head_h = max(2.0, h_max_y - h_min_y)
        bx0 = cx - max(18.0, head_h * 5.0)
        bx1 = cx + max(18.0, head_h * 5.0)
        by0 = cy - max(10.0, head_h * 2.8)
        by1 = cy + max(10.0, head_h * 2.8)

        # Keep glyph-sized strokes outside the signal head circle box & strip long rails/stems
        glyph_polys = []
        for poly in polylines:
            if len(poly) < 2:
                continue
            xs = [float(p[0]) for p in poly]
            ys = [float(p[1]) for p in poly]
            p_min_x, p_max_x = min(xs), max(xs)
            p_min_y, p_max_y = min(ys), max(ys)
            if p_max_x < bx0 or p_min_x > bx1 or p_max_y < by0 or p_min_y > by1:
                continue
            bw = p_max_x - p_min_x
            bh = p_max_y - p_min_y
            if bw > 5.0 or bh > 5.0:
                continue
            mx = (p_min_x + p_max_x) * 0.5
            my = (p_min_y + p_max_y) * 0.5
            if (h_min_x - 0.6 <= mx <= h_max_x + 0.6) and (h_min_y - 0.6 <= my <= h_max_y + 0.6):
                continue
            glyph_polys.append(poly)

        if len(glyph_polys) < 2:
            continue

        sc = max(12.0, min(28.0, 36.0 / max(1.0, min(3.5, head_h * 0.55))))
        img_w = max(128, int(math.ceil((bx1 - bx0) * sc)))
        img_h = max(96, int(math.ceil((by1 - by0) * sc)))
        img = Image.new('L', (img_w, img_h), 255)
        draw = ImageDraw.Draw(img)
        for poly in glyph_polys:
            pts = [((float(p[0]) - bx0) * sc, (by1 - float(p[1])) * sc) for p in poly]
            if len(pts) >= 2:
                draw.line(pts, fill=0, width=2)
        jobs.append((tid, bx0, by1, sc, allow_pt_tc, img))

    def process_job(job):
        tid, bx0, by1, sc, allow_pt_tc, img = job
        mapped = []
        if _rapid_ocr is not None and np is not None:
            try:
                arr = np.array(img.convert('RGB'))
                res, _ = _rapid_ocr(arr)
                for box, raw_w, score_w in (res or []):
                    if raw_w and float(score_w) >= 0.35:
                        xs_b = [float(p[0]) for p in box]
                        ys_b = [float(p[1]) for p in box]
                        wx = round(bx0 + (sum(xs_b) / 4.0) / sc, 2)
                        wy = round(by1 - (sum(ys_b) / 4.0) / sc, 2)
                        for tok in parse_ocr_tokens(str(raw_w), allow_points_tcs=allow_pt_tc):
                            mapped.append((tok, float(score_w) * 100.0, wx, wy))
            except Exception:
                pass
        if not mapped:
            for psm_c in (11, 6):
                for raw, cf, tx, ty in ocr_image_tsv(img, psm=psm_c, whitelist='ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789/()-'):
                    wx = round(bx0 + tx / sc, 2)
                    wy = round(by1 - ty / sc, 2)
                    for tok in parse_ocr_tokens(raw, allow_points_tcs=allow_pt_tc):
                        mapped.append((tok, cf, wx, wy))
                if mapped:
                    break
        return tid, mapped

    results = {}
    if not jobs:
        return results

    if _rapid_ocr is not None:
        # Sequential RapidOCR calls prevent CPU ONNXRuntime thread contention
        for job in jobs:
            tid, mapped = process_job(job)
            if not mapped:
                continue
            bucket = results.setdefault(tid, [])
            for tok, cf, wx, wy in mapped:
                if not any(ft['text'] == tok and math.hypot(ft['x'] - wx, ft['y'] - wy) < 12.0 for ft in bucket):
                    bucket.append({'text': tok, 'x': wx, 'y': wy, 'confidence': round(cf, 1)})
    else:
        with ThreadPoolExecutor(max_workers=6) as executor:
            for tid, mapped in executor.map(process_job, jobs):
                if not mapped:
                    continue
                bucket = results.setdefault(tid, [])
                for tok, cf, wx, wy in mapped:
                    if not any(ft['text'] == tok and math.hypot(ft['x'] - wx, ft['y'] - wy) < 12.0 for ft in bucket):
                        bucket.append({'text': tok, 'x': wx, 'y': wy, 'confidence': round(cf, 1)})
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
