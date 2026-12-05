import sys
import os
import io
import json
import math
import re
import threading
from concurrent.futures import ThreadPoolExecutor
# Ensure user site-packages are reachable if invoked by an alternate Python interpreter
_user_site = os.path.expanduser(r"~\AppData\Local\Programs\Python\Python312\Lib\site-packages")
if os.path.exists(_user_site) and _user_site not in sys.path:
    sys.path.insert(0, _user_site)

try:
    import pymupdf  # type: ignore[import-untyped]
except ImportError:
    try:
        import fitz  # type: ignore[import-untyped]
        pymupdf = fitz
    except ImportError as e:
        raise ImportError(f"PyMuPDF is not installed in the active environment ({sys.executable}). Run: pip install pymupdf") from e

import pytesseract  # type: ignore[import-not-found,import-untyped]
try:
    from PIL import Image  # type: ignore[import-not-found]
except ImportError as e:
    raise ImportError(f"Pillow (PIL) is not installed in the active environment ({sys.executable}). Run: pip install pillow") from e

_tesseract_path = r"C:\Program Files\Tesseract-OCR\tesseract.exe"
if os.path.exists(_tesseract_path):
    pytesseract.pytesseract.tesseract_cmd = _tesseract_path

try:
    import numpy as _np  # type: ignore[import-not-found]
except Exception:
    _np = None

try:
    from rapidocr_onnxruntime import RapidOCR  # type: ignore[import-not-found]
    _rapid_ocr = RapidOCR(use_cls=False, intra_op_num_threads=2, inter_op_num_threads=1)
except Exception:
    RapidOCR = None  # type: ignore[assignment,misc]
    _rapid_ocr = None

_OCR_WORKERS = max(2, min(4, (os.cpu_count() or 4) // 4))
_tls = threading.local()


def get_rapid_ocr():
    if _rapid_ocr is None or RapidOCR is None:
        return None
    if threading.current_thread() is threading.main_thread():
        return _rapid_ocr
    inst = getattr(_tls, "ocr", None)
    if inst is None:
        inst = RapidOCR(use_cls=False, intra_op_num_threads=2, inter_op_num_threads=1)
        _tls.ocr = inst
    return inst


def ocr_image_string_primary(img, psm_fallback=None, allow_tess=True):
    """Run PaddleOCR (RapidOCR) as primary engine; fall back to Tesseract if empty or unavailable."""
    ocr_engine = get_rapid_ocr()
    if ocr_engine is not None and _np is not None:
        try:
            arr = _np.array(img.convert("RGB"))
            res, _ = ocr_engine(arr)
            lines = [str(txt).strip() for _, txt, score in (res or []) if txt and float(score) >= 0.35]
            if lines:
                return "\n".join(lines)
        except Exception:
            pass
    if not allow_tess:
        return ""
    cfg = f"--psm {psm_fallback}" if psm_fallback else ""
    return pytesseract.image_to_string(img, config=cfg)


def ocr_image_data_primary(img, tess_cfg="--psm 11", allow_tess=True):
    """Run PaddleOCR (RapidOCR) as primary word/line detector; fall back to Tesseract only on miss."""
    texts, lefts, tops, widths, heights, confs = [], [], [], [], [], []
    ocr_engine = get_rapid_ocr()
    if ocr_engine is not None and _np is not None:
        try:
            arr = _np.array(img.convert("RGB"))
            res, _ = ocr_engine(arr)
            for box, raw_txt, score in (res or []):
                if not raw_txt or float(score) < 0.35:
                    continue
                xs_b = [float(p[0]) for p in box]
                ys_b = [float(p[1]) for p in box]
                bx0, bx1 = min(xs_b), max(xs_b)
                by0, by1 = min(ys_b), max(ys_b)
                bw = max(1.0, bx1 - bx0)
                bh = max(1.0, by1 - by0)
                parts = [p for p in str(raw_txt).strip().split() if p]
                if not parts:
                    continue
                total_chars = max(1, sum(len(p) for p in parts))
                cur_x = bx0
                conf_pct = int(round(float(score) * 100.0))
                for p in parts:
                    pw = max(1.0, bw * (len(p) / total_chars))
                    texts.append(p)
                    lefts.append(int(round(cur_x)))
                    tops.append(int(round(by0)))
                    widths.append(int(round(pw)))
                    heights.append(int(round(bh)))
                    confs.append(conf_pct)
                    cur_x += pw + max(1.0, bw * 0.04)
        except Exception:
            pass
    if texts or not allow_tess:
        return {"text": texts, "left": lefts, "top": tops, "width": widths, "height": heights, "conf": confs}
    return pytesseract.image_to_data(img, config=tess_cfg, output_type=pytesseract.Output.DICT)

def clean_ocr_token(raw):
    if not raw:
        return ""
    s = raw.strip()
    # Unwrap full outer enclosing parens (e.g. "(S1)" or "(60)" or "(2119(2))") without breaking trailing "(1)"/"(2)"
    if len(s) >= 3 and s.startswith('(') and s.endswith(')') and '(' not in s[1:-1]:
        s = s[1:-1].strip()
    elif len(s) >= 5 and s.startswith('(') and s.endswith('))'):
        s = s[1:-1].strip()
    s = re.sub(r'^[\[\(\{\|\\/\"\'`_=~,;.-]+', '', s)
    # Only strip trailing closing brackets/punctuation if NOT closing an open '(' in the token
    while s and s[-1] in ']}\\|\\/"\'`_=~,;.-)':
        if s[-1] == ')' and s.count('(') >= s.count(')') and '(' in s:
            break
        s = s[:-1]
    s = s.strip()
    if not s:
        return ""
    # Auto-repair OCR-truncated trailing paren on 4-digit Auto signal IDs e.g. "2119(2" -> "2119(2)"
    m_auto_unclosed = re.match(r'^(S?[1-9]\d{3})\(([12])$', s, re.IGNORECASE)
    if m_auto_unclosed:
        s = f"{m_auto_unclosed.group(1).upper()}({m_auto_unclosed.group(2)})"
    up = s.upper()
    if re.match(r'^\$[0-9OQ]{1,4}[A-Z]?$', up):
        up = 'S' + up[1:]
    if '/' in up:
        parts = []
        raw_parts = up.split('/')
        for idx_p, p in enumerate(raw_parts):
            if re.match(r'^\$[0-9OQ]{1,4}[A-Z]?$', p):
                p = 'S' + p[1:]
            if re.match(r'^1D[0-9OQ]{1,3}[A-Z]?$', p):
                p = 'ID' + p[2:]
            if idx_p == 1 and re.match(r'^[1-9]\d{1,2}0$', p) and re.match(r'^(?:[SD]?\d{1,3}|ID\d{1,3})$', raw_parts[0]):
                p = p[:-1] + 'D'
            m_p = re.match(r'^(SH|GS|IB|ID|S|C|D)([0-9OQ]{1,4}[A-Z]?)$', p)
            if m_p and re.search(r'[0-9]', m_p.group(2)):
                p = f"{m_p.group(1)}{m_p.group(2).replace('O', '0').replace('Q', '0')}"
            parts.append(p)
        up = '/'.join(parts)
    if re.match(r'^1D[0-9OQ]{1,3}[A-Z]?$', up):
        up = 'ID' + up[2:]
    m_trail_id = re.match(r'^([1-9]\d{2})1D$', up)
    if m_trail_id:
        return f"{m_trail_id.group(1)} ID"
    m_stc = re.match(r'^S([0-9OQ]{1,2}[A-C]{0,2}T)$', up)
    if m_stc:
        return f"5{m_stc.group(1).replace('O', '0').replace('Q', '0')}"
    m_sig = re.match(r'^(SH|GS|IB|ID|S|C|D|P)([0-9OQ]{1,4}[A-Z]?)$', up)
    if m_sig and re.search(r'[0-9]', m_sig.group(2)):
        body = m_sig.group(2).replace('O', '0').replace('Q', '0')
        return f"{m_sig.group(1)}{body}"
    m_tc = re.match(r'^([HC]?)([0-9OQ]{1,3}[A-C]{0,2}T)$', up)
    if m_tc and re.search(r'[0-9]', m_tc.group(2)):
        return f"{m_tc.group(1)}{m_tc.group(2).replace('O', '0').replace('Q', '0')}"
    return up if up != s.upper() else s

def is_toc_document(doc):
    """Detect if the PDF is an explicit Table of Control / Station Configuration testing document (NOT a station layout drawing)."""
    for p in range(min(3, len(doc))):
        t = doc[p].get_text("text").upper()
        if not t.strip():
            pr_t = doc[p].rect
            sc_t = min(1.0, 1600.0 / max(pr_t.width, pr_t.height, 1.0))
            pix = doc[p].get_pixmap(matrix=pymupdf.Matrix(sc_t, sc_t))
            img = Image.frombytes("RGB", [pix.width, pix.height], pix.samples)
            t = ocr_image_string_primary(img, allow_tess=(_rapid_ocr is None)).upper()
        # Explicit TOC title headers
        if 'TABLE OF CONTROL' in t or 'TOC NO' in t or 'STATION CONFIGURATION DATA TESTING' in t:
            return True
        # Explicit TOC multi-column combination headers (never single keywords)
        if ('ENTRY SIGNAL' in t and 'MOVEMENT AUTHORITY' in t) or ('CHECK RFID SEQUENCE' in t and 'TINS REQUIRES' in t):
            return True
    return False

def extract_toc_metadata(doc):
    full_text = ""
    for p in range(min(4, len(doc))):
        t = doc[p].get_text("text")
        if not t.strip():
            pix = doc[p].get_pixmap(dpi=150)
            img = Image.frombytes("RGB", [pix.width, pix.height], pix.samples)
            t = ocr_image_string_primary(img)
        full_text += "\n" + t

    meta = {}
    
    # Station Name
    m_name = re.search(r'Station\s*Name\s*[:\-]?\s*([^\n\r]+)', full_text, re.IGNORECASE)
    if m_name:
        clean = m_name.group(1).split('Division')[0].strip('|_ ')
        meta['stationName'] = clean

    # Station ID
    m_id = re.search(r'Station\s*ID\s*[:\-]?\s*(\d{2,6})', full_text, re.IGNORECASE)
    if m_id:
        meta['stationId'] = m_id.group(1).strip()

    # Division
    m_div = re.search(r'Division\s*[:\-]?\s*([A-Za-z\s]+)', full_text, re.IGNORECASE)
    if m_div:
        meta['division'] = m_div.group(1).split('\n')[0].strip('|_ ')

    # Section
    m_sec = re.search(r'Section\s*[:\-]?\s*([A-Za-z0-9\s]+)', full_text, re.IGNORECASE)
    if m_sec:
        meta['section'] = m_sec.group(1).split('\n')[0].strip('|_ ')

    # SIP Ref
    m_sip = re.search(r'REF\.?\s*SIP\.?\s*NO\.?\s*[:\-]?\s*([^\n\r]+)', full_text, re.IGNORECASE)
    if m_sip:
        meta['sipRef'] = m_sip.group(1).strip('|_ ')

    # TOC Ref
    m_toc = re.search(r'REF\.?\s*(?:TOC|TABLE\s*OF\s*CONTROL)\.?\s*NO\.?\s*[:\-]?\s*([^\n\r]+)', full_text, re.IGNORECASE)
    if m_toc:
        meta['tocRef'] = m_toc.group(1).strip('|_ ')

    return meta

def derive_ma_from_exit(exit_asp):
    norm = str(exit_asp or '').strip().lower()
    if 'green' in norm:
        return '4'
    if 'double yellow' in norm:
        return '3'
    if 'yellow' in norm:
        return '2'
    return '1'

def normalize_toc_points(raw_val):
    if not raw_val or str(raw_val).strip() in ['-', '', 'Nil', 'NIL', 'None', 'NONE']:
        return '-'
    cleaned_str = str(raw_val).strip()
    cleaned_str = re.sub(r'\b(?:POINT|PT|P)\s+(\d+[A-Za-z0-9]*)', r'P-\1', cleaned_str, flags=re.IGNORECASE)
    cleaned_str = re.sub(r'(\d+[A-Za-z0-9]*)\s+(?:POINT|PT)\b', r'P-\1', cleaned_str, flags=re.IGNORECASE)

    tokens = re.split(r'[,;\s/]+', cleaned_str)
    normalized = []
    seen = set()
    for tok in tokens:
        tok_clean = tok.strip().upper()
        if not tok_clean or tok_clean == '-' or tok_clean in ['NIL', 'NONE', 'POINT', 'PT']:
            continue
        m_p = re.match(r'^P[-_]?([A-Z0-9]+)$', tok_clean)
        if m_p:
            p_label = f"P-{m_p.group(1)}"
        elif re.match(r'^(?:PT|POINT)[-_]?([A-Z0-9]+)$', tok_clean):
            m_pt = re.match(r'^(?:PT|POINT)[-_]?([A-Z0-9]+)$', tok_clean)
            p_label = f"P-{m_pt.group(1)}"
        elif re.match(r'^[I|]?N[-_]?([A-Z0-9]+)$', tok_clean):
            m_n = re.match(r'^[I|]?N[-_]?([A-Z0-9]+)$', tok_clean)
            p_label = f"P-{m_n.group(1)}"
        elif re.match(r'^([0-9]+[A-Z0-9]*)$', tok_clean):
            p_label = f"P-{tok_clean}"
        else:
            p_label = f"P-{tok_clean}" if not tok_clean.startswith('P-') else tok_clean
            
        if p_label not in seen:
            seen.add(p_label)
            normalized.append(p_label)
    
    return ", ".join(normalized) if normalized else '-'

def extract_toc_tables(doc):
    """Extract structured Table 1, Table 2, Table 4, Table 6, Table 7 from TOC document."""
    tables = {
        "table1_control": [],
        "table2_block_section": [],
        "table3_shunting_limit": [],
        "table4_track_profile": [],
        "table5_tsr_route": [],
        "table6_tsl_control": [],
        "table7_tsl_track_profile": []
    }

    t1_sno = 1
    t4_sno = 1
    t7_sno = 1

    for page_idx, page in enumerate(doc):
        # Check if native tables exist
        tab_finder = page.find_tables()
        if tab_finder.tables:
            for tab in tab_finder.tables:
                # Extract cleanly per cell bbox to avoid multi-line character interleaving
                extracted = []
                for r in tab.rows:
                    row_vals = []
                    for cell_bbox in r.cells:
                        if cell_bbox is not None:
                            txt = page.get_text('text', clip=cell_bbox).strip()
                        else:
                            txt = ""
                        row_vals.append(txt)
                    extracted.append(row_vals)
                if not extracted or len(extracted) < 2:
                    continue
                header_row = " ".join([str(c or '').replace('\n', ' ') for c in extracted[0]]).upper()
                
                # Table 1: Entry Signal, Exit Signal, Line, Signal Type...
                if 'ENTRY' in header_row and 'EXIT' in header_row and 'ASPECT' in header_row and 'TSL' not in header_row:
                    current_entry = ""
                    current_exit = ""
                    current_line = ""
                    current_sigtype = ""
                    current_foot_tag = ""
                    current_en_route = ""
                    current_dist = ""
                    current_sr = "MPS"
                    current_os = "15"
                    current_pts_n = ""
                    current_pts_r = ""
                    current_tc = ""
                    current_tin = ""

                    for r in extracted[2:]:
                        cleaned = [str(c or '').replace('\n', ' ').strip() for c in r]
                        if not any(cleaned):
                            continue
                        
                        # Check if this row starts a new signal route
                        if cleaned[0] and (re.match(r'^(S|SH|C|GS)?\d{1,3}[A-Z]*$', cleaned[0]) or len(cleaned[0]) <= 8):
                            current_entry = cleaned[0]
                            current_exit = cleaned[1] if len(cleaned) > 1 and cleaned[1] else ""
                            current_line = cleaned[2] if len(cleaned) > 2 and cleaned[2] else ""
                            current_sigtype = cleaned[4] if len(cleaned) > 4 and cleaned[4] else ""
                            current_pts_n = normalize_toc_points(cleaned[8]) if len(cleaned) > 8 and cleaned[8] else ""
                            current_pts_r = normalize_toc_points(cleaned[9]) if len(cleaned) > 9 and cleaned[9] else ""
                            current_tc = cleaned[10] if len(cleaned) > 10 and cleaned[10] else ""
                            current_tin = cleaned[11] if len(cleaned) > 11 and cleaned[11] else ""
                            current_foot_tag = cleaned[12] if len(cleaned) > 12 and cleaned[12] else ""
                            current_en_route = cleaned[13] if len(cleaned) > 13 and cleaned[13] else ""
                            current_dist = cleaned[14] if len(cleaned) > 14 and cleaned[14] else ""
                            current_sr = cleaned[16] if len(cleaned) > 16 and cleaned[16] else ""
                            current_os = cleaned[17] if len(cleaned) > 17 and cleaned[17] else ""
                        else:
                            # Update route properties if present on aspect row
                            if len(cleaned) > 1 and cleaned[1]: current_exit = cleaned[1]
                            if len(cleaned) > 2 and cleaned[2]: current_line = cleaned[2]
                            if len(cleaned) > 12 and cleaned[12]: current_foot_tag = cleaned[12]
                            if len(cleaned) > 13 and cleaned[13]: current_en_route = cleaned[13]
                            if len(cleaned) > 14 and cleaned[14]: current_dist = cleaned[14]

                        if not current_entry:
                            continue

                        aspect_entry = cleaned[5] if len(cleaned) > 5 and cleaned[5] else ""
                        aspect_exit = cleaned[6] if len(cleaned) > 6 and cleaned[6] else ""
                        foot_tag = cleaned[12] if len(cleaned) > 12 and cleaned[12] else current_foot_tag
                        en_route = cleaned[13] if len(cleaned) > 13 and cleaned[13] else (current_en_route if current_en_route else "-")
                        dist = cleaned[14] if len(cleaned) > 14 and cleaned[14] else current_dist
                        ma = cleaned[15] if len(cleaned) > 15 and cleaned[15] else "1"

                        section_type = "Absolute Block" if ("DIST" in current_sigtype.upper() or "ADV" in current_sigtype.upper()) else "Station Section"
                        is_calling_on = bool(re.search(r'calling', current_sigtype, re.IGNORECASE) or current_entry.upper().endswith('A'))
                        is_block = section_type == "Absolute Block"

                        tc_up_val = current_tc.replace('\n', ' ').strip() if current_tc else "-"
                        if is_calling_on and tc_up_val != "-" and "OCCUPIED" not in tc_up_val.upper():
                            tc_up_val = f"{tc_up_val} (Occupied)"

                        tins_free_val = "-"
                        if not is_calling_on and not is_block and current_tin:
                            raw_tin_tokens = re.split(r'[,;\s]+', current_tin.replace('\n', ' ').strip())
                            norm_tins = []
                            seen_tin = set()
                            for tok in raw_tin_tokens:
                                tok_clean = tok.strip().upper()
                                if not tok_clean or tok_clean == '-':
                                    continue
                                if re.match(r'^N\d+', tok_clean):
                                    tok_clean = f"N-{tok_clean[1:]}"
                                elif re.match(r'^TIN\d+', tok_clean):
                                    tok_clean = f"TIN-{tok_clean[3:]}"
                                if tok_clean not in seen_tin:
                                    seen_tin.add(tok_clean)
                                    norm_tins.append(tok_clean)
                            tins_free_val = ", ".join(norm_tins) if norm_tins else "-"
                        
                        exit_parts = [p.strip() for p in aspect_exit.split('/') if p.strip()] if '/' in aspect_exit else [aspect_exit]
                        for exp_exit in exit_parts:
                            calc_ma = derive_ma_from_exit(exp_exit)
                            tables["table1_control"].append({
                                "rowId": f"t1_toc_{len(tables['table1_control'])+1}",
                                "cells": {
                                    "sNo": str(t1_sno),
                                    "entrySignal": current_entry,
                                    "exitSignal": current_exit,
                                    "sectionType": section_type,
                                    "line": current_line,
                                    "signalType": current_sigtype,
                                    "aspectEntry": aspect_entry,
                                    "aspectExit": exp_exit,
                                    "pointsNormal": normalize_toc_points(current_pts_n),
                                    "pointsReverse": normalize_toc_points(current_pts_r),
                                    "trackCircuitUp": tc_up_val,
                                    "tinsFree": tins_free_val,
                                    "tinsOverlap": "-",
                                    "entryFootTag": foot_tag,
                                    "enRouteTags": en_route,
                                    "distanceMeters": dist,
                                    "movementAuthority": calc_ma,
                                    "authorizedSpeedOs": current_os
                                },
                                "cellMeta": {},
                                "sourceTrace": f"Extracted from Table of Control Page {page_idx+1}"
                            })
                            t1_sno += 1

                # Table 2: Block Section Details
                elif 'BLOCK' in header_row and ('SECTION' in header_row or 'LSS' in header_row):
                    for r in extracted[2:]:
                        cleaned = [str(c or '').replace('\n', ' ').strip() for c in r]
                        if not any(cleaned) or not cleaned[0] or cleaned[0] == '----':
                            continue
                        tables["table2_block_section"].append({
                            "rowId": f"t2_toc_{len(tables['table2_block_section'])+1}",
                            "cells": {
                                "lssSignal": cleaned[0],
                                "distanceMeters": "",
                                "blockSectionTin": cleaned[1] if len(cleaned) > 1 else "-",
                                "movementDirection": "UP" if "UP" in str(cleaned) else "Down",
                                "adjacentLineTins": cleaned[2] if len(cleaned) > 2 else "-",
                                "nextStationId": cleaned[3] if len(cleaned) > 3 else "",
                                "nextStationBorderRfid": cleaned[4] if len(cleaned) > 4 else "-",
                                "authorizedSpeed": "MPS",
                                "startDistAbsReset": cleaned[5] if len(cleaned) > 5 else "-",
                                "absLocationCorrection": cleaned[6] if len(cleaned) > 6 else "-",
                                "locoDirectionAfterAdj": cleaned[7] if len(cleaned) > 7 else "Nominal"
                            },
                            "cellMeta": {},
                            "sourceTrace": f"Extracted from Table of Control Page {page_idx+1}"
                        })

                # Table 4: Track Profile Table
                elif 'TURNOUT' in header_row and 'GRADIENT' in header_row and 'TSL' not in header_row:
                    for r in extracted[2:]:
                        cleaned = [str(c or '').replace('\n', ' ').strip() for c in r]
                        if not any(cleaned) or not cleaned[0]:
                            continue
                        sig_match = re.match(r'^(S|SH|C|GS)?\d{1,3}[A-Z]*$', cleaned[0])
                        if sig_match:
                            tables["table4_track_profile"].append({
                                "rowId": f"t4_toc_{len(tables['table4_track_profile'])+1}",
                                "cells": {
                                    "sNo": str(t4_sno),
                                    "entrySignal": cleaned[0],
                                    "exitSignal": cleaned[1] if len(cleaned) > 1 else "",
                                    "line": cleaned[2] if len(cleaned) > 2 else "",
                                    "turnoutSpeedKmph": cleaned[3] if len(cleaned) > 3 else "-",
                                    "turnoutStartDist": cleaned[4] if len(cleaned) > 4 else "-",
                                    "turnoutLength": cleaned[5] if len(cleaned) > 5 else "-",
                                    "psrTuples": cleaned[6] if len(cleaned) > 6 else "",
                                    "engineeringGradient": cleaned[7] if len(cleaned) > 7 else "",
                                    "averageGradient": cleaned[7] if len(cleaned) > 7 else "",
                                    "gradientLength": cleaned[8] if len(cleaned) > 8 else "",
                                    "lcDistance": cleaned[9] if len(cleaned) > 9 else "-",
                                    "lcId": "-",
                                    "lcManningType": "-",
                                    "lcClass": "-",
                                    "lcAutoWhistling": "-",
                                    "trackConditionType": "-",
                                    "trackConditionStart": "-",
                                    "trackConditionLength": "-"
                                },
                                "cellMeta": {},
                                "sourceTrace": f"Extracted from Table of Control Page {page_idx+1}"
                            })
                            t4_sno += 1

                # Table 7: TSL Track Profile (check before Table 6 because both contain TSL Entry)
                elif 'TSL' in header_row and ('TURNOUT' in header_row or 'GRADIENT' in header_row):
                    for r in extracted[2:]:
                        cleaned = [str(c or '').replace('\n', ' ').strip() for c in r]
                        if not any(cleaned) or not cleaned[0]:
                            continue
                        sig_match = re.match(r'^(S|SH|C|GS)?\d{1,3}[A-Z]*$', cleaned[0])
                        if sig_match:
                            tables["table7_tsl_track_profile"].append({
                                "rowId": f"t7_toc_{len(tables['table7_tsl_track_profile'])+1}",
                                "cells": {
                                    "sNo": str(t7_sno),
                                    "tslEntrySignal": cleaned[0],
                                    "tslExitSignal": cleaned[1] if len(cleaned) > 1 else cleaned[0],
                                    "turnoutSpeedKmph": cleaned[2] if len(cleaned) > 2 else "30",
                                    "turnoutStartDist": cleaned[3] if len(cleaned) > 3 else "0",
                                    "turnoutLength": cleaned[4] if len(cleaned) > 4 else "",
                                    "psrTuples": cleaned[5] if len(cleaned) > 5 else "",
                                    "engineeringGradient": cleaned[6] if len(cleaned) > 6 else "",
                                    "averageGradient": cleaned[6] if len(cleaned) > 6 else "",
                                    "gradientLength": cleaned[7] if len(cleaned) > 7 else "",
                                    "lcDistance": "-",
                                    "lcId": "-",
                                    "lcManningType": "-",
                                    "lcClass": "-",
                                    "lcAutoWhistling": "-",
                                    "trackConditionType": "-",
                                    "trackConditionStart": "-",
                                    "trackConditionLength": "-"
                                },
                                "cellMeta": {},
                                "sourceTrace": f"Extracted from Table of Control Page {page_idx+1}"
                            })
                            t7_sno += 1

                # Table 6: Temporary Single Line (TSL) Working Control Table
                elif 'TSL' in header_row and ('ENTRY' in header_row or 'STARTER' in header_row):
                    for r in extracted[2:]:
                        cleaned = [str(c or '').replace('\n', ' ').strip() for c in r]
                        if not any(cleaned) or not cleaned[0]:
                            continue
                        sig_match = re.match(r'^(S|SH|C|GS)?\d{1,3}[A-Z]*$', cleaned[0])
                        if sig_match:
                            tables["table6_tsl_control"].append({
                                "rowId": f"t6_toc_{len(tables['table6_tsl_control'])+1}",
                                "cells": {
                                    "tslEntrySignal": cleaned[0],
                                    "tslExitSignal": cleaned[1] if len(cleaned) > 1 else "",
                                    "signalType": cleaned[2] if len(cleaned) > 2 else "",
                                    "aspectEntry": cleaned[3] if len(cleaned) > 3 else "Red/Blank",
                                    "aspectExit": cleaned[4] if len(cleaned) > 4 else "Red",
                                    "requiredRouteCommand": cleaned[5] if len(cleaned) > 5 else "",
                                    "pointsNormal": normalize_toc_points(cleaned[6]) if (len(cleaned) > 6 and cleaned[6]) else "-",
                                    "pointsReverse": normalize_toc_points(cleaned[7]) if (len(cleaned) > 7 and cleaned[7]) else "-",
                                    "trackCircuitUp": cleaned[8] if len(cleaned) > 8 else "",
                                    "tinsFree": cleaned[9] if (len(cleaned) > 9 and cleaned[9]) else "-",
                                    "entryFootTag": cleaned[10] if len(cleaned) > 10 else "",
                                    "enRouteTags": cleaned[11] if (len(cleaned) > 11 and cleaned[11]) else "-",
                                    "distanceMeters": cleaned[12] if len(cleaned) > 12 else "",
                                    "movementAuthority": cleaned[13] if len(cleaned) > 13 else "1",
                                    "authorizedSpeedOs": cleaned[14] if len(cleaned) > 14 else "15"
                                },
                                "cellMeta": {},
                                "sourceTrace": f"Extracted from Table of Control Page {page_idx+1}"
                            })

    # If no vector tables found (e.g. scanned TOC), extract via OCR line clustering
    if len(tables["table1_control"]) == 0:
        for page_idx in range(len(doc)):
            page = doc[page_idx]
            pix = page.get_pixmap(dpi=200)
            img = Image.frombytes("RGB", [pix.width, pix.height], pix.samples)
            txt = ocr_image_string_primary(img)
            lines = [l.strip() for l in txt.split('\n') if l.strip()]
            for line in lines:
                cleaned = re.sub(r'^[|\[\(\{"\'\-_]+', '', line).strip()
                # Clean OCR artifacts where S is read as $ or 8 before digits
                cleaned_tokens = []
                for tok in cleaned.split():
                    if re.match(r'^[$8]\d{1,3}[A-Z]*$', tok):
                        cleaned_tokens.append(f"S{tok[1:]}")
                    else:
                        cleaned_tokens.append(tok)
                cleaned_line = " ".join(cleaned_tokens)

                m = re.match(r'^(\d{1,3})\s*[|/]?\s*([S|C|G|s|c|g]?\d{1,3}[A-Za-z0-9/_-]*)\s*[|/]?\s*([S|C|G|s|c|g]?\d{1,3}[A-Za-z0-9/_-]*|HOME)?\s*[|/]?\s*(MAIN|LOOP|BRANCH|\(MAIN\)|\(LOOP\))?', cleaned_line, re.IGNORECASE)
                if m:
                    sno = m.group(1)
                    entry = m.group(2).upper()
                    exit_sig = (m.group(3) or '').upper()
                    line_name = m.group(4) or 'MAIN'
                    if len(entry) <= 8 and not re.match(r'^(?:19\d\d|20\d\d|ALT|REF|SIP|TOC|DRG)', entry, re.IGNORECASE):
                        if not entry.startswith('S') and not entry.startswith('SH') and not entry.startswith('C') and not entry.startswith('GS'):
                            entry = f"S{entry}"
                        if exit_sig and not exit_sig.startswith('S') and not exit_sig.startswith('SH') and not exit_sig.startswith('C') and not exit_sig.startswith('GS') and exit_sig != 'HOME':
                            exit_sig = f"S{exit_sig}"
                        if not exit_sig:
                            if "D" in entry:
                                exit_sig = "HOME"
                            else:
                                exit_sig = "-"

                        # Extract RFID tags and distances from the text line
                        tag_matches = re.findall(r'R-?\d{2,4}[A-Z]?', line, re.IGNORECASE)
                        foot_tag = f"R-{tag_matches[0].upper().replace('R-', '').replace('R', '')}" if tag_matches else ""

                        dist_matches = [int(n) for n in re.findall(r'\b\d{3,5}\b', line) if 100 <= int(n) <= 6000]
                        dist_val = str(dist_matches[0]) if dist_matches else ("1000" if "D" in entry else "600")

                        if len(tag_matches) > 1:
                            en_tags = [f"R-{t.upper().replace('R-', '').replace('R', '')}" for t in tag_matches[1:]]
                            per_dist = int(dist_val) // len(en_tags)
                            en_route = ", ".join([f"({per_dist}, {t})" for t in en_tags])
                        else:
                            en_route = "-"

                        sec_type = "Absolute Block" if ("DIST" in entry or "ADV" in entry or "D" in entry) else "Station Section"
                        tables["table1_control"].append({
                            "rowId": f"t1_scanned_toc_{len(tables['table1_control'])+1}",
                            "cells": {
                                "sNo": str(t1_sno),
                                "entrySignal": entry,
                                "exitSignal": exit_sig if exit_sig else "HOME",
                                "sectionType": sec_type,
                                "line": line_name.strip('()'),
                                "signalType": "Home" if "HOME" in exit_sig else ("Starter" if "LOOP" in line_name else "Main"),
                                "aspectEntry": "Yellow",
                                "aspectExit": "Red" if exit_sig else "",
                                "pointsNormal": "-",
                                "pointsReverse": "-",
                                "trackCircuitUp": "",
                                "tinsFree": "-",
                                "tinsOverlap": "-",
                                "entryFootTag": foot_tag,
                                "enRouteTags": en_route,
                                "distanceMeters": dist_val,
                                "movementAuthority": "1",
                                "authorizedSpeedOs": "15"
                            },
                            "cellMeta": {},
                            "sourceTrace": f"Extracted from Scanned Table of Control Page {page_idx+1}"
                        })
                        t1_sno += 1

    return tables

def process_pdf(pdf_path, page_num=1):
    doc = pymupdf.open(pdf_path)
    page_idx = max(0, min(page_num - 1, len(doc) - 1))
    page = doc[page_idx]
    
    page_rect = page.rect
    page_w = page_rect.width
    page_h = page_rect.height

    # Check if this PDF is a Table of Control (TOC) companion sheet
    is_toc = is_toc_document(doc)
    toc_meta = extract_toc_metadata(doc) if is_toc else {}
    toc_tables = extract_toc_tables(doc) if is_toc else {}

    # Check raw drawings at rotation=0 first so already-landscape ink strips inside tall portrait MediaBoxes
    # (e.g. 834x173 drawing inside 842x4082 page) are NEVER falsely rotated 90 degrees.
    raw_drawings_0 = page.get_drawings()
    scanned_imgs_0 = page.get_images(full=True) if len(raw_drawings_0) < 30 else []
    scanned_full_pil = None
    if len(raw_drawings_0) < 30 and len(scanned_imgs_0) == 1 and not is_toc:
        try:
            _img_info = doc.extract_image(scanned_imgs_0[0][0])
            scanned_full_pil = Image.open(io.BytesIO(_img_info['image'])).convert('RGB')
        except Exception:
            scanned_full_pil = None
    raw_ink_portrait = False
    if raw_drawings_0:
        r0_w = max(d['rect'].x1 for d in raw_drawings_0) - min(d['rect'].x0 for d in raw_drawings_0)
        r0_h = max(d['rect'].y1 for d in raw_drawings_0) - min(d['rect'].y0 for d in raw_drawings_0)
        raw_ink_portrait = r0_h > max(r0_w, 1.0) * 1.3
    else:
        raw_ink_portrait = page_h > page_w * 1.3

    # Normalize portrait railway strips (e.g. 1134x4414) BEFORE extracting native words & drawings
    # so native words, vector drawings, and tiled OCR all share the upright landscape coordinate frame.
    is_rot = False
    best_rot = 0
    rot_page_rect = page_rect
    if not is_toc and raw_ink_portrait:
        best_score = -1
        rot_scores = []
        if scanned_full_pil is not None:
            thumb_sc = min(1.0, 2000.0 / max(scanned_full_pil.width, scanned_full_pil.height, 1))
            thumb_base = scanned_full_pil.resize(
                (max(64, int(scanned_full_pil.width * thumb_sc)), max(64, int(scanned_full_pil.height * thumb_sc))),
                Image.Resampling.BILINEAR,
            )
            for rot in (270, 90, 0):
                if rot == 270:
                    cand_im = thumb_base.transpose(Image.Transpose.ROTATE_90)
                elif rot == 90:
                    cand_im = thumb_base.transpose(Image.Transpose.ROTATE_270)
                else:
                    cand_im = thumb_base
                img = cand_im.crop((0, int(cand_im.height * 0.15), cand_im.width, int(cand_im.height * 0.85)))
                ocr_d = ocr_image_data_primary(img, tess_cfg='--psm 11', allow_tess=(_rapid_ocr is None))
                score = 0
                words_up = []
                for wi, wtxt in enumerate(ocr_d['text']):
                    w_clean = wtxt.strip().upper()
                    w_conf = int(ocr_d['conf'][wi])
                    if not w_clean or w_conf < 45:
                        continue
                    if re.match(r'^[A-Z]{3,}$', w_clean):
                        score += 3 if w_conf >= 65 else 1
                    words_up.append(w_clean)
                joined_up = ' '.join(words_up)
                for kw in ['STATION', 'SIGNAL', 'RFID', 'NOMINAL', 'REVERSE', 'MAIN', 'LOOP', 'LINE', 'BUILDING', 'COLLISION', 'AVOIDANCE', 'SYSTEM', 'COMMUNICATIONS', 'KAVACH', 'GATE', 'CROSSING', 'TURNOUT', 'TRACK', 'BERTH', 'PLATFORM', 'UP', 'DOWN', 'TIN']:
                    if kw in joined_up:
                        score += 18
                score += len(re.findall(r'R-?\d{2,4}', joined_up)) * 5
                score += len(re.findall(r'\b(?:S|SH|ID|D)\d{1,3}[A-Z]?\b', joined_up)) * 4
                score += len(re.findall(r'\bN-?\d{1,3}\b', joined_up)) * 3
                if score > best_score:
                    best_score = score
                    best_rot = rot
                if best_score >= 45:
                    break
            if best_rot == 270:
                scanned_full_pil = scanned_full_pil.transpose(Image.Transpose.ROTATE_90)
            elif best_rot == 90:
                scanned_full_pil = scanned_full_pil.transpose(Image.Transpose.ROTATE_270)
        else:
            for rot in (270, 90, 0):
                page.set_rotation(rot)
                r_rect = page.rect
                # Crop central 60% panoramic band at crisp resolution
                test_clip = pymupdf.Rect(r_rect.width * 0.2, 0.0, r_rect.width * 0.8, r_rect.height)
                test_clip.normalize()
                test_clip.intersect(r_rect)
                if test_clip.is_empty or test_clip.width < 2.0 or test_clip.height < 2.0:
                    continue
                preview_scale = min(1.8, 2200.0 / max(test_clip.width, test_clip.height, 1.0))
                pix = page.get_pixmap(clip=test_clip, matrix=pymupdf.Matrix(preview_scale, preview_scale))
                if pix.width < 8 or pix.height < 8 or len(pix.samples) == 0:
                    continue
                img = Image.frombytes("RGB", [pix.width, pix.height], pix.samples)
                ocr_d = ocr_image_data_primary(img, tess_cfg='--psm 11', allow_tess=(_rapid_ocr is None))
                score = 0
                words_up = []
                for wi, wtxt in enumerate(ocr_d['text']):
                    w_clean = wtxt.strip().upper()
                    w_conf = int(ocr_d['conf'][wi])
                    if not w_clean or w_conf < 45:
                        continue
                    if re.match(r'^[A-Z]{3,}$', w_clean):
                        score += 3 if w_conf >= 65 else 1
                    words_up.append(w_clean)
                joined_up = ' '.join(words_up)
                for kw in ['STATION', 'SIGNAL', 'RFID', 'NOMINAL', 'REVERSE', 'MAIN', 'LOOP', 'LINE', 'BUILDING', 'COLLISION', 'AVOIDANCE', 'SYSTEM', 'COMMUNICATIONS', 'KAVACH', 'GATE', 'CROSSING', 'TURNOUT', 'TRACK', 'BERTH', 'PLATFORM', 'UP', 'DOWN', 'TIN']:
                    if kw in joined_up:
                        score += 18
                score += len(re.findall(r'R-?\d{2,4}', joined_up)) * 5
                score += len(re.findall(r'\b(?:S|SH|ID|D)\d{1,3}[A-Z]?\b', joined_up)) * 4
                score += len(re.findall(r'\bN-?\d{1,3}\b', joined_up)) * 3
                if score > best_score:
                    best_score = score
                    best_rot = rot
        page.set_rotation(best_rot)
        rot_page_rect = page.rect
        page_rect = rot_page_rect
        page_w = page_rect.width
        page_h = page_rect.height
        is_rot = best_rot in (90, 270)

    # Check for native vector drawings; PyMuPDF get_drawings() uses unrotated 0-deg coords even after set_rotation()
    raw_drawings = raw_drawings_0 if best_rot == 0 else page.get_drawings()
    if is_rot and raw_drawings:
        rot_mat = page.rotation_matrix
        drawings = []
        for d in raw_drawings:
            nd = dict(d)
            nd['rect'] = d['rect'] * rot_mat
            new_items = []
            for it in (d.get('items') or []):
                kind = it[0]
                if kind in ('l', 'c'):
                    new_items.append((kind, *[p * rot_mat if hasattr(p, 'x') and hasattr(p, 'y') else p for p in it[1:]]))
                elif kind == 're' and hasattr(it[1], 'x0'):
                    new_items.append((kind, it[1] * rot_mat))
                else:
                    new_items.append(it)
            nd['items'] = new_items
            drawings.append(nd)
    else:
        drawings = raw_drawings
    vector_path_count = len(drawings)

    if drawings:
        ink_x0 = min(d['rect'].x0 for d in drawings)
        ink_y0 = min(d['rect'].y0 for d in drawings)
        ink_x1 = max(d['rect'].x1 for d in drawings)
        ink_y1 = max(d['rect'].y1 for d in drawings)
    else:
        ink_x0, ink_y0, ink_x1, ink_y1 = 0.0, 0.0, page_w, page_h

    # Small padding around ink bounds, clamped and verified non-empty
    pad_x = max(5.0, (ink_x1 - ink_x0) * 0.01)
    pad_y = max(5.0, (ink_y1 - ink_y0) * 0.01)
    clip_rect = pymupdf.Rect(
        max(0.0, ink_x0 - pad_x),
        max(0.0, ink_y0 - pad_y),
        min(page_w, ink_x1 + pad_x),
        min(page_h, ink_y1 + pad_y)
    )
    clip_rect.normalize()
    clip_rect.intersect(page_rect)
    if clip_rect.is_empty or clip_rect.width < 2.0 or clip_rect.height < 2.0:
        clip_rect = pymupdf.Rect(0.0, 0.0, page_w, page_h)

    clip_w = clip_rect.width
    clip_h = clip_rect.height

    # Check native text
    native_words = page.get_text("words")
    non_trivial_native = [w for w in native_words if len(w[4].strip()) > 1]
    
    text_annotations = []
    entities = []
    seq = 1
    seen_ocr_pts = []

    if native_words:
        for w in native_words:
            word = w[4].strip()
            if not word:
                continue
            x_pt = round((w[0] + w[2]) / 2, 2)
            y_pt = round(page_h - (w[1] + w[3]) / 2, 2) # Y-up
            h_pt = round(abs(w[3] - w[1]), 2)
            tid = f"pdf_txt_{seq}"
            text_annotations.append({
                "id": tid,
                "text": word,
                "x": x_pt,
                "y": y_pt,
                "height": max(1.0, h_pt),
                "layer": "PDF_TEXT"
            })
            entities.append({
                "id": tid,
                "type": "TEXT",
                "layer": "PDF_TEXT",
                "color": "#0f172a",
                "center": {"x": x_pt, "y": y_pt},
                "text": word,
                "height": max(1.0, h_pt)
            })
            seen_ocr_pts.append((x_pt, y_pt, clean_ocr_token(word) or word))
            seq += 1

    # Hybrid CAD PDFs (native font RFIDs/notes + SHX-outlined signal/point/TC labels) must also run high-DPI tiled OCR.
    native_tokens = [w[4].strip().upper() for w in native_words]
    native_has_rfids = sum(1 for t in native_tokens if re.match(r'^R[-–]?\d{2,}(?:[-/]?[A-Z0-9]+)?$', t)) >= 5
    native_has_points = sum(1 for t in native_tokens if re.match(r'^(?:P[-]?\d+[A-Z]?|PT[-]?\d+[A-Z]?)$', t)) >= 2
    native_has_tcs = sum(1 for t in native_tokens if re.match(r'^(?:\d+[A-Z]{0,2}T|C\d+T|\d+AC)$', t)) >= 2
    native_has_sigs = sum(1 for t in native_tokens if re.match(r'^(?:S|SH|ID|D)\d+[A-Z]?$', t)) >= 4
    needs_tiled_ocr = len(non_trivial_native) < 30 or (vector_path_count > 100 and not (native_has_points and native_has_tcs and native_has_sigs))

    # Estimate active ink scale and stroke glyph height for dimensionless circle & OCR resolution thresholds
    min_ink_dim = min(max(10.0, ink_x1 - ink_x0), max(10.0, ink_y1 - ink_y0))
    dyn_min_rad = max(0.35, min(1.15, min_ink_dim * 0.0022))
    glyph_stroke_hs = []
    if drawings:
        for d_g in drawings:
            dr = d_g['rect']
            dw_g, dh_g = dr.width, dr.height
            min_g_h = max(0.18, min_ink_dim * 0.0012)
            if min_g_h <= dh_g <= max(14.0, min_ink_dim * 0.04) and max(0.14, min_ink_dim * 0.0009) <= dw_g <= max(14.0, min_ink_dim * 0.04):
                glyph_stroke_hs.append(dh_g)
    est_glyph_h = sorted(glyph_stroke_hs)[int(len(glyph_stroke_hs) * 0.65)] if len(glyph_stroke_hs) >= 12 else max(1.6, min_ink_dim * 0.011)

    if needs_tiled_ocr:
        # Build OCR tile list scaled dynamically by measured glyph height (~22-26px target height)
        ocr_tiles = []
        if clip_h < 350 or clip_w > clip_h * 2.2:
            if vector_path_count < 30:
                num_tiles = max(4, min(6, int(round(clip_w / max(clip_h * 0.90, 120.0)))))
            else:
                num_tiles = max(5, min(10, int(round(clip_w / max(clip_h * 0.65, 100.0)))))
            tile_w = clip_w / num_tiles
            overlap = tile_w * (0.08 if vector_path_count < 30 else 0.14)
            if vector_path_count < 30:
                # Pure scanned bitmap: keep tile height ~2200px to avoid excessive multi-MP OCR latency
                target_scale = min(2.5, min(3200.0 / max(tile_w, 1.0), 2300.0 / max(clip_h, 1.0)))
            else:
                glyph_zoom = 26.0 / max(est_glyph_h, 1.0)
                max_strip_zoom = 16.0 if clip_h < 250 else 10.5
                target_scale = min(max_strip_zoom, min(4000.0 / max(tile_w, 1.0), max(3.6, glyph_zoom, 2400.0 / max(clip_h, 1.0))))
            for ti in range(num_tiles):
                tx0 = max(clip_rect.x0, clip_rect.x0 + ti * tile_w - (overlap if ti > 0 else 0.0))
                tx1 = min(clip_rect.x1, clip_rect.x0 + (ti + 1) * tile_w + (overlap if ti < num_tiles - 1 else 0.0))
                t_rect = pymupdf.Rect(tx0, clip_rect.y0, tx1, clip_rect.y1)
                ocr_tiles.append((t_rect, target_scale, '--psm 11'))
        else:
            glyph_zoom = 22.0 / max(est_glyph_h, 1.2) if vector_path_count >= 30 else 2.5
            target_scale = min(9.5, max(2.5, glyph_zoom), 4000.0 / max(clip_w, clip_h, 1.0))
            ocr_tiles.append((clip_rect, target_scale, ''))

        seen_ocr_pts = seen_ocr_pts if 'seen_ocr_pts' in locals() else []
        rendered_tiles = []
        for tile_rect, tile_scale, tess_cfg in ocr_tiles:
            if tile_rect is None:
                t_x0, t_y0 = 0.0, 0.0
                t_w, t_h = rot_page_rect.width, rot_page_rect.height
                t_x1, t_y1 = t_w, t_h
            else:
                tile_rect.normalize()
                tile_rect.intersect(page_rect)
                if tile_rect.is_empty or tile_rect.width < 2.0 or tile_rect.height < 2.0:
                    continue
                t_x0, t_y0, t_x1, t_y1 = tile_rect.x0, tile_rect.y0, tile_rect.x1, tile_rect.y1
                t_w, t_h = max(1.0, tile_rect.width), max(1.0, tile_rect.height)

            if scanned_full_pil is not None:
                sx_f = scanned_full_pil.width / max(page_w, 1.0)
                sy_f = scanned_full_pil.height / max(page_h, 1.0)
                img = scanned_full_pil.crop((max(0, int(t_x0 * sx_f)), max(0, int(t_y0 * sy_f)), min(scanned_full_pil.width, int(math.ceil(t_x1 * sx_f))), min(scanned_full_pil.height, int(math.ceil(t_y1 * sy_f)))))
                tw_tgt = int(round(t_w * tile_scale))
                th_tgt = int(round(t_h * tile_scale))
                if img.width > tw_tgt * 1.35 and tw_tgt >= 32 and th_tgt >= 32:
                    img = img.resize((tw_tgt, th_tgt), Image.Resampling.BILINEAR)
            else:
                if tile_rect is None:
                    pix = page.get_pixmap(matrix=pymupdf.Matrix(tile_scale, tile_scale))
                else:
                    pix = page.get_pixmap(clip=tile_rect, matrix=pymupdf.Matrix(tile_scale, tile_scale))
                if pix.width < 8 or pix.height < 8 or len(pix.samples) == 0:
                    continue
                img = Image.frombytes("RGB", [pix.width, pix.height], pix.samples)
            if img.width < 8 or img.height < 8:
                continue
            rendered_tiles.append((img, t_x0, t_y0, img.width / t_w, img.height / t_h, tess_cfg))

        if rendered_tiles:
            workers = max(1, min(_OCR_WORKERS, len(rendered_tiles)))
            if workers > 1:
                with ThreadPoolExecutor(max_workers=workers) as ex:
                    tile_ocr_results = list(ex.map(lambda item: ocr_image_data_primary(item[0], tess_cfg=item[5]), rendered_tiles))
            else:
                tile_ocr_results = [ocr_image_data_primary(rendered_tiles[0][0], tess_cfg=rendered_tiles[0][5])]
        else:
            tile_ocr_results = []

        for (img, t_x0, t_y0, scale_x, scale_y, _tess_cfg), ocr_data in zip(rendered_tiles, tile_ocr_results):
            n_items = len(ocr_data['text'])

            for i in range(n_items):
                raw_word = ocr_data['text'][i].strip()
                conf = int(ocr_data['conf'][i])
                if not raw_word:
                    continue

                clean_word = clean_ocr_token(raw_word)
                if not clean_word:
                    continue

                px, py, pw, ph = ocr_data['left'][i], ocr_data['top'][i], ocr_data['width'][i], ocr_data['height'][i]

                pt_x = t_x0 + (px + pw / 2) / scale_x
                pt_y = page_h - (t_y0 + (py + ph / 2) / scale_y)
                pt_h = ph / scale_y

                # Strict noise filter: reject low-confidence tokens and tiny 1-2 digit specks
                if conf < 20:
                    continue
                norm_digit_h = max(1.0, min_ink_dim * 0.007)
                if re.match(r'^\d{1,2}$', clean_word) and conf < (32 if pt_h >= norm_digit_h else 48):
                    continue
                if re.match(r'^(?:C\d|\d+A)$', clean_word, re.IGNORECASE) and conf < 45:
                    continue

                # Skip redundant/corrupted OCR RFID tokens when native font already encodes RFIDs nearby
                is_ocr_rfid = bool(re.match(r'^R[-–]?\d{2,}(?:[-/]?[A-Z0-9]+)?$', clean_word, re.IGNORECASE))
                if is_ocr_rfid and native_has_rfids:
                    if any(
                        re.match(r'^R[-–]?\d+', st, re.IGNORECASE)
                        and abs(sx - pt_x) < 18.0
                        and abs(sy - pt_y) < 18.0
                        for (sx, sy, st) in seen_ocr_pts
                    ):
                        continue

                # Deduplicate words across overlapping horizontal tiles
                dedup_tol = min(6.0, max(1.8, min_ink_dim * 0.015))
                dup = False
                for (sx, sy, st) in seen_ocr_pts:
                    if st == clean_word and abs(sx - pt_x) < dedup_tol and abs(sy - pt_y) < dedup_tol:
                        dup = True
                        break
                if dup:
                    continue
                seen_ocr_pts.append((pt_x, pt_y, clean_word))

                tid = f"ocr_txt_{seq}"
                text_annotations.append({
                    "id": tid,
                    "text": clean_word,
                    "x": round(pt_x, 2),
                    "y": round(pt_y, 2),
                    "height": max(1.0, round(pt_h, 2)),
                    "layer": "OCR_TEXT",
                    "confidence": conf
                })
                entities.append({
                    "id": tid,
                    "type": "TEXT",
                    "layer": "OCR_TEXT",
                    "color": "#0f172a",
                    "center": {"x": round(pt_x, 2), "y": round(pt_y, 2)},
                    "text": clean_word,
                    "height": max(1.0, round(pt_h, 2))
                })
                seq += 1

    # Extract vector geometry entities from drawings if present
    circles = []
    lines = []
    dash_frags = []
    arc_dash_frags = []
    micro_frags = []

    # Pre-detect solid black blanked lamp circles drawn as vertical stacks of dark horizontal 'fs'/'f' fill strips
    # (e.g. blanked Green chambers on 59, 2119(2), 2107 in GT_BT.pdf) so their fill scanlines NEVER emit fake Green LINEs.
    fill_strips = []
    for d_idx, d in enumerate(drawings):
        fill_col = d.get('fill')
        draw_type = str(d.get('type') or '')
        is_df = bool(
            draw_type in ('f', 'fs')
            and fill_col is not None
            and (sum(fill_col[:3]) / max(1, len(fill_col[:3]))) < 0.45
            and float(d.get('fill_opacity') or 1.0) > 0.4
        )
        if not is_df:
            continue
        r = d.get('rect')
        if not r:
            continue
        rw, rh = r.width, r.height
        if 1.0 <= rw <= 28.0 and 0.0 <= rh <= 2.4:
            fill_strips.append((r.x0, page_h - r.y1, r.x1, page_h - r.y0, (r.x0 + r.x1) * 0.5, page_h - (r.y0 + r.y1) * 0.5, rw, rh, d_idx))

    blanked_fill_boxes = []
    if len(fill_strips) >= 6:
        used_fs = [False] * len(fill_strips)
        for fi in range(len(fill_strips)):
            if used_fs[fi]:
                continue
            used_fs[fi] = True
            q_fs = [fill_strips[fi]]
            stack = [fill_strips[fi]]
            while q_fs:
                cur = q_fs.pop(0)
                for fj in range(len(fill_strips)):
                    if used_fs[fj]:
                        continue
                    nxt = fill_strips[fj]
                    if abs(nxt[4] - cur[4]) <= 2.8:
                        v_gap = max(0.0, cur[1] - nxt[3], nxt[1] - cur[3])
                        if v_gap <= 1.25:
                            used_fs[fj] = True
                            q_fs.append(nxt)
                            stack.append(nxt)
            if len(stack) >= 6:
                bx0 = min(s[0] for s in stack)
                by0 = min(s[1] for s in stack)
                bx1 = max(s[2] for s in stack)
                by1 = max(s[3] for s in stack)
                bw, bh = bx1 - bx0, by1 - by0
                if 3.2 <= bw <= 28.0 and 3.2 <= bh <= 28.0 and 0.72 <= (bw / max(bh, 0.01)) <= 1.38:
                    cx_b = (bx0 + bx1) * 0.5
                    cy_b = (by0 + by1) * 0.5
                    r_b = (bw + bh) * 0.25
                    blanked_fill_boxes.append((bx0 - 0.6, by0 - 0.6, bx1 + 0.6, by1 + 0.6, cx_b, cy_b, r_b))
                    cid = f"circle_{len(circles)+1}"
                    circles.append({
                        "id": cid, "x": round(cx_b, 2), "y": round(cy_b, 2), "r": round(r_b, 2),
                        "layer": "PDF_VECTOR", "color": "#0f172a", "blockSource": "SOLID_FILL_LAMP",
                    })
                    entities.append({
                        "id": cid, "type": "CIRCLE", "layer": "PDF_VECTOR", "color": "#0f172a",
                        "center": {"x": round(cx_b, 2), "y": round(cy_b, 2)}, "radius": round(r_b, 2),
                        "blockSource": "SOLID_FILL_LAMP",
                    })

    def in_blanked_fill_box(px0, py0, px1, py1):
        mx, my = (px0 + px1) * 0.5, (py0 + py1) * 0.5
        return any(bx0 <= mx <= bx1 and by0 <= my <= by1 for (bx0, by0, bx1, by1, _, _, _) in blanked_fill_boxes)

    def expand_draw_items(raw_items):
        expanded = []
        for it in raw_items:
            op = it[0]
            if op in ('l', 'c'):
                expanded.append(it)
            elif op == 're' and len(it) >= 2:
                rr = it[1]
                rw = abs(rr.x1 - rr.x0)
                rh = abs(rr.y1 - rr.y0)
                if rw <= 0.25 and rh >= 0.25:
                    mx = (rr.x0 + rr.x1) * 0.5
                    expanded.append(('l', pymupdf.Point(mx, rr.y0), pymupdf.Point(mx, rr.y1)))
                elif rh <= 0.25 and rw >= 0.25:
                    my = (rr.y0 + rr.y1) * 0.5
                    expanded.append(('l', pymupdf.Point(rr.x0, my), pymupdf.Point(rr.x1, my)))
                elif rw > 0.25 and rh > 0.25:
                    p00 = pymupdf.Point(rr.x0, rr.y0)
                    p10 = pymupdf.Point(rr.x1, rr.y0)
                    p11 = pymupdf.Point(rr.x1, rr.y1)
                    p01 = pymupdf.Point(rr.x0, rr.y1)
                    expanded.extend([('l', p00, p10), ('l', p10, p11), ('l', p11, p01), ('l', p01, p00)])
            elif op == 'qu' and len(it) >= 2:
                q = it[1]
                pts_q = [q.ul, q.ur, q.lr, q.ll]
                xs_q = [p.x for p in pts_q]
                ys_q = [p.y for p in pts_q]
                qw = max(xs_q) - min(xs_q)
                qh = max(ys_q) - min(ys_q)
                d_diag1 = ((pts_q[0].x - pts_q[2].x) ** 2 + (pts_q[0].y - pts_q[2].y) ** 2) ** 0.5
                e01 = ((pts_q[0].x - pts_q[1].x) ** 2 + (pts_q[0].y - pts_q[1].y) ** 2) ** 0.5
                e12 = ((pts_q[1].x - pts_q[2].x) ** 2 + (pts_q[1].y - pts_q[2].y) ** 2) ** 0.5
                # Thin quad stroke (e.g. rotated micro-stroke in Chitgidda) -> single centerline
                if min(e01, e12) <= 0.25 and max(e01, e12) >= 0.25:
                    if e01 <= e12:
                        m1 = pymupdf.Point((pts_q[0].x + pts_q[1].x) * 0.5, (pts_q[0].y + pts_q[1].y) * 0.5)
                        m2 = pymupdf.Point((pts_q[3].x + pts_q[2].x) * 0.5, (pts_q[3].y + pts_q[2].y) * 0.5)
                    else:
                        m1 = pymupdf.Point((pts_q[1].x + pts_q[2].x) * 0.5, (pts_q[1].y + pts_q[2].y) * 0.5)
                        m2 = pymupdf.Point((pts_q[0].x + pts_q[3].x) * 0.5, (pts_q[0].y + pts_q[3].y) * 0.5)
                    expanded.append(('l', m1, m2))
                elif qw >= 0.25 or qh >= 0.25 or d_diag1 >= 0.25:
                    expanded.extend([
                        ('l', pts_q[0], pts_q[1]),
                        ('l', pts_q[1], pts_q[2]),
                        ('l', pts_q[2], pts_q[3]),
                        ('l', pts_q[3], pts_q[0]),
                    ])
        return expanded

    for d in drawings:
        r = d.get('rect')
        raw_items = d.get('items') or []
        items = expand_draw_items(raw_items)
        color = '#0f172a'
        if d.get('color'):
            c = d['color']
            color = f"#{int(c[0]*255):02x}{int(c[1]*255):02x}{int(c[2]*255):02x}"
        fill_col = d.get('fill')
        draw_type = str(d.get('type') or '')
        is_dark_fill = bool(
            fill_col is not None
            and (sum(fill_col[:3]) / max(1, len(fill_col[:3]))) < 0.45
            and float(d.get('fill_opacity') or 1.0) > 0.4
        )
        
        w = r.width
        h = r.height
        cx = (r.x0 + r.x1) / 2
        cy = page_h - (r.y0 + r.y1) / 2
        rad = (w + h) / 4

        has_curves = any(it[0] == 'c' for it in items)
        curve_items = [it for it in items if it[0] == 'c']
        line_items = [it for it in items if it[0] == 'l']

        # Detect 90-degree Shunt Quarter-Dome sectors so curved sector wedges are NEVER misclassified as full circles.
        has_two_ortho_legs = False
        if len(line_items) >= 2 and max(w, h) > 0.5:
            min_leg = max(w, h) * 0.55
            horiz_leg = any(
                abs(it[2].y - it[1].y) <= max(w, h) * 0.22 and abs(it[2].x - it[1].x) >= min_leg
                for it in line_items
            )
            vert_leg = any(
                abs(it[2].x - it[1].x) <= max(w, h) * 0.22 and abs(it[2].y - it[1].y) >= min_leg
                for it in line_items
            )
            has_two_ortho_legs = horiz_leg and vert_leg

        curve_quads_hit = 0
        if curve_items:
            q_set = set()
            eps_q = max(w, h) * 0.08
            for it in curve_items:
                for pt in it[1:]:
                    if hasattr(pt, 'x') and hasattr(pt, 'y'):
                        px, py = pt.x, page_h - pt.y
                        if abs(px - cx) > eps_q and abs(py - cy) > eps_q:
                            q_set.add((1 if px > cx else -1, 1 if py > cy else -1))
            curve_quads_hit = len(q_set)

        is_quarter_dome = (
            1.2 <= max(w, h) <= 45.0
            and min(w, h) >= max(w, h) * 0.62
            and (
                (has_two_ortho_legs and (has_curves or len(line_items) >= 2))
                or (has_curves and 1 <= len(curve_items) <= 2 and curve_quads_hit <= 2 and len(line_items) >= 1)
            )
        )

        aspect_ratio = min(w, h) / max(w, h, 1e-4)
        poly_quads = set()
        if 6 <= len(line_items) <= 64 and not has_two_ortho_legs and not has_curves and dyn_min_rad <= rad <= 40.0 and aspect_ratio >= 0.85:
            eps_pq = max(w, h) * 0.08
            for it in line_items:
                p = it[1]
                px, py = p.x, page_h - p.y
                if abs(px - cx) > eps_pq and abs(py - cy) > eps_pq:
                    poly_quads.add((1 if px > cx else -1, 1 if py > cy else -1))

        is_poly_circle = False
        if len(poly_quads) >= 4 and len(line_items) >= 6:
            seg_lens = [
                ((it[2].x - it[1].x) ** 2 + (it[2].y - it[1].y) ** 2) ** 0.5
                for it in line_items
            ]
            min_seg = min(seg_lens) if seg_lens else 0.0
            max_seg = max(seg_lens) if seg_lens else 0.0
            if len(line_items) <= 12 and min_seg > 0.0 and max_seg / min_seg <= 2.6:
                is_poly_circle = True
            elif len(line_items) > 12:
                # AutoCAD PDFs often export CIRCLE entities as 16..64-segment closed polyline rings
                radial_ok = 0
                for it in line_items:
                    p = it[1]
                    d_rad = ((p.x - cx) ** 2 + ((page_h - p.y) - cy) ** 2) ** 0.5
                    if 0.78 * rad <= d_rad <= 1.22 * rad:
                        radial_ok += 1
                if radial_ok >= len(line_items) * 0.88:
                    is_poly_circle = True

        if is_quarter_dome:
            qd_pts = []
            for it in items:
                if it[0] == 'l':
                    p1, p2 = it[1], it[2]
                    if not qd_pts:
                        qd_pts.append({"x": round(p1.x, 2), "y": round(page_h - p1.y, 2)})
                    qd_pts.append({"x": round(p2.x, 2), "y": round(page_h - p2.y, 2)})
                elif it[0] == 'c' and len(it) >= 5:
                    p0, p1, p2, p3 = it[1], it[2], it[3], it[4]
                    if not qd_pts:
                        qd_pts.append({"x": round(p0.x, 2), "y": round(page_h - p0.y, 2)})
                    for t_step in (0.5, 1.0):
                        u = 1.0 - t_step
                        bx = (u**3)*p0.x + 3*(u**2)*t_step*p1.x + 3*u*(t_step**2)*p2.x + (t_step**3)*p3.x
                        by = (u**3)*p0.y + 3*(u**2)*t_step*p1.y + 3*u*(t_step**2)*p2.y + (t_step**3)*p3.y
                        qd_pts.append({"x": round(bx, 2), "y": round(page_h - by, 2)})
            if len(qd_pts) >= 3:
                pid = f"qd_{len(entities)+1}"
                entities.append({
                    "id": pid,
                    "type": "LWPOLYLINE",
                    "layer": "PDF_VECTOR",
                    "color": color,
                    "blockSource": "PDF_QUARTER_DOME",
                    "points": qd_pts[:8]
                })
        elif (
            dyn_min_rad <= rad <= 40.0
            and aspect_ratio >= 0.80
            and abs(w - h) < max(0.45, rad * 0.36)
            and ((has_curves and curve_quads_hit >= 3) or (has_curves and not curve_items) or is_poly_circle)
        ):
            cid = f"circle_{len(circles)+1}"
            blk_src = "SOLID_FILL_LAMP" if is_dark_fill else None
            c_rec = {
                "id": cid,
                "x": round(cx, 2),
                "y": round(cy, 2),
                "r": round(rad, 2),
                "layer": "PDF_VECTOR",
                "color": color,
            }
            e_rec = {
                "id": cid,
                "type": "CIRCLE",
                "layer": "PDF_VECTOR",
                "color": color,
                "center": {"x": round(cx, 2), "y": round(cy, 2)},
                "radius": round(rad, 2),
            }
            if blk_src:
                c_rec["blockSource"] = blk_src
                e_rec["blockSource"] = blk_src
            circles.append(c_rec)
            entities.append(e_rec)
            if draw_type == 'f' and is_dark_fill:
                continue
        else:
            # Split compound curve+line paths (e.g. lamp circle grouped with external JRI '<' / '/' or stem)
            extracted_sub_circle = False
            if curve_items and not is_quarter_dome:
                c_pts = []
                for it in curve_items:
                    for pt in it[1:]:
                        if hasattr(pt, 'x') and hasattr(pt, 'y'):
                            c_pts.append((pt.x, page_h - pt.y))
                if len(c_pts) >= 4:
                    # Group curve endpoints into connected components in case multiple heads are in one path
                    used_cp = [False] * len(curve_items)
                    for ci_s in range(len(curve_items)):
                        if used_cp[ci_s]:
                            continue
                        used_cp[ci_s] = True
                        comp_c = [curve_items[ci_s]]
                        q_c = [curve_items[ci_s]]
                        while q_c:
                            cur_it = q_c.pop(0)
                            cur_pts = [(p.x, p.y) for p in cur_it[1:] if hasattr(p, 'x')]
                            for cj_s in range(len(curve_items)):
                                if used_cp[cj_s]:
                                    continue
                                nxt_pts = [(p.x, p.y) for p in curve_items[cj_s][1:] if hasattr(p, 'x')]
                                if any(((ax - bx) ** 2 + (ay - by) ** 2) <= 0.36 for ax, ay in cur_pts for bx, by in nxt_pts):
                                    used_cp[cj_s] = True
                                    comp_c.append(curve_items[cj_s])
                                    q_c.append(curve_items[cj_s])
                        sub_pts = [(pt.x, page_h - pt.y) for it_c in comp_c for pt in it_c[1:] if hasattr(pt, 'x')]
                        if len(sub_pts) < 4:
                            continue
                        sx0, sx1 = min(p[0] for p in sub_pts), max(p[0] for p in sub_pts)
                        sy0, sy1 = min(p[1] for p in sub_pts), max(p[1] for p in sub_pts)
                        sw, sh = sx1 - sx0, sy1 - sy0
                        s_rad = (sw + sh) / 4.0
                        s_ar = min(sw, sh) / max(sw, sh, 1e-4)
                        scx, scy = (sx0 + sx1) * 0.5, (sy0 + sy1) * 0.5
                        sq_hit = len({(1 if px > scx else -1, 1 if py > scy else -1) for px, py in sub_pts if abs(px - scx) > sw * 0.08 and abs(py - scy) > sh * 0.08})
                        if dyn_min_rad <= s_rad <= 40.0 and s_ar >= 0.78 and abs(sw - sh) < max(0.45, s_rad * 0.36) and sq_hit >= 3:
                            cid = f"circle_{len(circles)+1}"
                            c_rec = {"id": cid, "x": round(scx, 2), "y": round(scy, 2), "r": round(s_rad, 2), "layer": "PDF_VECTOR", "color": color}
                            e_rec = {"id": cid, "type": "CIRCLE", "layer": "PDF_VECTOR", "color": color, "center": {"x": round(scx, 2), "y": round(scy, 2)}, "radius": round(s_rad, 2)}
                            if is_dark_fill:
                                c_rec["blockSource"] = "SOLID_FILL_LAMP"
                                e_rec["blockSource"] = "SOLID_FILL_LAMP"
                            circles.append(c_rec)
                            entities.append(e_rec)
                            extracted_sub_circle = True
            if draw_type == 'f' and is_dark_fill and extracted_sub_circle:
                continue
            # Do not emit solid-fill polygon scanlines as LINE aspect strokes unless ultra-thin micro-stroke
            if draw_type == 'f' and is_dark_fill and min(w, h) > 0.45:
                if not has_curves and 2 <= len(line_items) <= 6 and 1.5 <= max(w, h) <= 28.0 and 1.2 <= min(w, h) <= 28.0:
                    tri_pts = []
                    for it in line_items:
                        for raw_pt in (it[1], it[2]):
                            px, py = round(raw_pt.x, 2), round(page_h - raw_pt.y, 2)
                            if not any(abs(u["x"] - px) < 0.15 and abs(u["y"] - py) < 0.15 for u in tri_pts):
                                tri_pts.append({"x": px, "y": py})
                    if len(tri_pts) == 3:
                        entities.append({"id": f"poly_{len(entities)+1}", "type": "LWPOLYLINE", "layer": "PDF_VECTOR", "color": color, "points": tri_pts})
                continue
            if not (draw_type in ('f', 'fs') and is_dark_fill) and max(0.25, dyn_min_rad * 0.45) <= max(w, h) <= 10.0 and min(w, h) <= 5.5 and len(items) >= 1:
                fit_c = None
                if len(items) >= 3:
                    pts_a = []
                    for ait in items:
                        if ait[0] == 'l':
                            if not pts_a:
                                pts_a.append((ait[1].x, page_h - ait[1].y))
                            pts_a.append((ait[2].x, page_h - ait[2].y))
                        elif ait[0] == 'c' and len(ait) >= 5:
                            if not pts_a:
                                pts_a.append((ait[1].x, page_h - ait[1].y))
                            pts_a.append((ait[4].x, page_h - ait[4].y))
                    if len(pts_a) >= 3:
                        ax1, ay1 = pts_a[0]
                        ax2, ay2 = pts_a[len(pts_a) // 2]
                        ax3, ay3 = pts_a[-1]
                        det_c = 2.0 * (ax1 * (ay2 - ay3) + ax2 * (ay3 - ay1) + ax3 * (ay1 - ay2))
                        if abs(det_c) > 1e-4:
                            as1 = ax1 * ax1 + ay1 * ay1
                            as2 = ax2 * ax2 + ay2 * ay2
                            as3 = ax3 * ax3 + ay3 * ay3
                            ux = (as1 * (ay2 - ay3) + as2 * (ay3 - ay1) + as3 * (ay1 - ay2)) / det_c
                            uy = (as1 * (ax3 - ax2) + as2 * (ax1 - ax3) + as3 * (ax2 - ax1)) / det_c
                            ur = ((ux - ax1) ** 2 + (uy - ay1) ** 2) ** 0.5
                            if dyn_min_rad <= ur <= 25.0:
                                fit_c = (ux, uy, ur)
                frag_rec = (r.x0, page_h - r.y1, r.x1, page_h - r.y0, cx, cy, color, len(items), fit_c)
                dash_frags.append(frag_rec)
                if len(items) >= 3:
                    arc_dash_frags.append(frag_rec)
            elif draw_type == 'f' and is_dark_fill and 0.01 <= max(w, h) <= 0.32 and len(items) >= 1:
                micro_frags.append((r.x0, page_h - r.y1, r.x1, page_h - r.y0, cx, cy, color, len(items), None))
            if not has_curves and 2 <= len(line_items) <= 6 and 1.5 <= max(w, h) <= 28.0 and 1.2 <= min(w, h) <= 28.0:
                tri_pts = []
                for it in line_items:
                    for raw_pt in (it[1], it[2]):
                        px = round(raw_pt.x, 2)
                        py = round(page_h - raw_pt.y, 2)
                        if not any(abs(u["x"] - px) < 0.15 and abs(u["y"] - py) < 0.15 for u in tri_pts):
                            tri_pts.append({"x": px, "y": py})
                if len(tri_pts) == 3:
                    pid = f"poly_{len(entities)+1}"
                    entities.append({
                        "id": pid,
                        "type": "LWPOLYLINE",
                        "layer": "PDF_VECTOR",
                        "color": color,
                        "points": tri_pts
                    })

        # Always extract individual line segments (converting thin 4-edge filled quads into centerline strokes, while skipping blanked-lamp fill hatches)
        inside_blanked_lamp = in_blanked_fill_box(r.x0, page_h - r.y1, r.x1, page_h - r.y0)
        is_thin_quad_stroke = False
        quad_stroke_pts = None
        if draw_type in ('f', 'fs') and is_dark_fill and len(line_items) == 4 and not inside_blanked_lamp:
            q_pts = [line_items[0][1], line_items[0][2], line_items[2][1], line_items[2][2]]
            xs_qp = [p.x for p in q_pts]
            ys_qp = [p.y for p in q_pts]
            # Order around perimeter via angle from centroid
            qcx = sum(xs_qp) * 0.25
            qcy = sum(ys_qp) * 0.25
            ring = sorted(q_pts, key=lambda p: math.atan2(p.y - qcy, p.x - qcx))
            e0 = ((ring[1].x - ring[0].x) ** 2 + (ring[1].y - ring[0].y) ** 2) ** 0.5
            e1 = ((ring[2].x - ring[1].x) ** 2 + (ring[2].y - ring[1].y) ** 2) ** 0.5
            e2 = ((ring[3].x - ring[2].x) ** 2 + (ring[3].y - ring[2].y) ** 2) ** 0.5
            e3 = ((ring[0].x - ring[3].x) ** 2 + (ring[0].y - ring[3].y) ** 2) ** 0.5
            long_e = max(e0, e1, e2, e3)
            short_e = min(e0, e1, e2, e3)
            if 0.0 <= short_e <= max(0.38, min_ink_dim * 0.0025) and long_e >= max(0.25, short_e * 2.4):
                is_thin_quad_stroke = True
                if (e0 + e2) <= (e1 + e3):
                    m1 = ((ring[0].x + ring[1].x) * 0.5, page_h - (ring[0].y + ring[1].y) * 0.5)
                    m2 = ((ring[2].x + ring[3].x) * 0.5, page_h - (ring[2].y + ring[3].y) * 0.5)
                else:
                    m1 = ((ring[1].x + ring[2].x) * 0.5, page_h - (ring[1].y + ring[2].y) * 0.5)
                    m2 = ((ring[3].x + ring[0].x) * 0.5, page_h - (ring[3].y + ring[0].y) * 0.5)
                quad_stroke_pts = (m1, m2)

        if is_thin_quad_stroke and quad_stroke_pts is not None:
            m1, m2 = quad_stroke_pts
            seg_len = ((m2[0] - m1[0]) ** 2 + (m2[1] - m1[1]) ** 2) ** 0.5
            if seg_len >= 0.25:
                x1, y1 = round(m1[0], 2), round(m1[1], 2)
                x2, y2 = round(m2[0], 2), round(m2[1], 2)
                lid = f"line_{len(lines)+1}"
                lines.append({
                    "id": lid,
                    "x1": x1, "y1": y1, "x2": x2, "y2": y2,
                    "layer": "PDF_VECTOR", "color": color
                })
                entities.append({
                    "id": lid, "type": "LINE", "layer": "PDF_VECTOR", "color": color,
                    "points": [{"x": x1, "y": y1}, {"x": x2, "y": y2}],
                    "start": {"x": x1, "y": y1}, "end": {"x": x2, "y": y2}
                })
            continue

        skip_fill_lines = (draw_type in ('f', 'fs') and is_dark_fill and (len(line_items) >= 3 or inside_blanked_lamp)) or (
            inside_blanked_lamp and h <= 1.2 and len(line_items) <= 4 and not is_poly_circle
        )
        if not skip_fill_lines:
            for it in line_items:
                p1, p2 = it[1], it[2]
                seg_len = ((p2.x - p1.x) ** 2 + (p2.y - p1.y) ** 2) ** 0.5
                if seg_len >= 0.25:
                    x1, y1 = round(p1.x, 2), round(page_h - p1.y, 2)
                    x2, y2 = round(p2.x, 2), round(page_h - p2.y, 2)
                    lid = f"line_{len(lines)+1}"
                    lines.append({
                        "id": lid,
                        "x1": x1,
                        "y1": y1,
                        "x2": x2,
                        "y2": y2,
                        "layer": "PDF_VECTOR",
                        "color": color
                    })
                    entities.append({
                        "id": lid,
                        "type": "LINE",
                        "layer": "PDF_VECTOR",
                        "color": color,
                        "points": [{"x": x1, "y": y1}, {"x": x2, "y": y2}],
                        "start": {"x": x1, "y": y1},
                        "end": {"x": x2, "y": y2}
                    })

    # Remove false SOLID_FILL_LAMP tag from hollow annular/outlined rings that co-locate with a stroked circle or contain aspect strokes
    non_blank_circles = [(c["x"], c["y"], c["r"]) for c in circles if c.get("blockSource") != "SOLID_FILL_LAMP"]
    ent_by_id = {e["id"]: e for e in entities if e.get("type") == "CIRCLE"}
    for c_obj in circles:
        if c_obj.get("blockSource") != "SOLID_FILL_LAMP":
            continue
        cx_o, cy_o, cr_o = c_obj["x"], c_obj["y"], c_obj["r"]
        pos_tol = max(0.35, cr_o * 0.35)
        has_hollow_twin = any(
            abs(ox - cx_o) <= pos_tol and abs(oy - cy_o) <= pos_tol and abs(orad - cr_o) <= pos_tol
            for (ox, oy, orad) in non_blank_circles
        )
        has_interior_stroke = False
        if not has_hollow_twin:
            for ln in lines:
                lx0, ly0, lx1, ly1 = ln["x1"], ln["y1"], ln["x2"], ln["y2"]
                lmx, lmy = (lx0 + lx1) * 0.5, (ly0 + ly1) * 0.5
                if abs(lmx - cx_o) <= cr_o and abs(lmy - cy_o) <= cr_o:
                    llen = ((lx1 - lx0) ** 2 + (ly1 - ly0) ** 2) ** 0.5
                    if 0.25 <= llen <= cr_o * 2.35 and ((lmx - cx_o) ** 2 + (lmy - cy_o) ** 2) ** 0.5 <= cr_o * 0.72:
                        has_interior_stroke = True
                        break
        if has_hollow_twin or has_interior_stroke:
            c_obj.pop("blockSource", None)
            e_match = ent_by_id.get(c_obj["id"])
            if e_match:
                e_match.pop("blockSource", None)

    # Reconstruct dashed/dotted circles (adjacent-station signals) dynamically using cKDTree
    solid_rads = sorted([c["r"] for c in circles if dyn_min_rad <= c["r"] <= 15.0])
    min_rad = max(0.35, solid_rads[0] * 0.65) if solid_rads else 1.2
    max_rad = solid_rads[-1] * 1.45 if solid_rads else 10.0
    med_rad = solid_rads[int(len(solid_rads) * 0.75)] if solid_rads else 3.5

    def reconstruct_dashed_from(frags_list, dash_tol, req_sub_cnt, is_micro=False):
        if not frags_list:
            return
        n_frags = len(frags_list)
        used_dash = [False] * n_frags
        frag_tree = None
        search_r = max(0.45, dash_tol * 2.2) if is_micro else max(dash_tol * 4.5 + max_rad * 0.8, max_rad * 2.4)
        eff_min_rad = max(0.55, dyn_min_rad * 0.80) if is_micro else min_rad
        eff_max_rad = max(max_rad, 15.0) if is_micro else max_rad
        try:
            from scipy.spatial import cKDTree  # type: ignore[import-not-found]
            frag_tree = cKDTree([(f[4], f[5]) for f in frags_list])
        except Exception:
            frag_tree = None

        for i in range(n_frags):
            if used_dash[i]:
                continue
            used_dash[i] = True
            q = [i]
            comp = [frags_list[i]]
            while q:
                cur = frags_list[q.pop(0)]
                fc1 = cur[8]
                cand_idxs = (
                    frag_tree.query_ball_point((cur[4], cur[5]), search_r)
                    if frag_tree is not None
                    else range(n_frags)
                )
                for j in cand_idxs:
                    if used_dash[j]:
                        continue
                    nxt = frags_list[j]
                    fc2 = nxt[8]
                    gap_x = max(0.0, cur[0] - nxt[2], nxt[0] - cur[2])
                    gap_y = max(0.0, cur[1] - nxt[3], nxt[1] - cur[3])
                    if fc1 is not None and fc2 is not None:
                        min_r_pair = min(fc1[2], fc2[2])
                        c_dist = ((fc1[0] - fc2[0]) ** 2 + (fc1[1] - fc2[1]) ** 2) ** 0.5
                        r_diff = abs(fc1[2] - fc2[2])
                        # Reject touching arcs belonging to separate adjacent circle chambers
                        if c_dist > max(1.4, min_r_pair * 0.42) or r_diff > max(0.9, min_r_pair * 0.35):
                            continue
                        same_circle_gap = max(dash_tol * 2.4, min_r_pair * 0.90)
                        if gap_x <= same_circle_gap and gap_y <= same_circle_gap:
                            used_dash[j] = True
                            q.append(j)
                            comp.append(nxt)
                    elif gap_x <= dash_tol and gap_y <= dash_tol:
                        used_dash[j] = True
                        q.append(j)
                        comp.append(nxt)
            if len(comp) < req_sub_cnt:
                continue
            # Trim 1-2 protruding stem/route-arm tail fragments so dashed heads (e.g. D12) fit true lamp diameter
            if len(comp) >= 6:
                ys_c = sorted(f[5] for f in comp)
                xs_c = sorted(f[4] for f in comp)
                med_cy = ys_c[len(ys_c) // 2]
                med_cx = xs_c[len(xs_c) // 2]
                y_span_core = ys_c[int(len(ys_c) * 0.85)] - ys_c[int(len(ys_c) * 0.15)]
                x_span_core = xs_c[int(len(xs_c) * 0.85)] - xs_c[int(len(xs_c) * 0.15)]
                if y_span_core >= 2.0 and (ys_c[-1] - ys_c[0]) > max(y_span_core * 1.55, med_rad * 3.0):
                    comp_trim = [f for f in comp if abs(f[5] - med_cy) <= max(y_span_core * 0.72, med_rad * 1.45)]
                    if len(comp_trim) >= req_sub_cnt:
                        comp = comp_trim
                if x_span_core >= 2.0 and (xs_c[-1] - xs_c[0]) > max(x_span_core * 1.55, med_rad * 3.0) and y_span_core <= med_rad * 2.6:
                    comp_trim = [f for f in comp if abs(f[4] - med_cx) <= max(x_span_core * 0.72, med_rad * 1.45)]
                    if len(comp_trim) >= req_sub_cnt:
                        comp = comp_trim
            bx0 = min(f[0] for f in comp)
            by0 = min(f[1] for f in comp)
            bx1 = max(f[2] for f in comp)
            by1 = max(f[3] for f in comp)
            bw, bh = bx1 - bx0, by1 - by0
            if bw < max(0.9, dyn_min_rad * 1.8) or bh < max(0.9, dyn_min_rad * 1.8) or max(bw, bh) > max_rad * 16.0:
                continue
            k = max(1, min(6, int(round(bw / max(bh, 1.0))) if bw > bh * 1.45 else (int(round(bh / max(bw, 1.0))) if bh > bw * 1.45 else 1)))
            horiz_chain = bw >= bh
            if not is_micro and not horiz_chain and k >= 2:
                continue
            cell_w = bw / k if horiz_chain else bw
            cell_h = bh if horiz_chain else bh / k
            if min(cell_w, cell_h) / max(cell_w, cell_h, 0.01) < 0.65:
                continue
            c_rad = (cell_w + cell_h) / 4.0
            if not (eff_min_rad <= c_rad <= eff_max_rad):
                continue
            for ci in range(k):
                sub_x0 = bx0 + ci * cell_w if horiz_chain else bx0
                sub_y0 = by0 if horiz_chain else by0 + ci * cell_h
                sub_cx = round(sub_x0 + cell_w / 2.0, 2)
                sub_cy = round(sub_y0 + cell_h / 2.0, 2)
                sub_frags = [f for f in comp if (sub_x0 - dash_tol * 0.5 <= f[4] <= sub_x0 + cell_w + dash_tol * 0.5) and (sub_y0 - dash_tol * 0.5 <= f[5] <= sub_y0 + cell_h + dash_tol * 0.5)]
                if len(sub_frags) < req_sub_cnt:
                    continue
                # Reject 1D straight colinear dashed leader/dimension lines (true dashed rings span both X and Y)
                if frags_list is dash_frags:
                    xs_sub = [f[4] for f in sub_frags]
                    ys_sub = [f[5] for f in sub_frags]
                    if (max(xs_sub) - min(xs_sub)) < c_rad * 0.38 or (max(ys_sub) - min(ys_sub)) < c_rad * 0.38:
                        continue
                if any(abs(c["x"] - sub_cx) < c_rad * 0.5 and abs(c["y"] - sub_cy) < c_rad * 0.5 for c in circles):
                    continue
                cid = f"circle_{len(circles)+1}"
                is_dense_solid = is_micro and len(sub_frags) >= 35
                c_rec = {
                    "id": cid,
                    "x": sub_cx,
                    "y": sub_cy,
                    "r": round(c_rad, 2),
                    "layer": "PDF_VECTOR",
                    "color": comp[0][6],
                }
                e_rec = {
                    "id": cid,
                    "type": "CIRCLE",
                    "layer": "PDF_VECTOR",
                    "color": comp[0][6],
                    "center": {"x": sub_cx, "y": sub_cy},
                    "radius": round(c_rad, 2),
                }
                if not is_dense_solid:
                    c_rec["blockSource"] = "DOTED_PDF_SIGNAL"
                    e_rec["blockSource"] = "DOTED_PDF_SIGNAL"
                circles.append(c_rec)
                entities.append(e_rec)

    if micro_frags:
        reconstruct_dashed_from(micro_frags, max(0.32, min(0.55, dyn_min_rad * 0.65)), 12, is_micro=True)
    if arc_dash_frags:
        reconstruct_dashed_from(arc_dash_frags, max(1.4, min(2.35, med_rad * 0.44)), 3)
    if dash_frags:
        reconstruct_dashed_from(dash_frags, max(1.6, min(3.2, med_rad * 0.65)), 4)

    # Raster OpenCV vectorization for pure scanned PDFs (vector_path_count < 30), leaving vector CAD PDFs untouched.
    if vector_path_count < 30 and not is_toc and page_w > 10 and page_h > 10:
        try:
            import cv2  # type: ignore[import-not-found]
            import numpy as np  # type: ignore[import-not-found]

            r_scale = min(2.0, max(1.05, 3600.0 / max(page_w, 1.0)))
            if (page_w * r_scale) * (page_h * r_scale) > 9000000.0:
                r_scale = max(0.85, (9000000.0 / max(page_w * page_h, 1.0)) ** 0.5)
            gray = None
            if scanned_full_pil is not None:
                rw_px, rh_px = max(32, int(round(page_w * r_scale))), max(32, int(round(page_h * r_scale)))
                gray = np.array(scanned_full_pil.resize((rw_px, rh_px), Image.Resampling.BILINEAR).convert('L'))
            else:
                r_pix = page.get_pixmap(matrix=pymupdf.Matrix(r_scale, r_scale))
                if r_pix.width >= 32 and r_pix.height >= 32 and len(r_pix.samples) > 0:
                    arr = np.frombuffer(r_pix.samples, dtype=np.uint8).reshape(r_pix.height, r_pix.width, r_pix.n)
                    gray = cv2.cvtColor(arr, cv2.COLOR_RGB2GRAY) if r_pix.n >= 3 else arr.copy()
            if gray is not None:
                h_px, w_px = gray.shape
                bw = cv2.adaptiveThreshold(gray, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C, cv2.THRESH_BINARY_INV, 21, 10)

                # 1. Horizontal track rails
                hk_len = max(30, int(w_px * 0.014))
                hk = cv2.getStructuringElement(cv2.MORPH_RECT, (hk_len, 1))
                hmask = cv2.morphologyEx(bw, cv2.MORPH_OPEN, hk)
                h_lines = cv2.HoughLinesP(hmask, 1, np.pi / 180.0, 65, minLineLength=max(40, int(w_px * 0.012)), maxLineGap=18)
                if h_lines is not None:
                    for seg in h_lines[:1500]:
                        row = seg[0] if getattr(seg, 'ndim', 1) > 1 else seg
                        x1p, y1p, x2p, y2p = int(row[0]), int(row[1]), int(row[2]), int(row[3])
                        lid = f"rline_{len(lines) + 1}"
                        sx0, sx1 = round(x1p / r_scale, 2), round(x2p / r_scale, 2)
                        sy0_raw, sy1_raw = page_h - y1p / r_scale, page_h - y2p / r_scale
                        if abs(sy1_raw - sy0_raw) <= 2.4:
                            sy_mid = round((sy0_raw + sy1_raw) * 0.5, 2)
                            sy0, sy1 = sy_mid, sy_mid
                        else:
                            sy0, sy1 = round(sy0_raw, 2), round(sy1_raw, 2)
                        lines.append({"id": lid, "x1": sx0, "y1": sy0, "x2": sx1, "y2": sy1, "layer": "PDF_VECTOR", "color": "#0f172a"})
                        entities.append({
                            "id": lid, "type": "LINE", "layer": "PDF_VECTOR", "color": "#0f172a",
                            "points": [{"x": sx0, "y": sy0}, {"x": sx1, "y": sy1}],
                            "start": {"x": sx0, "y": sy0}, "end": {"x": sx1, "y": sy1},
                        })

                # 2. Vertical signal post stems and sloped turnout diagonals
                no_h = cv2.subtract(bw, hmask)
                vk = cv2.getStructuringElement(cv2.MORPH_RECT, (1, max(10, int(h_px * 0.006))))
                vmask = cv2.morphologyEx(no_h, cv2.MORPH_OPEN, vk)
                v_lines = cv2.HoughLinesP(vmask, 1, np.pi / 180.0, 14, minLineLength=max(10, int(4.0 * r_scale)), maxLineGap=4)
                if v_lines is not None:
                    for seg in v_lines[:800]:
                        row = seg[0] if getattr(seg, 'ndim', 1) > 1 else seg
                        x1p, y1p, x2p, y2p = int(row[0]), int(row[1]), int(row[2]), int(row[3])
                        if abs(x2p - x1p) <= max(3, abs(y2p - y1p) * 0.12) and abs(y2p - y1p) <= int(h_px * 0.15):
                            lid = f"rline_{len(lines) + 1}"
                            sx_mid = round(((x1p + x2p) * 0.5) / r_scale, 2)
                            sy0, sy1 = round(page_h - y1p / r_scale, 2), round(page_h - y2p / r_scale, 2)
                            lines.append({"id": lid, "x1": sx_mid, "y1": sy0, "x2": sx_mid, "y2": sy1, "layer": "PDF_VECTOR", "color": "#0f172a"})
                            entities.append({
                                "id": lid, "type": "LINE", "layer": "PDF_VECTOR", "color": "#0f172a",
                                "points": [{"x": sx_mid, "y": sy0}, {"x": sx_mid, "y": sy1}],
                                "start": {"x": sx_mid, "y": sy0}, "end": {"x": sx_mid, "y": sy1},
                            })

                d_lines = cv2.HoughLinesP(no_h, 1, np.pi / 180.0, 14, minLineLength=max(6, int(2.6 * r_scale)), maxLineGap=3)
                if d_lines is not None:
                    for seg in d_lines[:800]:
                        row = seg[0] if getattr(seg, 'ndim', 1) > 1 else seg
                        x1p, y1p, x2p, y2p = int(row[0]), int(row[1]), int(row[2]), int(row[3])
                        dx_p, dy_p = abs(x2p - x1p), abs(y2p - y1p)
                        if dx_p >= 6 and dy_p >= 6 and 0.25 <= (dy_p / dx_p) <= 3.5:
                            lid = f"rline_{len(lines) + 1}"
                            sx0, sy0 = round(x1p / r_scale, 2), round(page_h - y1p / r_scale, 2)
                            sx1, sy1 = round(x2p / r_scale, 2), round(page_h - y2p / r_scale, 2)
                            lines.append({"id": lid, "x1": sx0, "y1": sy0, "x2": sx1, "y2": sy1, "layer": "PDF_VECTOR", "color": "#0f172a"})
                            entities.append({
                                "id": lid, "type": "LINE", "layer": "PDF_VECTOR", "color": "#0f172a",
                                "points": [{"x": sx0, "y": sy0}, {"x": sx1, "y": sy1}],
                                "start": {"x": sx0, "y": sy0}, "end": {"x": sx1, "y": sy1},
                            })

                # 3. Open signal lamp circles (hollow ring with interior white hole) + RFID triangles
                contours, hier = cv2.findContours(bw, cv2.RETR_CCOMP, cv2.CHAIN_APPROX_SIMPLE)
                if hier is not None and len(contours) > 0:
                    h_arr = hier[0]
                    min_rad = max(1.4, page_h * 0.0018)
                    max_rad = max(16.0, page_h * 0.022)
                    raster_circles = []
                    for ci_idx, cnt in enumerate(contours):
                        bx_c, by_c, bw_c, bh_c = cv2.boundingRect(cnt)
                        if bw_c < 4 or bh_c < 4:
                            continue
                        area_c = cv2.contourArea(cnt)
                        perim_c = cv2.arcLength(cnt, True)
                        if perim_c <= 0 or area_c <= 0:
                            continue

                        child_idx = h_arr[ci_idx][2]
                        r_pt = (bw_c + bh_c) / (4.0 * r_scale)
                        aspect_c = bw_c / max(1.0, float(bh_c))
                        circ_val = 4.0 * math.pi * area_c / (perim_c * perim_c)

                        # Sum ALL direct child hole areas (internal |, /, // strokes split the interior hole into 2-3 sub-holes)
                        hole_area = 0.0
                        c_walk = child_idx
                        while c_walk >= 0:
                            hole_area += cv2.contourArea(contours[c_walk])
                            c_walk = h_arr[c_walk][0]

                        hull_area = cv2.contourArea(cv2.convexHull(cnt))
                        solidity = area_c / max(1.0, hull_area)
                        is_hollow_lamp = (
                            child_idx >= 0
                            and 0.74 <= aspect_c <= 1.35
                            and min_rad <= r_pt <= max_rad
                            and circ_val >= 0.62
                            and (hole_area / area_c) >= 0.15
                        )
                        is_solid_blanked_lamp = (
                            child_idx < 0
                            and 0.78 <= aspect_c <= 1.28
                            and min_rad <= r_pt <= max_rad
                            and circ_val >= 0.76
                            and solidity >= 0.84
                        )

                        if is_hollow_lamp or is_solid_blanked_lamp:
                            cx_pt = round((bx_c + bw_c * 0.5) / r_scale, 2)
                            cy_pt = round(page_h - (by_c + bh_c * 0.5) / r_scale, 2)
                            if not any(abs(ec["x"] - cx_pt) < r_pt * 0.7 and abs(ec["y"] - cy_pt) < r_pt * 0.7 for ec in circles):
                                cid = f"rcircle_{len(circles) + 1}"
                                c_obj = {
                                    "id": cid, "x": cx_pt, "y": cy_pt, "r": round(r_pt, 2),
                                    "layer": "PDF_VECTOR", "color": "#0f172a",
                                }
                                e_obj = {
                                    "id": cid, "type": "CIRCLE", "layer": "PDF_VECTOR", "color": "#0f172a",
                                    "center": {"x": cx_pt, "y": cy_pt}, "radius": round(r_pt, 2),
                                }
                                if is_solid_blanked_lamp:
                                    c_obj["blockSource"] = "SOLID_FILL_LAMP"
                                    e_obj["blockSource"] = "SOLID_FILL_LAMP"
                                circles.append(c_obj)
                                raster_circles.append(c_obj)
                                entities.append(e_obj)
                            continue

                        # Small closed triangular contours for RFID direction triangles
                        span_pt = max(bw_c, bh_c) / r_scale
                        if 14.0 <= area_c <= 1400.0 and 2.2 <= span_pt <= 26.0 and 0.45 <= aspect_c <= 2.0:
                            approx = cv2.approxPolyDP(cnt, 0.055 * perim_c, True)
                            if len(approx) == 3 and (area_c / max(1.0, 0.5 * bw_c * bh_c)) >= 0.48:
                                pts = [
                                    {"x": round(float(pt[0][0]) / r_scale, 2), "y": round(page_h - float(pt[0][1]) / r_scale, 2)}
                                    for pt in approx
                                ]
                                pid = f"rtri_{len(entities) + 1}"
                                entities.append({
                                    "id": pid, "type": "LWPOLYLINE", "layer": "PDF_VECTOR", "color": "#0f172a",
                                    "points": pts[:3],
                                })

                    # 4. Localized zoomed OCR around detected raster lamp clusters for small numeric signal IDs
                    seen_ocr_pts = seen_ocr_pts if 'seen_ocr_pts' in locals() else []
                    visited_rc = [False] * len(raster_circles)
                    crop_clusters = []
                    clust_tol = max(18.0, page_h * 0.022)
                    for i_rc in range(len(raster_circles)):
                        if visited_rc[i_rc]:
                            continue
                        visited_rc[i_rc] = True
                        grp = [raster_circles[i_rc]]
                        q_rc = [i_rc]
                        while q_rc:
                            cur_rc = raster_circles[q_rc.pop(0)]
                            for j_rc in range(len(raster_circles)):
                                if not visited_rc[j_rc] and math.hypot(raster_circles[j_rc]["x"] - cur_rc["x"], raster_circles[j_rc]["y"] - cur_rc["y"]) <= clust_tol:
                                    visited_rc[j_rc] = True
                                    q_rc.append(j_rc)
                                    grp.append(raster_circles[j_rc])
                        if len(grp) >= 2:
                            crop_clusters.append(grp)

                    crop_clusters.sort(key=lambda g: (-len(g), g[0]["x"]))
                    crop_jobs = []
                    for grp in crop_clusters:
                        if len(crop_jobs) >= 18:
                            break
                        gx = sum(c["x"] for c in grp) / len(grp)
                        gy = sum(c["y"] for c in grp) / len(grp)
                        # Skip zoomed crop if a signal/distant token was already decoded right beside this cluster
                        if any(
                            abs(tx - gx) <= 24.0 and abs(ty - gy) <= 18.0 and re.match(r'^(?:S|SH|ID|D)\d+|^\d+(?:ID|D)$', tt, re.IGNORECASE)
                            for (tx, ty, tt) in seen_ocr_pts
                        ):
                            continue
                        gy_top = page_h - gy
                        pad_pt = max(28.0, max(c["r"] for c in grp) * 7.0)
                        cx0 = max(0, int((gx - pad_pt) * r_scale))
                        cy0 = max(0, int((gy_top - pad_pt * 0.85) * r_scale))
                        cx1 = min(w_px, int((gx + pad_pt) * r_scale))
                        cy1 = min(h_px, int((gy_top + pad_pt * 0.85) * r_scale))
                        if cx1 - cx0 < 16 or cy1 - cy0 < 16:
                            continue
                        sub_gray = gray[cy0:cy1, cx0:cx1]
                        up_scale = 3.0
                        sub_up = cv2.resize(sub_gray, None, fx=up_scale, fy=up_scale, interpolation=cv2.INTER_CUBIC)
                        _, sub_bin = cv2.threshold(sub_up, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
                        crop_jobs.append((cx0, cy0, up_scale, Image.fromarray(sub_bin)))

                    if crop_jobs:
                        allow_crop_tess = (_rapid_ocr is None)
                        c_workers = max(1, min(_OCR_WORKERS, len(crop_jobs)))
                        if c_workers > 1:
                            with ThreadPoolExecutor(max_workers=c_workers) as ex:
                                crop_ocrs = list(ex.map(lambda job: ocr_image_data_primary(job[3], tess_cfg='--psm 11', allow_tess=allow_crop_tess), crop_jobs))
                        else:
                            crop_ocrs = [ocr_image_data_primary(crop_jobs[0][3], tess_cfg='--psm 11', allow_tess=allow_crop_tess)]
                    else:
                        crop_ocrs = []

                    for (cx0, cy0, up_scale, _sub_pil), sub_ocr in zip(crop_jobs, crop_ocrs):
                        for si, raw_sw in enumerate(sub_ocr['text']):
                            s_conf = int(sub_ocr['conf'][si])
                            if s_conf < 30:
                                continue
                            s_clean = clean_ocr_token(raw_sw.strip())
                            if not s_clean:
                                continue
                            px_s = cx0 / r_scale + (sub_ocr['left'][si] + sub_ocr['width'][si] * 0.5) / (r_scale * up_scale)
                            py_s = page_h - (cy0 / r_scale + (sub_ocr['top'][si] + sub_ocr['height'][si] * 0.5) / (r_scale * up_scale))
                            ph_s = sub_ocr['height'][si] / (r_scale * up_scale)
                            if any(st == s_clean and abs(sx - px_s) < 8.0 and abs(sy - py_s) < 8.0 for (sx, sy, st) in seen_ocr_pts):
                                continue
                            seen_ocr_pts.append((px_s, py_s, s_clean))
                            tid = f"ocr_rcrop_{seq}"
                            text_annotations.append({
                                "id": tid, "text": s_clean, "x": round(px_s, 2), "y": round(py_s, 2),
                                "height": max(1.0, round(ph_s, 2)), "layer": "OCR_TEXT", "confidence": s_conf,
                            })
                            entities.append({
                                "id": tid, "type": "TEXT", "layer": "OCR_TEXT", "color": "#0f172a",
                                "center": {"x": round(px_s, 2), "y": round(py_s, 2)},
                                "text": s_clean, "height": max(1.0, round(ph_s, 2)),
                            })
                            seq += 1
        except Exception as raster_ex:
            sys.stderr.write(f"[pdfOcrWorker rasterVector warning] {raster_ex}\n")

    output_w = rot_page_rect.width if ('is_rot' in locals() and is_rot) else page_w
    output_h = rot_page_rect.height if ('is_rot' in locals() and is_rot) else page_h

    # Tighten CAD bounds to actual ink/text extent when MediaBox has large blank margins (e.g. Chitgidda)
    ink_xs, ink_ys = [], []
    for c_it in circles:
        ink_xs.extend([c_it["x"] - c_it["r"], c_it["x"] + c_it["r"]])
        ink_ys.extend([c_it["y"] - c_it["r"], c_it["y"] + c_it["r"]])
    for l_it in lines:
        ink_xs.extend([l_it["x1"], l_it["x2"]])
        ink_ys.extend([l_it["y1"], l_it["y2"]])
    for t_it in text_annotations:
        ink_xs.append(t_it["x"])
        ink_ys.append(t_it["y"])
    if ink_xs and ink_ys:
        ink_min_x, ink_max_x = max(0.0, min(ink_xs) - 2.0), min(output_w, max(ink_xs) + 2.0)
        ink_min_y, ink_max_y = max(0.0, min(ink_ys) - 2.0), min(output_h, max(ink_ys) + 2.0)
        if (ink_max_x - ink_min_x) < 20.0 or (ink_max_y - ink_min_y) < 20.0:
            ink_min_x, ink_min_y, ink_max_x, ink_max_y = 0.0, 0.0, output_w, output_h
    else:
        ink_min_x, ink_min_y, ink_max_x, ink_max_y = 0.0, 0.0, output_w, output_h

    pdf_meta = {}
    if not is_toc:
        try:
            pdf_meta = get_pdf_metadata(
                pdf_path,
                page_num,
                doc_in=doc,
                scanned_pil_in=scanned_full_pil if ('scanned_full_pil' in locals()) else None,
            )
        except Exception as meta_ex:
            sys.stderr.write(f"[pdfOcrWorker inline metadata warning] {meta_ex}\n")

    result = {
        "textCount": len(text_annotations),
        "vectorPathCount": vector_path_count,
        "isToc": is_toc,
        "tocMetadata": toc_meta,
        "tocTables": toc_tables,
        "pdfMetadata": pdf_meta,
        "bounds": {
            "pageNumber": page_idx + 1,
            "pageWidth": output_w,
            "pageHeight": output_h,
            "llx": 0.0,
            "lly": 0.0,
            "urx": output_w,
            "ury": output_h,
            "cropX": clip_rect.x0 if not ('is_rot' in locals() and is_rot) else 0.0,
            "cropY": clip_rect.y0 if not ('is_rot' in locals() and is_rot) else 0.0,
            "cropWidth": clip_w if not ('is_rot' in locals() and is_rot) else output_w,
            "cropHeight": clip_h if not ('is_rot' in locals() and is_rot) else output_h,
            "trimmedRatio": 0.0
        },
        "cadData": {
            "format": "DXF",
            "cadVersion": "PDF Vector / OCR",
            "units": "pt",
            "layers": [
                {"name": "PDF_TEXT", "color": "#0f172a", "visible": True, "entityCount": len(text_annotations)},
                {"name": "PDF_VECTOR", "color": "#2563eb", "visible": True, "entityCount": len(circles) + len(lines)}
            ],
            "layouts": [{"name": f"Page {page_idx+1}", "entityCount": len(entities)}],
            "entities": entities,
            "textAnnotations": text_annotations,
            "circles": circles,
            "bounds": {
                "minX": round(ink_min_x, 2),
                "minY": round(ink_min_y, 2),
                "maxX": round(ink_max_x, 2),
                "maxY": round(ink_max_y, 2),
                "width": round(ink_max_x - ink_min_x, 2),
                "height": round(ink_max_y - ink_min_y, 2)
            },
            "blockNames": [],
            "totalEntityCount": len(entities),
            "polylineCount": len(lines),
            "circleCount": len(circles),
            "insertCount": 0,
            "textCount": len(text_annotations),
            "parseWarnings": []
        }
    }
    return result

def get_pdf_bounds(pdf_path, page_num=1, doc_in=None):
    owns_doc = doc_in is None
    doc = pymupdf.open(pdf_path) if owns_doc else doc_in
    page_idx = max(0, min(page_num - 1, len(doc) - 1))
    page = doc[page_idx]
    pw = float(page.rect.width)
    ph = float(page.rect.height)

    x0_list, y0_list, x1_list, y1_list = [], [], [], []

    # Vector drawings
    for d in page.get_drawings():
        r = d['rect']
        x0_list.append(r.x0)
        y0_list.append(r.y0)
        x1_list.append(r.x1)
        y1_list.append(r.y1)

    # Text blocks
    for b in page.get_text('blocks'):
        x0_list.append(b[0])
        y0_list.append(b[1])
        x1_list.append(b[2])
        y1_list.append(b[3])

    # Images
    try:
        for img in page.get_images(full=True):
            for r in page.get_image_rects(img[0]):
                x0_list.append(r.x0)
                y0_list.append(r.y0)
                x1_list.append(r.x1)
                y1_list.append(r.y1)
    except Exception:
        pass

    if x0_list and x1_list:
        raw_x0 = max(0.0, min(x0_list))
        raw_y0 = max(0.0, min(y0_list))
        raw_x1 = min(pw, max(x1_list))
        raw_y1 = min(ph, max(y1_list))
    else:
        raw_x0, raw_y0, raw_x1, raw_y1 = 0.0, 0.0, pw, ph

    # Convert to PDF user space (origin bottom-left, Y-up)
    llx = raw_x0
    lly = max(0.0, ph - raw_y1)
    urx = raw_x1
    ury = min(ph, ph - raw_y0)

    # Small margin padding if tight ink borders found
    if urx - llx > 10 and ury - lly > 10:
        pad_x = max(2.0, min(8.0, (urx - llx) * 0.008))
        pad_y = max(2.0, min(8.0, (ury - lly) * 0.015))
        llx = max(0.0, llx - pad_x)
        lly = max(0.0, lly - pad_y)
        urx = min(pw, urx + pad_x)
        ury = min(ph, ury + pad_y)

    if owns_doc:
        doc.close()

    return {
        'pageNumber': page_idx + 1,
        'pageWidth': round(pw, 2),
        'pageHeight': round(ph, 2),
        'llx': round(llx, 2),
        'lly': round(lly, 2),
        'urx': round(urx, 2),
        'ury': round(ury, 2),
    }

def get_pdf_metadata(pdf_path, page_num=1, doc_in=None, scanned_pil_in=None):
    owns_doc = doc_in is None
    doc = pymupdf.open(pdf_path) if owns_doc else doc_in
    bounds = get_pdf_bounds(pdf_path, page_num, doc_in=doc)
    page_idx = max(0, min(page_num - 1, len(doc) - 1))
    page = doc[page_idx]
    rect = page.rect
    pw, ph = rect.width, rect.height

    # Convert tight ink bounds (Y-up) into PyMuPDF top-down Rect
    x0 = max(0.0, float(bounds.get('llx', 0.0)))
    y0 = max(0.0, ph - float(bounds.get('ury', ph)))
    x1 = min(pw, float(bounds.get('urx', pw)))
    y1 = min(ph, ph - float(bounds.get('lly', 0.0)))
    cw = max(10.0, x1 - x0)
    ch = max(10.0, y1 - y0)

    texts = []
    header_texts = []
    embedded = page.get_text("text") or ""
    if embedded.strip():
        texts.append(embedded)

    # Render targeted high-DPI crops inside the ACTUAL drawing ink bounds:
    # Cap scale by both width and height so tall portrait scans (e.g. 1134x4414) stay crisp without 8000px bitmaps.
    def safe_scale(rect_w, rect_h, max_px=2400.0):
        return min(6.5, max(1.6, max_px / max(rect_w, rect_h, 1.0)))

    r_center = pymupdf.Rect(x0 + cw * 0.22, y0, x0 + cw * 0.78, y0 + ch * 0.24)
    r_top = pymupdf.Rect(x0, y0, x1, y0 + ch * 0.25)
    r_bot_l = pymupdf.Rect(x0, y0 + ch * 0.65, x0 + cw * 0.48, y1)
    r_bot_r = pymupdf.Rect(x0 + cw * 0.52, y0 + ch * 0.65, x1, y1)

    crops = [
        (r_center, safe_scale(r_center.width, r_center.height, 2600.0), True),
        (r_top, safe_scale(r_top.width, r_top.height, 2600.0), True),
        (r_bot_l, safe_scale(r_bot_l.width, r_bot_l.height, 2400.0), False),
        (r_bot_r, safe_scale(r_bot_r.width, r_bot_r.height, 2400.0), False),
    ]
    allow_meta_tess = (_rapid_ocr is None)
    for clip, scale, is_hdr in crops:
        try:
            if scanned_pil_in is not None and pw > 0 and ph > 0:
                sx_p = scanned_pil_in.width / pw
                sy_p = scanned_pil_in.height / ph
                px0 = max(0, int(clip.x0 * sx_p))
                py0 = max(0, int(clip.y0 * sy_p))
                px1 = min(scanned_pil_in.width, int(math.ceil(clip.x1 * sx_p)))
                py1 = min(scanned_pil_in.height, int(math.ceil(clip.y1 * sy_p)))
                if px1 - px0 < 16 or py1 - py0 < 16:
                    continue
                img = scanned_pil_in.crop((px0, py0, px1, py1)).convert("RGB")
                max_side = 1800 if is_hdr else 1400
                if max(img.width, img.height) > max_side:
                    img.thumbnail((max_side, max_side), Image.Resampling.BILINEAR)
            else:
                pix = page.get_pixmap(matrix=pymupdf.Matrix(scale, scale), clip=clip)
                img = Image.frombytes("RGB", [pix.width, pix.height], pix.samples)
            ocr_txt = ocr_image_string_primary(img, allow_tess=allow_meta_tess)
            if ocr_txt.strip():
                texts.append(ocr_txt)
                if is_hdr:
                    header_texts.append(ocr_txt)
        except Exception as raster_ex:
            sys.stderr.write(f"[pdfOcrWorker rasterVector warning] {raster_ex}\n")

    if owns_doc:
        doc.close()

    full_text = "\n".join(texts)
    header_text = "\n".join(header_texts)
    station_name = ""
    station_code = ""
    station_id = ""
    station_km = ""
    division = ""
    section = ""

    generic_phrases = {
        "LAYOUT", "PLAN", "SCALE", "TABLE", "SIGNAL", "NORMAL", "REVERSE", "MAIN",
        "LOOP", "COMMON", "SHEET", "DRAWING", "SECTION", "DIVISION", "RAILWAY",
        "KAVACH", "RFID", "TIN", "TRACK", "CIRCUIT", "OVERLAP", "ROUTE", "NOTES",
        "TEMPLATE", "SIGNALLING", "INTERLOCKING", "APPROVED", "CHECKED", "PREPARED",
        "AVOIDANCE SYSTEM", "COLLISION AVOIDANCE", "SYSTEM", "TCAS", "INDIAN RAILWAYS",
    }

    fname = os.path.basename(pdf_path).upper()
    blocks = page.get_text("blocks") or []

    def is_adjacent_direction(text_line):
        return bool(re.search(
            r'\b(?:TO|FROM|TOWARDS|DN\s+MAIN|UP\s+MAIN|LINE)\b|\b\d+(?:\.\d+)?\s*Km\b',
            text_line,
            re.IGNORECASE
        ))

    candidates = {}

    def register_candidate(raw_name, raw_code, base_score, src_tag=""):
        c_name = re.sub(r'\s+', ' ', raw_name).strip(" .-_:\t\r\n")
        c_code = raw_code.strip().upper() if raw_code else ""
        c_up = c_name.upper()
        if not c_name or len(c_name) < 3 or len(c_name) > 32:
            return
        if c_up in {"JN", "JN.", "JUNCTION", "SC", "STN", "CODE"}:
            return
        if c_code in {"TCAS", "RFID", "KAV", "TIN", "SIP", "TOC"}:
            return
        if c_up in generic_phrases or any(w in c_up for w in ["RFID", "LAYOUT", "PLAN", "TABLE", "AVOIDANCE", "SYSTEM", "RAILWAY"]):
            return
        key = c_up
        if key not in candidates:
            candidates[key] = {
                'name': c_name,
                'code': c_code,
                'score': base_score,
                'occurrences': 1,
            }
        else:
            candidates[key]['score'] += base_score
            candidates[key]['occurrences'] += 1
            if c_code and not candidates[key]['code']:
                candidates[key]['code'] = c_code

    # 1. Embedded PDF text blocks in top center
    for b in blocks:
        bx0, by0, bx1, by1, btext = b[0], b[1], b[2], b[3], b[4]
        is_top_center = (by0 < ph * 0.35) and (0.15 * pw < (bx0 + bx1) / 2 < 0.85 * pw)
        for line in btext.splitlines():
            sline = line.strip()
            if not sline:
                continue
            is_adj = is_adjacent_direction(sline)
            m_nc = re.search(r'\b([A-Z][A-Za-z\s.-]{2,26}?)\s*\(([A-Z]{2,5})\)', sline)
            if m_nc:
                score = 80 if is_top_center else (-150 if is_adj else 15)
                register_candidate(m_nc.group(1), m_nc.group(2), score, "embedded_block")

    # 2. Header text from high-DPI crops (r_center and r_top)
    for line in header_text.splitlines():
        sline = line.strip()
        if not sline:
            continue
        is_adj = is_adjacent_direction(sline)
        m_nc = re.search(r'\b([A-Z][A-Za-z\s.-]{2,26}?)\s*\(([A-Z]{2,5})\)', sline)
        if m_nc:
            score = 70 if not is_adj else -100
            register_candidate(m_nc.group(1), m_nc.group(2), score, "header_ocr")
        else:
            m_bare = re.search(r'\b([A-Z][A-Za-z\s.-]{3,24}\b(?:\s*Jn\.?)?)\s*(?:\n|$)', sline)
            if m_bare:
                bname = m_bare.group(1).strip()
                if (
                    len(bname) >= 4
                    and not re.search(r'STATION|STAION|CLASS|IPU|PLAN|DRAWING|LAYOUT|SCALE|DATE|REV', bname, re.IGNORECASE)
                    and not is_adj
                ):
                    register_candidate(bname, "", 45, "header_ocr_bare")

    # 3. Full text scan across all crops and embedded streams (with strict penalty for direction arrows)
    for line in full_text.splitlines():
        sline = line.strip()
        if not sline:
            continue
        is_adj = is_adjacent_direction(sline)
        m_nc = re.search(r'\b([A-Z][A-Za-z\s.-]{2,26}?)\s*\(([A-Z]{2,5})\)', sline)
        if m_nc:
            score = -120 if is_adj else 10
            register_candidate(m_nc.group(1), m_nc.group(2), score, "full_text")

    # 4. Filename & Station ID Contiguity Boost
    for k, cand in candidates.items():
        c_name = cand['name']
        if k in fname or any(part in fname for part in k.split() if len(part) >= 4):
            cand['score'] += 50
        pattern = re.escape(c_name) + r'[\s\S]{0,80}(?:Station|Staion|Stn\.?)\s*[I1]D'
        if re.search(pattern, header_text, re.IGNORECASE):
            cand['score'] += 40

    if candidates:
        best_cand = max(candidates.values(), key=lambda c: c['score'])
        if best_cand['score'] > 0:
            station_name = best_cand['name']
            station_code = best_cand['code']

    if not station_name:
        m_sn = re.search(r'Station\s*Name\s*[:=\-]?\s*([A-Za-z][A-Za-z\s.-]{2,24})', full_text, re.IGNORECASE)
        if m_sn:
            cand = m_sn.group(1).split('\n')[0].strip(" |_-:")
            if cand.upper() not in generic_phrases:
                station_name = cand

    if not station_code:
        m_sc = re.search(r'(?:Station|Stn)\s*Code\s*[:=\-]?\s*([A-Z]{2,5})\b', full_text, re.IGNORECASE)
        if m_sc:
            station_code = m_sc.group(1).upper()

    # 2. Station ID (handle common CAD typos like "Staion ID:520" and SHX OCR "1D:520")
    m_id = re.search(r'(?:Station|Staion|Stn\.?)\s*[I1]D\s*[:=\-]?\s*(\d{2,6})\b', header_text + "\n" + full_text, re.IGNORECASE)
    if m_id:
        station_id = m_id.group(1).strip()

    # 3. KM Details (prioritize explicit KM in header e.g. "Km.121.80." over trackside numbers)
    m_hdr_km = re.search(r'\bKM[\s.:=\-]*(\d{1,4}(?:\.\d{1,3})?)', header_text, re.IGNORECASE)
    if m_hdr_km:
        station_km = f"KM {m_hdr_km.group(1)}"
    else:
        m_stn_km = re.search(r'(?:STN\.?|STATION|CENTER|CENTRE)\s*KM[\s.:=\-]*(\d{1,4}(?:\.\d{1,3})?)', full_text, re.IGNORECASE)
        if m_stn_km:
            station_km = f"KM {m_stn_km.group(1)}"
        else:
            kms = []
            for m_k in re.finditer(r'\bKM[\s.:=\-]*(\d{1,4}(?:\.\d{1,3})?)\b', full_text, re.IGNORECASE):
                try:
                    v = float(m_k.group(1))
                    if 0 < v < 5000:
                        kms.append(v)
                except Exception:
                    pass
            if len(kms) == 1:
                station_km = f"KM {kms[0]}"
            elif len(kms) > 1:
                mn, mx = min(kms), max(kms)
                station_km = f"KM {mn}" if abs(mn - mx) < 0.001 else f"KM {mn} - {mx}"

    # 4. Division / Section
    m_div = re.search(r'([A-Za-z]+)\s+Division\b', full_text, re.IGNORECASE)
    if m_div:
        division = m_div.group(1).strip()
    m_sec = re.search(r'Section\s*[:=\-]?\s*([A-Za-z0-9\s\-/]{3,28})', full_text, re.IGNORECASE)
    if m_sec:
        sec_cand = m_sec.group(1).split('\n')[0].strip(" |_-:")
        if not sec_cand.upper().startswith("B "):
            section = sec_cand

    return {
        'stationName': station_name,
        'stationCode': station_code,
        'stationId': station_id,
        'stationKm': station_km,
        'division': division,
        'section': section,
    }


def main():
    if len(sys.argv) < 2:
        print("Usage: python pdfOcrWorker.py <pdf_path> [page_num] [output_json_path]")
        sys.exit(1)

    if '--bounds' in sys.argv:
        pdf_path = sys.argv[1]
        page_num = int(sys.argv[2]) if len(sys.argv) > 2 and sys.argv[2].isdigit() else 1
        bounds = get_pdf_bounds(pdf_path, page_num)
        print(json.dumps(bounds, ensure_ascii=False))
        return

    if '--metadata' in sys.argv:
        pdf_path = sys.argv[1]
        page_num = int(sys.argv[2]) if len(sys.argv) > 2 and sys.argv[2].isdigit() else 1
        meta = get_pdf_metadata(pdf_path, page_num)
        print(json.dumps(meta, ensure_ascii=False))
        return
        
    pdf_path = sys.argv[1]
    page_num = int(sys.argv[2]) if len(sys.argv) > 2 else 1
    output_path = sys.argv[3] if len(sys.argv) > 3 else None
    
    res = process_pdf(pdf_path, page_num)
    
    if output_path:
        with open(output_path, 'w', encoding='utf-8') as f:
            json.dump(res, f, ensure_ascii=False)
        print(f"OK: Wrote {res['textCount']} texts, {len(res['cadData']['circles'])} circles to {output_path}")
    else:
        print(json.dumps(res, ensure_ascii=False))

if __name__ == '__main__':
    main()
