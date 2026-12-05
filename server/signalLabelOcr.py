#!/usr/bin/env python3
"""
Targeted local-crop OCR for vectorized (exploded SHX) signal and shunt labels.
Only invoked when a detected real signal/shunt head has no nearby TEXT entity.

Usage:
  python signalLabelOcr.py <inputJsonPath> <outputJsonPath>
"""
import io
import json
import math
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
from concurrent.futures import ThreadPoolExecutor
from PIL import Image, ImageDraw  # type: ignore[import-not-found]

try:
    import numpy as np  # type: ignore[import-not-found]
except ImportError:
    np = None  # type: ignore[assignment]

try:
    import cv2  # type: ignore[import-not-found]
except ImportError:
    cv2 = None  # type: ignore[assignment]

try:
    from rapidocr_onnxruntime import RapidOCR  # type: ignore[import-not-found]
    _rapid_ocr = RapidOCR(use_cls=False, intra_op_num_threads=2, inter_op_num_threads=1)
except Exception:
    RapidOCR = None  # type: ignore[assignment,misc]
    _rapid_ocr = None

_OCR_WORKERS = 2
_tls = threading.local()


def get_rapid_ocr():
    if _rapid_ocr is None or RapidOCR is None:
        return None
    inst = getattr(_tls, 'ocr', None)
    if inst is None:
        inst = RapidOCR(use_cls=False, intra_op_num_threads=2, inter_op_num_threads=1)
        _tls.ocr = inst
    return inst

try:
    import pytesseract  # type: ignore[import-not-found]
except ImportError:
    pytesseract = None  # type: ignore[assignment]

try:
    import pymupdf  # type: ignore[import-not-found]
except ImportError:
    import fitz as pymupdf  # type: ignore[import-not-found]


VALID_SIG_RE = re.compile(
    r'^(?:(?:S|SH|GS|C|IB|ID|D)[-]?\d+(?:\([12]\))?[A-D]?|[1-9]\d{3,}\([12]\)|[1-9]\d*(?:\s*ID|D|A|CO)?|(?:S|D|ID)?\d+\/(?:(?:ID|D|S|C)\d+[A-D]?|\d+\s*(?:ID|D)|ID))$',
    re.IGNORECASE,
)

VALID_POINT_RE = re.compile(r'^(?:P[-]?\d+[AB]?|PT[-]?\d+[AB]?|\d+[AB])$', re.IGNORECASE)
VALID_TC_RE = re.compile(r'^(?:\d+(?:\/\d+)?[A-C]{0,2}T|C\d+T|H\d+[A-C]{0,2}T|\d{2,}AC)$', re.IGNORECASE)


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
    if re.match(r'^1D[0-9OQ]+[A-Z]?$', clean):
        clean = 'ID' + clean[2:]
    # Fix leading '$' -> 'S'
    if re.match(r'^\$[0-9OQ]+[A-Z]?$', clean):
        clean = 'S' + clean[1:]
    # Fix trailing '0' after compound '/' (e.g. 52/1020 -> 52/102D)
    m_sl = re.match(r'^((?:[SD]?\d+|ID\d+)\/[1-9]\d+)0$', clean)
    if m_sl:
        return m_sl.group(1) + 'D'
    # Fix common CAD SHX OCR confusions in signal IDs (e.g. SO3 -> S03, CQO2 -> C02, COQ4 -> C04)
    m = re.match(r'^(SH|GS|IB|ID|S|C|D|A)[-]?([0-9OQ]+[A-Z]?)$', clean)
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


def extract_clean_corridor_hits(img: Image.Image, allow_points_tcs: bool = False, char_scale: float = 8.0, skip_tesseract: bool = False):
    """Strip long horizontal/vertical rail lines when OpenCV or numpy is available,
    then run RapidOCR first and Tesseract TSV + glyph-box OCR when needed."""
    raw_hits = []
    clean_pil = img
    ink_pixels = 999
    if np is not None:
        try:
            gray = np.array(img.convert('L'))
            bin_inv = gray < 190
            if cv2 is not None:
                h_len = max(36, int(gray.shape[1] * 0.32))
                horiz_k = cv2.getStructuringElement(cv2.MORPH_RECT, (h_len, 1))
                horiz_lines = cv2.morphologyEx(bin_inv.astype(np.uint8) * 255, cv2.MORPH_OPEN, horiz_k) > 0
                cleaned_inv = bin_inv & (~horiz_lines)
            else:
                # Pure numpy long horizontal rail line suppression (< 1ms)
                row_counts = bin_inv.sum(axis=1)
                horiz_rows = row_counts >= max(24, int(gray.shape[1] * 0.42))
                cleaned_inv = bin_inv.copy()
                if np.any(horiz_rows):
                    cleaned_inv[horiz_rows, :] = False
            ink_pixels = int(np.count_nonzero(cleaned_inv))
            if ink_pixels >= 20:
                clean_pil = Image.fromarray(np.where(cleaned_inv, 0, 255).astype(np.uint8))
            else:
                return []
        except Exception:
            clean_pil = img

    rapid_inst = get_rapid_ocr()
    if rapid_inst is not None and np is not None:
        try:
            arr = np.array(clean_pil.convert('RGB'))
            res, _ = rapid_inst(arr)
            for box, txt, score in (res or []):
                if score >= 0.42 and txt:
                    xs_b = [p[0] for p in box]
                    ys_b = [p[1] for p in box]
                    raw_hits.append((txt.strip(), float(score) * 100.0, sum(xs_b) / 4.0, sum(ys_b) / 4.0))
        except Exception:
            pass

    if not skip_tesseract:
        has_valid_tok = any(parse_ocr_tokens(rt[0], allow_points_tcs) for rt in raw_hits)
        has_main_sig_tok = any(
            bool(re.match(r'^(?:S|GS|IB|ID|D)[-]?\d+|^[1-9]\d{3}(?:\([12]\))?$|^\d{1,3}(?:\/\d{1,3})?\s*(?:ID|D)$', t, re.IGNORECASE))
            for rt in raw_hits
            for t in parse_ocr_tokens(rt[0], False)
        )
        if (allow_points_tcs and not has_valid_tok) or (not allow_points_tcs and not has_main_sig_tok and (rapid_inst is None or ink_pixels >= 65)):
            if not raw_hits:
                raw_hits.extend(ocr_image_tsv(clean_pil, psm=11))
            has_sig_after_11 = any(
                parse_ocr_tokens(rt[0], allow_points_tcs)
                for rt in raw_hits
            )
            if not has_sig_after_11 and not allow_points_tcs and ink_pixels >= 90 and len(raw_hits) <= 2:
                raw_hits.extend(extract_cc_word_hits(img, allow_points_tcs=allow_points_tcs, char_scale=char_scale))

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
                if up1 == 'I' and re.match(r'^D\d+[A-Z]?$', up2):
                    extra_merged.append((f'ID{up2[1:]}', min(c1, c2), (x1 + x2) * 0.5, (y1 + y2) * 0.5))
                elif re.match(r'^S[O0Q]?$', up1) and re.match(r'^\d+$', up2):
                    d = up2.lstrip('0') or '0'
                    s_tok = f'S0{d}' if (up1 in ('SO', 'S0', 'SQ') and len(d) == 1) else f'S{up2}'
                    extra_merged.append((s_tok, min(c1, c2), (x1 + x2) * 0.5, (y1 + y2) * 0.5))
                elif re.match(r'^\d+$', up1) and up2 in ('ID', 'D', 'A', 'CO'):
                    sep = ' ' if up2 == 'ID' else ''
                    extra_merged.append((f'{up1}{sep}{up2}', min(c1, c2), (x1 + x2) * 0.5, (y1 + y2) * 0.5))
                elif re.match(r'^\d+\/\d+$', up1) and up2 in ('ID', 'D'):
                    sep = ' ' if up2 == 'ID' else ''
                    extra_merged.append((f'{up1}{sep}{up2}', min(c1, c2), (x1 + x2) * 0.5, (y1 + y2) * 0.5))

    toks = []
    for raw_txt, conf, px, py in (extra_merged + raw_hits):
        for tok in parse_ocr_tokens(raw_txt, allow_points_tcs):
            if re.match(r'^\d+A$', tok, re.IGNORECASE) and conf < 32:
                continue
            if re.match(r'^(?:C\d|D\d[A-Z]?)$', tok, re.IGNORECASE) and conf < 45:
                continue
            toks.append((tok, conf, px, py))
    return toks


def run_pdf_ocr(pdf_path: str, page_num: int, targets: list, bounds_w: float = 0.0, bounds_h: float = 0.0):
    doc = pymupdf.open(pdf_path)
    jobs = []
    is_scanned_pdf = False
    try:
        page = doc[max(0, min(page_num - 1, len(doc) - 1))]
        is_scanned_pdf = len(page.get_drawings()) < 30
        scanned_imgs = page.get_images(full=True) if is_scanned_pdf else []

        # Fast-path for single-image scanned PDFs: extract native embedded raster in ~0.02s instead of N slow MuPDF rotated get_pixmap calls
        if is_scanned_pdf and len(scanned_imgs) == 1 and targets:
            page_h = float(page.rect.height)
            page_w = float(page.rect.width)
            best_rot = 0
            targets_fit_unrotated = (
                len(targets) > 0
                and all(
                    0.0 <= float(t['x']) <= page_w + 5.0 and 0.0 <= float(t['y']) <= page_h + 5.0
                    for t in targets[:min(6, len(targets))]
                )
            )
            img_info = doc.extract_image(scanned_imgs[0][0])
            full_img = Image.open(io.BytesIO(img_info['image'])).convert('RGB')
            if not targets_fit_unrotated and bounds_w > 0 and bounds_h > 0 and (bounds_w > bounds_h) != (page_w > page_h):
                # Test 90 vs 270 on a compact ~1100px thumbnail (~0.4s total) instead of full-res get_pixmap
                thumb_sc = min(1.0, 900.0 / max(full_img.width, full_img.height, 1))
                thumb_base = full_img.resize((max(64, int(full_img.width * thumb_sc)), max(64, int(full_img.height * thumb_sc))), Image.Resampling.BILINEAR)
                best_rot = 90
                best_score = -1
                for rot, pil_op in ((270, Image.Transpose.ROTATE_90), (90, Image.Transpose.ROTATE_270)):
                    t_img = thumb_base.transpose(pil_op)
                    hits_t = []
                    if _rapid_ocr is not None and np is not None:
                        try:
                            res_p, _ = _rapid_ocr(np.array(t_img))
                            for _, txt, sc_p in (res_p or []):
                                if txt and float(sc_p) >= 0.40:
                                    hits_t.append((txt.strip(), float(sc_p) * 100.0))
                        except Exception:
                            pass
                    if not hits_t:
                        hits_t = [(rt[0], rt[1]) for rt in ocr_image_tsv(t_img, psm=11, whitelist='ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789/-.')]
                    score = sum(1 for txt, cf in hits_t if cf >= 55 and re.match(r'^[A-Z]{3,}$', txt.upper()))
                    if score > best_score:
                        best_score = score
                        best_rot = rot
                    if score >= 3:
                        break
                full_img = full_img.transpose(Image.Transpose.ROTATE_270 if best_rot == 90 else Image.Transpose.ROTATE_90)
                page_w, page_h = page_h, page_w

            sx = full_img.width / max(page_w, 1.0)
            sy = full_img.height / max(page_h, 1.0)
            for t in targets[:18]:
                tid = t['id']
                cx = float(t['x'])
                cy_cad = float(t['y'])
                min_x = float(t.get('minX', cx - 6.0))
                max_x = float(t.get('maxX', cx + 6.0))
                min_y = float(t.get('minY', cy_cad - 4.0))
                max_y = float(t.get('maxY', cy_cad + 4.0))
                allow_pt_tc = bool(t.get('allowPointsTcs', False))
                head_h = max(0.8, max_y - min_y)
                head_w = max(0.8, max_x - min_x)
                pad_x = float(t.get('padX', max(5.0, min(42.0, head_h * 4.2, head_w * 0.9))))
                corridor_h = max(4.5, min(42.0, head_h * 3.4))
                x0 = max(0.0, min_x - pad_x)
                x1 = min(page_w, max_x + pad_x)
                cy_pdf_top = page_h - max_y
                cy_pdf_bot = page_h - min_y
                ns_overlap = min(0.35, head_h * 0.10)
                ew_overlap = min(0.25, head_h * 0.06)
                corridors = [
                    (x0, max(0.0, cy_pdf_top - corridor_h), x1, min(page_h, cy_pdf_top + ns_overlap)),
                    (x0, max(0.0, cy_pdf_bot - ns_overlap), x1, min(page_h, cy_pdf_bot + corridor_h)),
                    (max(0.0, min_x - pad_x * 1.4), max(0.0, cy_pdf_top - corridor_h * 0.45), max(0.0, min_x + ew_overlap), min(page_h, cy_pdf_bot + corridor_h * 0.45)),
                    (min(page_w, max_x - ew_overlap), max(0.0, cy_pdf_top - corridor_h * 0.45), min(page_w, max_x + pad_x * 1.4), min(page_h, cy_pdf_bot + corridor_h * 0.45)),
                ]
                for c_idx, (rx0, ry0, rx1, ry1) in enumerate(corridors):
                    if rx1 - rx0 < 4.0 or ry1 - ry0 < 4.0:
                        continue
                    px0 = max(0, int(rx0 * sx))
                    py0 = max(0, int(ry0 * sy))
                    px1 = min(full_img.width, int(math.ceil(rx1 * sx)))
                    py1 = min(full_img.height, int(math.ceil(ry1 * sy)))
                    if px1 - px0 < 4 or py1 - py0 < 4:
                        continue
                    sub = full_img.crop((px0, py0, px1, py1))
                    jobs.append((tid, rx0, ry0, page_h, (sx + sy) * 0.5, allow_pt_tc, sub, c_idx >= 2))
        else:
            # Only rotate page if target coordinates do not already fit inside the current unrotated page rect
            targets_fit_unrotated = (
                len(targets) > 0
                and all(
                    0.0 <= float(t['x']) <= page.rect.width + 5.0 and 0.0 <= float(t['y']) <= page.rect.height + 5.0
                    for t in targets[:min(6, len(targets))]
                )
            )
            if not targets_fit_unrotated and bounds_w > 0 and bounds_h > 0 and (bounds_w > bounds_h) != (page.rect.width > page.rect.height):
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
            if is_scanned_pdf and len(targets) > 28:
                targets = targets[:28]

            for t in targets:
                tid = t['id']
                cx = float(t['x'])
                cy_cad = float(t['y'])
                min_x = float(t.get('minX', cx - 6.0))
                max_x = float(t.get('maxX', cx + 6.0))
                min_y = float(t.get('minY', cy_cad - 4.0))
                max_y = float(t.get('maxY', cy_cad + 4.0))
                allow_pt_tc = bool(t.get('allowPointsTcs', False))
                head_h = max(0.8, max_y - min_y)
                head_w = max(0.8, max_x - min_x)
                # Vector CAD sheets need crisp high zoom (~96/head_h, up to 64pt corridors) so SHX labels are never clipped
                scale_fac = max(3.0, min(20.0, 64.0 / max(head_h, 1.4))) if is_scanned_pdf else max(4.5, min(22.0, 96.0 / max(head_h, 1.4)))
                mat = pymupdf.Matrix(scale_fac, scale_fac)
                cap_span = 42.0 if is_scanned_pdf else 64.0
                pad_x = float(t.get('padX', max(5.0, min(cap_span, head_h * 4.5, head_w * 0.9))))
                corridor_h = max(4.5, min(cap_span, head_h * 3.8))
                x0 = max(0.0, min_x - pad_x)
                x1 = min(page_w, max_x + pad_x)
                cy_pdf_top = page_h - max_y
                cy_pdf_bot = page_h - min_y
                # 4 exterior non-overlapping corridors (North, South, West tip, East tip); keep E/W clear of adjacent lamp rings
                ns_overlap = min(2.0, head_h * 0.45)
                ew_overlap = min(0.25, head_h * 0.06)
                corridors = [
                    (x0, max(0.0, cy_pdf_top - corridor_h), x1, min(page_h, cy_pdf_top + ns_overlap)),
                    (x0, max(0.0, cy_pdf_bot - ns_overlap), x1, min(page_h, cy_pdf_bot + corridor_h)),
                    (max(0.0, min_x - pad_x * 1.4), max(0.0, cy_pdf_top - corridor_h * 0.45), max(0.0, min_x + ew_overlap), min(page_h, cy_pdf_bot + corridor_h * 0.45)),
                    (min(page_w, max_x - ew_overlap), max(0.0, cy_pdf_top - corridor_h * 0.45), min(page_w, max_x + pad_x * 1.4), min(page_h, cy_pdf_bot + corridor_h * 0.45)),
                ]
                for c_idx, (rx0, ry0, rx1, ry1) in enumerate(corridors):
                    if rx1 - rx0 < 4.0 or ry1 - ry0 < 4.0:
                        continue
                    clip = pymupdf.Rect(rx0, ry0, rx1, ry1)
                    pix = page.get_pixmap(matrix=mat, clip=clip, alpha=False)
                    img = Image.frombytes('RGB', [pix.width, pix.height], pix.samples)
                    jobs.append((tid, rx0, ry0, page_h, scale_fac, allow_pt_tc, img, c_idx >= 2))
    finally:
        doc.close()

    results = {}
    if not jobs:
        return results

    def process_pdf_job(job):
        tid, rx0, ry0, page_h, sc, allow_pt_tc, img, _is_ew = job
        toks = extract_clean_corridor_hits(img, allow_points_tcs=allow_pt_tc, char_scale=sc, skip_tesseract=True)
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

    if get_rapid_ocr() is not None:
        max_w = _OCR_WORKERS
        with ThreadPoolExecutor(max_workers=max_w) as executor:
            if is_scanned_pdf and len(jobs) > 24:
                # Pass 1: North & South exterior corridors first; skip E/W for already-labeled targets
                ns_jobs = [j for j in jobs if not j[7]]
                for tid, mapped in executor.map(process_pdf_job, ns_jobs):
                    consume_pdf_result(tid, mapped)
                ew_jobs = [j for j in jobs if j[7] and j[0] not in results]
                if ew_jobs:
                    for tid, mapped in executor.map(process_pdf_job, ew_jobs):
                        consume_pdf_result(tid, mapped)
            else:
                for tid, mapped in executor.map(process_pdf_job, jobs):
                    consume_pdf_result(tid, mapped)
        tess_cap = 0 if (is_scanned_pdf and get_rapid_ocr() is not None) else (16 if is_scanned_pdf else 120)
        jobs_for_tess = [j for j in jobs if j[0] not in results][:tess_cap]
        if not jobs_for_tess:
            return results
    else:
        jobs_for_tess = jobs

    # Fast batched collage TSV fallback ONLY for targets that received zero RapidOCR hits (at most 1 subprocess per 20 crops)
    def prepare_clean_crop(img_in: Image.Image) -> Image.Image:
        if np is not None:
            try:
                gray = np.array(img_in.convert('L'))
                bin_inv = gray < 190
                row_counts = bin_inv.sum(axis=1)
                horiz_rows = row_counts >= max(24, int(gray.shape[1] * 0.42))
                if np.any(horiz_rows):
                    bin_inv = bin_inv.copy()
                    bin_inv[horiz_rows, :] = False
                if int(np.count_nonzero(bin_inv)) < 20:
                    return Image.new('L', (img_in.width, img_in.height), 255)
                return Image.fromarray(np.where(bin_inv, 0, 255).astype(np.uint8))
            except Exception:
                pass
        return img_in.convert('L')

    batch_size = 20
    for b_start in range(0, len(jobs_for_tess), batch_size):
        batch = jobs_for_tess[b_start:b_start + batch_size]
        prepared = [(job, prepare_clean_crop(job[6])) for job in batch]
        cols = 4
        rows = (len(prepared) + cols - 1) // cols
        cell_w = max(im.width for _, im in prepared) + 40
        cell_h = max(im.height for _, im in prepared) + 40
        sheet = Image.new('L', (cols * cell_w, rows * cell_h), 255)
        cell_meta = []
        for idx, ((tid, rx0, ry0, page_h, sc, allow_pt_tc, _, _is_ew), im) in enumerate(prepared):
            rr, cc = divmod(idx, cols)
            ox = cc * cell_w + 20
            oy = rr * cell_h + 20
            sheet.paste(im, (ox, oy))
            cell_meta.append((tid, rx0, ry0, page_h, sc, allow_pt_tc, ox, oy, ox + im.width, oy + im.height))
        for raw, cf, tx, ty in ocr_image_tsv(sheet, psm=11):
            for (tid, rx0, ry0, page_h, sc, allow_pt_tc, x0_c, y0_c, x1_c, y1_c) in cell_meta:
                if x0_c <= tx <= x1_c and y0_c <= ty <= y1_c:
                    wx = round(rx0 + (tx - x0_c) / sc, 2)
                    wy = round(page_h - (ry0 + (ty - y0_c) / sc), 2)
                    mapped = []
                    for tok in parse_ocr_tokens(raw, allow_pt_tc):
                        if re.match(r'^\d+A$', tok, re.IGNORECASE) and cf < 32:
                            continue
                        if re.match(r'^(?:C\d|D\d[A-Z]?)$', tok, re.IGNORECASE) and cf < 45:
                            continue
                        mapped.append((tok, cf, wx, wy))
                    if mapped:
                        consume_pdf_result(tid, mapped)
                    break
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
        rapid_inst = get_rapid_ocr()
        if rapid_inst is not None and np is not None:
            try:
                arr = np.array(img.convert('RGB'))
                res, _ = rapid_inst(arr)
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

    max_w = _OCR_WORKERS if _rapid_ocr is not None else 6
    with ThreadPoolExecutor(max_workers=max_w) as executor:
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
