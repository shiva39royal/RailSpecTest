import { execFile } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);
import {
  CadDocumentData,
  ComponentRelationship,
  DocumentMetadata,
  ExtractedComponent,
  ExtractionSettings,
  KavachTableId,
  TableRowRecord,
  UploadedDrawing,
  ValidationIssue,
} from '../src/types/project';
import {
  KAVACH_SPEC_TABLES,
  createEmptyMetadata,
  createEmptyTables,
} from '../src/spec/kavachSpecSchema';
import {
  assignGroupedTable1Sno,
  classifySignalByStrictRules,
  deriveMovementAuthorityFromExitAspect,
  isCellEmpty,
  normalizeComponentByPrefix,
  parseRfidSequence,
  recalculateDependentTables,
  validateKavachDataset,
} from '../src/engine/kavachEngine';
import { parseDwgBuffer, parseDxfBuffer } from './cadParser';
import {
  extractComponentsFromCad,
  type DeterministicCadExtraction,
} from './cadComponentExtractor';
import { extractPdfPageAsCadDocument, getPdfPageMetadata, resolvePythonBinary } from './pdfProcessor';

export interface ExtractionRequestPayload {
  drawing: UploadedDrawing;
  filePath: string;
  companionDrawings?: Array<{ drawing: UploadedDrawing; filePath: string }>;
  pageNumber?: number;
  pageRange?: string;
  settings: ExtractionSettings;
}

export interface ExtractionResultPayload {
  extractionSummary: string;
  missingCompanionInfo: string[];
  metadata: DocumentMetadata;
  components: ExtractedComponent[];
  relationships: ComponentRelationship[];
  tables: Record<KavachTableId, TableRowRecord[]>;
  validationIssues: ValidationIssue[];
}

function parseTargetPageNumber(pageNumber?: number, pageRange?: string): number {
  if (typeof pageNumber === 'number' && Number.isFinite(pageNumber) && pageNumber >= 1) {
    return Math.floor(pageNumber);
  }
  if (pageRange) {
    const m = pageRange.match(/(\d+)/);
    if (m) {
      const n = Number.parseInt(m[1], 10);
      if (Number.isFinite(n) && n >= 1) return n;
    }
  }
  return 1;
}

function clusterTable1RowsByRoute(rows: TableRowRecord[]): TableRowRecord[] {
  const buckets = new Map<string, TableRowRecord[]>();
  const order: string[] = [];

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const entry = (row.cells.entrySignal || '').trim().toUpperCase();
    const exit = (row.cells.exitSignal || '').trim().toUpperCase();
    const sec = (row.cells.sectionType || '').trim().toUpperCase();
    const line = (row.cells.line || '').trim().toUpperCase();
    const sigType = (row.cells.signalType || '').trim().toUpperCase();
    const key = entry && exit ? `${entry}||${exit}||${sec}||${line}||${sigType}` : `__row_${i}`;

    let list = buckets.get(key);
    if (!list) {
      list = [];
      buckets.set(key, list);
      order.push(key);
    }
    list.push(row);
  }

  const clustered: TableRowRecord[] = [];
  for (const key of order) {
    clustered.push(...(buckets.get(key) || []));
  }
  return clustered;
}

function stripDisallowedTins(rawTins: string, disallowed: Set<string>): string {
  if (!rawTins || rawTins.trim() === '-' || disallowed.size === 0) return rawTins;
  const kept = rawTins
    .split(/[,;]+/)
    .map((s) => s.trim())
    .filter((tok) => tok && tok !== '-' && !disallowed.has(tok.toUpperCase()));
  return kept.length > 0 ? kept.join(', ') : '-';
}

function sanitizeExtractedTables(
  tables: Record<KavachTableId, TableRowRecord[]>
): Record<KavachTableId, TableRowRecord[]> {
  const blockSectionTins = new Set<string>();
  for (const row of tables.table2_block_section) {
    const tin = (row.cells.blockSectionTin || '').trim().toUpperCase();
    if (tin && tin !== '-') blockSectionTins.add(tin);
  }

  // Expand compound aspectExit entries (e.g. "Green / Double Yellow") into individual aspect rows
  // and derive Movement Authority (Exit Green -> 4, Double Yellow -> 3, Yellow -> 2, Red/Nil/Blank/- -> 1)
  const expandedT1: TableRowRecord[] = [];
  for (const row of tables.table1_control) {
    const rawExit = (row.cells.aspectExit || '').trim();
    if (rawExit.includes('/')) {
      const parts = rawExit.split('/').map((p) => p.trim()).filter(Boolean);
      parts.forEach((part, subIdx) => {
        const nextMa = deriveMovementAuthorityFromExitAspect(part);
        const nextCells: Record<string, string> = {
          ...row.cells,
          aspectExit: part,
          movementAuthority: nextMa,
        };
        const nextMeta = { ...row.cellMeta };
        nextMeta.aspectExit = {
          source: 'calculated',
          originalValue: part,
          trace: 'Split compound aspect exit into individual aspect row',
        };
        nextMeta.movementAuthority = {
          source: 'calculated',
          originalValue: nextMa,
          trace: `Movement Authority ${nextMa} derived from Exit Aspect "${part}"`,
        };
        expandedT1.push({
          ...row,
          rowId: `${row.rowId}_asp${subIdx}`,
          cells: nextCells,
          cellMeta: nextMeta,
        });
      });
    } else {
      const nextMa = deriveMovementAuthorityFromExitAspect(rawExit);
      const nextCells: Record<string, string> = {
        ...row.cells,
        movementAuthority: nextMa,
      };
      const nextMeta = { ...row.cellMeta };
      nextMeta.movementAuthority = {
        source: 'calculated',
        originalValue: nextMa,
        trace: `Movement Authority ${nextMa} derived from Exit Aspect "${rawExit || 'Nil'}"`,
      };
      expandedT1.push({
        ...row,
        cells: nextCells,
        cellMeta: nextMeta,
      });
    }
  }

  const signalFootTagMap = new Map<string, string>();
  const strictNormalizedT1 = expandedT1.map((row) => {
    const entryRaw = (row.cells.entrySignal || '').trim();
    const nextCells = { ...row.cells };
    const nextMeta = { ...row.cellMeta };

    if (entryRaw) {
      const strict = classifySignalByStrictRules(
        entryRaw,
        nextCells.line,
        nextCells.signalType,
        nextCells.sectionType
      );
      nextCells.sectionType = strict.sectionType;
      nextMeta.sectionType = {
        source: 'calculated',
        originalValue: strict.sectionType,
        trace: `Strict rule: ${strict.sectionType}`,
      };
      nextCells.signalType = strict.signalType;
      nextMeta.signalType = {
        source: 'calculated',
        originalValue: strict.signalType,
        trace: `Strict rule: ${strict.signalType}`,
      };
    }

    return { ...row, cells: nextCells, cellMeta: nextMeta };
  });

  const clusteredT1 = clusterTable1RowsByRoute(strictNormalizedT1).map((row) => {
    const entry = (row.cells.entrySignal || '').trim().toUpperCase();
    const footTag = (row.cells.entryFootTag || '').trim().toUpperCase();
    if (entry && footTag) signalFootTagMap.set(entry, footTag);

    const sigType = (row.cells.signalType || '').toLowerCase();
    const isCallingOn = sigType.includes('calling');
    const nextCells = { ...row.cells };
    const nextMeta = { ...row.cellMeta };

    if (isCallingOn) {
      if (nextCells.tinsFree && nextCells.tinsFree !== '-') {
        nextCells.tinsFree = '-';
        nextMeta.tinsFree = {
          source: 'calculated',
          trace: 'Calling-On signals do not prove TINs per Cl. I.2.11.12',
        };
      }
    } else if (blockSectionTins.size > 0 && nextCells.tinsFree && nextCells.tinsFree !== '-') {
      const cleaned = stripDisallowedTins(nextCells.tinsFree, blockSectionTins);
      if (cleaned !== nextCells.tinsFree) {
        nextCells.tinsFree = cleaned;
        nextMeta.tinsFree = {
          source: 'calculated',
          trace: 'Excluded Block Section TIN per Cl. I.2.11.12',
        };
      }
    }

    return { ...row, cells: nextCells, cellMeta: nextMeta };
  });

  const sanitizedT6 = tables.table6_tsl_control.map((row) => {
    const nextCells = { ...row.cells };
    const nextMeta = { ...row.cellMeta };

    const aspectEntry = (nextCells.aspectEntry || '').trim();
    if (aspectEntry && !/^(red\/blank|blank)$/i.test(aspectEntry)) {
      nextCells.aspectEntry = /^blank$/i.test(aspectEntry) ? 'Blank' : 'Red/Blank';
      nextMeta.aspectEntry = {
        source: 'calculated',
        trace: 'Enforced RDSO TSL Entry Signal aspect per Cl. I.2.12.10',
      };
    }

    const exit = (nextCells.tslExitSignal || '').trim().toUpperCase();
    const exitFootTag = signalFootTagMap.get(exit);
    if (exitFootTag && nextCells.enRouteTags) {
      const links = parseRfidSequence(nextCells.enRouteTags);
      if (links.some((l) => l.tagId.toUpperCase() === exitFootTag)) {
        const filtered = links.filter((l) => l.tagId.toUpperCase() !== exitFootTag);
        nextCells.enRouteTags =
          filtered.length > 0
            ? filtered.map((l) => `(${l.distance}, ${l.tagId})`).join(', ')
            : '-';
        nextMeta.enRouteTags = {
          source: 'calculated',
          trace: `Excluded Exit Signal foot tag (${exitFootTag}) per Cl. I.2.12.16`,
        };
      }
    }

    if (blockSectionTins.size > 0 && nextCells.tinsFree && nextCells.tinsFree !== '-') {
      const cleaned = stripDisallowedTins(nextCells.tinsFree, blockSectionTins);
      if (cleaned !== nextCells.tinsFree) {
        nextCells.tinsFree = cleaned;
        nextMeta.tinsFree = {
          source: 'calculated',
          trace: 'Excluded Block Section TIN per Cl. I.2.12.14',
        };
      }
    }

    return { ...row, cells: nextCells, cellMeta: nextMeta };
  });

  return {
    ...tables,
    table1_control: assignGroupedTable1Sno(clusteredT1),
    table6_tsl_control: sanitizedT6,
  };
}

async function resolveCadDocumentOffline(
  drawing: UploadedDrawing,
  filePath: string,
  targetPage: number
): Promise<{
  cadData: CadDocumentData;
  sourceLabel: string;
  vectorSummary: string;
  isToc?: boolean;
  tocMetadata?: Partial<DocumentMetadata>;
  tocTables?: Record<KavachTableId, TableRowRecord[]>;
  pdfMetadata?: Awaited<ReturnType<typeof getPdfPageMetadata>>;
}> {
  if (drawing.format === 'PDF') {
    if (!filePath || !fs.existsSync(filePath)) {
      throw new Error(
        `PDF file "${drawing.fileName}" is no longer available on disk. Please re-upload the drawing.`
      );
    }
    const pdfResult = await extractPdfPageAsCadDocument(filePath, targetPage);
    if (pdfResult.textCount === 0 && !pdfResult.isToc) {
      throw new Error(
        `Page ${targetPage} of "${drawing.fileName}" is a scanned/rasterized image with 0 embedded vector text annotations. Offline extraction parses native vector geometry and text directly (no external AI or OCR required). Please upload a vector DWG, DXF, or vector-based PDF layout sheet (e.g., Page 15 of the RDSO Reference Spec PDF).`
      );
    }
    return {
      cadData: pdfResult.cadData,
      sourceLabel: `${drawing.fileName} (Page ${targetPage})`,
      vectorSummary: `${pdfResult.textCount} native PDF text items & ${pdfResult.vectorPathCount} vector primitives`,
      isToc: Boolean(pdfResult.isToc),
      tocMetadata: pdfResult.tocMetadata,
      tocTables: pdfResult.tocTables,
      pdfMetadata: pdfResult.pdfMetadata,
    };
  }

  // DWG / DXF
  let cadData = drawing.cadData;
  if (!cadData && filePath && fs.existsSync(filePath)) {
    const buf = fs.readFileSync(filePath);
    cadData = drawing.format === 'DXF' ? parseDxfBuffer(buf) : await parseDwgBuffer(buf);
  }
  if (!cadData) {
    throw new Error(
      `No vector CAD data available for "${drawing.fileName}". Please re-upload the DWG or DXF file.`
    );
  }
  return {
    cadData: {
      ...cadData,
      textAnnotations: [...cadData.textAnnotations],
    },
    sourceLabel: drawing.fileName,
    vectorSummary: `${cadData.totalEntityCount.toLocaleString()} CAD entities, ${cadData.layers.length} layers, & ${cadData.textAnnotations.length} text annotations`,
  };
}

/**
 * Extracts optional metadata hints (Division, Section, SIP/TOC Ref, Drawing No, Speed)
 * and structured TOC table rows from attached companion sheets purely offline.
 */
async function scanCompanionHintsOffline(
  companions: Array<{ drawing: UploadedDrawing; filePath: string }>
): Promise<{
  hints: Partial<DocumentMetadata>;
  companionTables: Record<KavachTableId, TableRowRecord[]>;
}> {
  const hints: Partial<DocumentMetadata> = {};
  const companionTables: Record<KavachTableId, TableRowRecord[]> = createEmptyTables();

  for (const comp of companions) {
    let textCorpus = '';
    try {
      if (comp.drawing.format === 'PDF' && comp.filePath && fs.existsSync(comp.filePath)) {
        const pdf = await extractPdfPageAsCadDocument(comp.filePath, 1);
        textCorpus = pdf.cadData.textAnnotations.map((t) => t.text).join('\n');

        // Merge structured TOC tables from companion sheet if present
        if (pdf.tocTables) {
          for (const [tId, rows] of Object.entries(pdf.tocTables)) {
            const tableKey = tId as KavachTableId;
            if (Array.isArray(rows) && rows.length > 0 && companionTables[tableKey]) {
              companionTables[tableKey].push(...rows);
            }
          }
        }

        // Merge metadata extracted from companion TOC if present
        if (pdf.tocMetadata) {
          if (pdf.tocMetadata.stationName && !hints.stationName) hints.stationName = pdf.tocMetadata.stationName;
          if (pdf.tocMetadata.stationId && !hints.stationId) hints.stationId = pdf.tocMetadata.stationId;
          if (pdf.tocMetadata.division && !hints.division) hints.division = pdf.tocMetadata.division;
          if (pdf.tocMetadata.section && !hints.section) hints.section = pdf.tocMetadata.section;
          if (pdf.tocMetadata.sipRef && !hints.sipRef) hints.sipRef = pdf.tocMetadata.sipRef;
          if (pdf.tocMetadata.tocRef && !hints.tocRef) hints.tocRef = pdf.tocMetadata.tocRef;
        }
      } else if (comp.drawing.cadData) {
        textCorpus = comp.drawing.cadData.textAnnotations.map((t) => t.text).join('\n');
      } else if (comp.filePath && fs.existsSync(comp.filePath)) {
        const buf = fs.readFileSync(comp.filePath);
        const parsed =
          comp.drawing.format === 'DXF' ? parseDxfBuffer(buf) : await parseDwgBuffer(buf);
        textCorpus = parsed.textAnnotations.map((t) => t.text).join('\n');
      }
    } catch {
      continue;
    }

    if (!textCorpus) continue;

    if (!hints.division) {
      const m = textCorpus.match(/DIVISION\s*[:\-]\s*([A-Z0-9 .\-/]{2,40})/i);
      if (m) hints.division = m[1].trim();
    }
    if (!hints.section) {
      const m = textCorpus.match(/SECTION\s*[:\-]\s*([A-Z0-9 .\-/]{2,50})/i);
      if (m) hints.section = m[1].trim();
    }
    if (!hints.sectionSpeedKmph) {
      const m = textCorpus.match(/(?:SECTION\s*SPEED|MAX\.?\s*SPEED)\s*[:\-]?\s*(\d{2,3})\s*(?:KMPH|KM\/H)?/i);
      if (m) hints.sectionSpeedKmph = m[1];
    }
    if (!hints.drawingNo) {
      const m = textCorpus.match(/(?:DRG\.?\s*NO\.?|DRAWING\s*NO\.?)\s*[:\-]\s*([A-Z0-9._\-/]{3,40})/i);
      if (m) hints.drawingNo = m[1].trim();
    }
    if (comp.drawing.role === 'sip_toc') {
      if (!hints.sipRef) hints.sipRef = comp.drawing.fileName;
      if (!hints.tocRef) hints.tocRef = comp.drawing.fileName;
    }
  }
  return { hints, companionTables };
}

/**
 * 100% Offline Deterministic KAVACH Extraction Engine.
 * Parses native DWG, DXF, and Vector PDF geometry + spatial text locally on the server
 * with zero external AI models and zero API keys required.
 */
export async function runDynamicExtraction(
  req: ExtractionRequestPayload
): Promise<ExtractionResultPayload> {
  const targetPage = parseTargetPageNumber(req.pageNumber, req.pageRange);
  const resolvedDoc = await resolveCadDocumentOffline(
    req.drawing,
    req.filePath,
    targetPage
  );
  const { cadData, sourceLabel, vectorSummary } = resolvedDoc;

  // Run deterministic offline CAD/PDF vector extraction
  let detResult: DeterministicCadExtraction = extractComponentsFromCad(
    cadData,
    sourceLabel,
    req.settings
  );

  const countCompCat = (cat: string) =>
    (detResult.components || []).filter((c) => c.category === cat).length;

  // Pass 2 (DWG/DXF only): High-DPI Tiled Vector Rasterizer & 4-Direction Head Zoom OCR
  // Recovers SHX/exploded vector text (Station headers, Signal labels, Points, TCs, RFIDs)
  if (
    req.drawing.format !== 'PDF' &&
    cadData.entities.length > 0 &&
    (cadData.textAnnotations.length < 180 ||
      countCompCat('signal') < 8 ||
      countCompCat('point') === 0 ||
      countCompCat('track_circuit') === 0 ||
      (detResult.reviewCandidates || []).some((rc) => !rc.isShunt))
  ) {
    const dwgOcrScript = path.resolve(process.cwd(), 'server', 'dwgRasterOcr.py');
    if (fs.existsSync(dwgOcrScript)) {
      const tmpIn = path.join(os.tmpdir(), `dwg_ocr_in_${Date.now()}.ndjson`);
      const tmpOut = path.join(os.tmpdir(), `dwg_ocr_out_${Date.now()}.json`);
      try {
        const reviewCandidates = (detResult.reviewCandidates || []).map((rc) => ({
          id: rc.id,
          x: rc.x,
          y: rc.y,
          minX: rc.minX,
          maxX: rc.maxX,
          minY: rc.minY,
          maxY: rc.maxY,
        }));
        const fd = fs.openSync(tmpIn, 'w');
        try {
          fs.writeSync(fd, JSON.stringify({ bounds: cadData.bounds, reviewCandidates }) + '\n');
          const batchSize = 2000;
          for (let i = 0; i < cadData.entities.length; i += batchSize) {
            const batch = cadData.entities.slice(i, i + batchSize).map((e) => ({
              type: e.type,
              center: e.center,
              radius: e.radius,
              points: e.points,
            }));
            fs.writeSync(fd, JSON.stringify(batch) + '\n');
          }
        } finally {
          fs.closeSync(fd);
        }

        const pythonBin = resolvePythonBinary();
        const dwgOcrTimeoutMs = Math.max(360000, Math.min(900000, 240000 + reviewCandidates.length * 2000));
        await execFileAsync(pythonBin, [dwgOcrScript, tmpIn, tmpOut], { timeout: dwgOcrTimeoutMs });
        if (fs.existsSync(tmpOut)) {
          const ocrData: {
            annotations?: Array<{ id?: string; text: string; x: number; y: number; height?: number; confidence?: number }>;
            headLabels?: Record<string, Array<{ text: string; x: number; y: number; confidence?: number }>>;
          } = JSON.parse(fs.readFileSync(tmpOut, 'utf8'));
          const combinedAnns: Array<{ id?: string; text: string; x: number; y: number; height?: number; confidence?: number }> = [
            ...(ocrData.annotations || []),
          ];
          for (const [hid, hlList] of Object.entries(ocrData.headLabels || {})) {
            for (let hi = 0; hi < hlList.length; hi++) {
              const hTok = hlList[hi];
              combinedAnns.push({
                id: `dwg_head_${hid}_${hi}`,
                text: hTok.text,
                x: hTok.x,
                y: hTok.y,
                height: 1.8,
                confidence: hTok.confidence,
              });
            }
          }
          let added = 0;
          for (let idx = 0; idx < combinedAnns.length; idx++) {
            const tok = combinedAnns[idx];
            const cleanTxt = (tok.text || '').trim();
            if (!cleanTxt) continue;
            const dupExisting = cadData.textAnnotations.some(
              (nt) =>
                nt.text.trim().toUpperCase() === cleanTxt.toUpperCase() &&
                Math.hypot(nt.x - tok.x, nt.y - tok.y) <= 5
            );
            if (dupExisting) continue;
            cadData.textAnnotations.push({
              id: tok.id || `dwg_ocr_${idx}`,
              text: cleanTxt,
              x: tok.x,
              y: tok.y,
              height: tok.height || 1.4,
              layer: 'OCR_TEXT',
              confidence: tok.confidence,
            });
            added++;
          }
          if (added > 0) {
            detResult = extractComponentsFromCad(cadData, sourceLabel, req.settings);
          }
        }
      } catch (err) {
        console.warn('[DWG Raster OCR] Falling back to existing CAD annotations:', (err as Error)?.message || err);
      } finally {
        try { fs.unlinkSync(tmpIn); } catch { /* ignore */ }
        try { fs.unlinkSync(tmpOut); } catch { /* ignore */ }
      }
    }
  }

  // Pass 3: Targeted whole-head & turnout/TC anchor OCR via signalLabelOcr.py
  const unlabeledCandidates = detResult.reviewCandidates || [];
  const anchorCandidates = detResult.ocrAnchors || [];
  if ((unlabeledCandidates.length > 0 || anchorCandidates.length > 0) && req.filePath && fs.existsSync(req.filePath)) {
    const scriptPath = path.resolve(process.cwd(), 'server', 'signalLabelOcr.py');
    if (fs.existsSync(scriptPath)) {
      const targets: Array<{
        id: string;
        x: number;
        y: number;
        minX: number;
        maxX: number;
        minY: number;
        maxY: number;
        allowPointsTcs?: boolean;
        polylines?: number[][][];
      }> = [];
      const pushTarget = (
        id: string,
        x: number,
        y: number,
        minX: number,
        maxX: number,
        minY: number,
        maxY: number,
        allowPointsTcs: boolean
      ) => {
        if (req.drawing.format === 'PDF') {
          targets.push({ id, x, y, minX, maxX, minY, maxY, allowPointsTcs });
          return;
        }
        const headH = Math.max(2, maxY - minY);
        const padX = Math.max(8, headH * 9);
        const padY = Math.max(5, headH * 5.5);
        const polylines: number[][][] = [];
        for (const e of cadData.entities) {
          if (e.points && e.points.length >= 2 && (e.type === 'LINE' || e.type === 'LWPOLYLINE' || e.type === 'POLYLINE')) {
            const pts = e.points;
            if (pts.some((p) => p.x >= minX - padX && p.x <= maxX + padX && p.y >= minY - padY && p.y <= maxY + padY)) {
              polylines.push(pts.map((p) => [p.x, p.y]));
            }
          }
        }
        // Allow all candidates in large stations without hard truncation
        if (
          targets.some(
            (ex) =>
              Boolean(ex.allowPointsTcs) === allowPointsTcs &&
              Math.hypot(ex.x - x, ex.y - y) <= Math.max(4, headH * 0.65)
          )
        ) {
          return;
        }
        targets.push({ id, x, y, minX, maxX, minY, maxY, allowPointsTcs, polylines });
      };

      const prioritizedUnlabeled = [...unlabeledCandidates].sort((a, b) => Number(Boolean(a.isShunt)) - Number(Boolean(b.isShunt)));
      for (const s of prioritizedUnlabeled) {
        pushTarget(s.id, s.x, s.y, s.minX, s.maxX, s.minY, s.maxY, false);
      }
      for (const anc of anchorCandidates) {
        const span = 6;
        pushTarget(anc.id, anc.x, anc.y, anc.x - span, anc.x + span, anc.y - span, anc.y + span, true);
      }

      if (targets.length > 0) {
        const tmpIn = path.join(os.tmpdir(), `sig_ocr_in_${Date.now()}.json`);
        const tmpOut = path.join(os.tmpdir(), `sig_ocr_out_${Date.now()}.json`);
        try {
          fs.writeFileSync(
            tmpIn,
            JSON.stringify({
              mode: req.drawing.format === 'PDF' ? 'pdf' : 'dwg',
              filePath: req.filePath,
              pageNum: targetPage,
              boundsWidth: cadData.bounds.width,
              boundsHeight: cadData.bounds.height,
              targets,
            })
          );
          const pythonBin = resolvePythonBinary();
          const sigOcrTimeoutMs = Math.max(120000, Math.min(600000, 60000 + targets.length * 2000));
          await execFileAsync(pythonBin, [scriptPath, tmpIn, tmpOut], { timeout: sigOcrTimeoutMs });
          if (fs.existsSync(tmpOut)) {
            const ocrMap: Record<string, Array<{ text: string; x: number; y: number; confidence?: number }>> = JSON.parse(
              fs.readFileSync(tmpOut, 'utf8')
            );
            let added = 0;
            for (const [tid, toks] of Object.entries(ocrMap)) {
              const isShuntCrop = tid.startsWith('rev_sh_');
              for (let idx = 0; idx < toks.length; idx++) {
                const tok = toks[idx];
                const rawText = (tok.text || '').trim();
                const normText = rawText.toUpperCase().replace(/^SH[-\s]?/, '');
                const dupExisting = cadData.textAnnotations.some((nt) => {
                  const nClean = nt.text.trim().toUpperCase().replace(/^SH[-\s]?/, '');
                  return (
                    (nt.text.trim().toUpperCase() === rawText.toUpperCase() || (nClean === normText && /^\d{1,3}[A-D]?$/i.test(nClean))) &&
                    Math.hypot(nt.x - tok.x, nt.y - tok.y) <= (isShuntCrop ? 8 : 4)
                  );
                });
                const isClippedDigitFrag =
                  /^\d$/.test(normText) &&
                  cadData.textAnnotations.some((nt) => {
                    const nClean = nt.text.trim().toUpperCase();
                    return (
                      nClean.length > normText.length &&
                      /^[A-Z]?\d{2,}[A-D]?$/i.test(nClean) &&
                      nClean.endsWith(normText) &&
                      Math.hypot(nt.x - tok.x, nt.y - tok.y) <= 6 &&
                      ((nt as { confidence?: number }).confidence ?? 99) >= (tok.confidence ?? 0)
                    );
                  });
                if (dupExisting || isClippedDigitFrag) continue;
                const shuntRc = isShuntCrop
                  ? unlabeledCandidates.find((rc) => rc.id === tid)
                  : undefined;
                const nearOwnShuntCrop =
                  !shuntRc ||
                  (tok.x >= shuntRc.minX - Math.max(28, (shuntRc.maxX - shuntRc.minX) * 1.8) &&
                    tok.x <= shuntRc.maxX + Math.max(28, (shuntRc.maxX - shuntRc.minX) * 1.8) &&
                    tok.y >= shuntRc.minY - Math.max(22, (shuntRc.maxY - shuntRc.minY) * 1.8) &&
                    tok.y <= shuntRc.maxY + Math.max(22, (shuntRc.maxY - shuntRc.minY) * 1.8));
                const nearMainReview =
                  unlabeledCandidates.some(
                    (mc) =>
                      !mc.isShunt &&
                      tok.x >= mc.minX - 24 &&
                      tok.x <= mc.maxX + 24 &&
                      tok.y >= mc.minY - 20 &&
                      tok.y <= mc.maxY + 20
                  ) ||
                  detResult.components.some(
                    (comp) =>
                      comp.category === 'signal' &&
                      !/shunt/i.test(comp.subType || '') &&
                      comp.coordinates &&
                      Math.hypot(comp.coordinates.x - tok.x, comp.coordinates.y - tok.y) <=
                        (shuntRc ? Math.hypot(shuntRc.x - tok.x, shuntRc.y - tok.y) * 1.15 : 18)
                  );
                const finalTokText =
                  isShuntCrop && nearOwnShuntCrop && !nearMainReview && /^[1-9]\d?$/i.test(rawText)
                    ? `SH${rawText.toUpperCase()}`
                    : rawText;
                cadData.textAnnotations.push({
                  id: `sig_ocr_${tid}_${idx}`,
                  text: finalTokText,
                  x: tok.x,
                  y: tok.y,
                  height: 1.4,
                  layer: 'SIG_OCR',
                  confidence: tok.confidence,
                });
                added++;
              }
            }
            if (added > 0) {
              detResult = extractComponentsFromCad(cadData, sourceLabel, req.settings);
            }
          }
        } catch (err) {
          console.warn('[Signal Label OCR] Falling back to existing signals:', (err as Error)?.message || err);
        } finally {
          try { fs.unlinkSync(tmpIn); } catch { /* ignore */ }
          try { fs.unlinkSync(tmpOut); } catch { /* ignore */ }
        }
      }
    }
  }

  // Scan any attached companion sheets purely offline for supplemental metadata references and tables
  const companionData =
    req.companionDrawings && req.companionDrawings.length > 0
      ? await scanCompanionHintsOffline(req.companionDrawings)
      : { hints: {}, companionTables: createEmptyTables() };
  const companionHints = companionData.hints;
  const companionTables = companionData.companionTables;

  // Hydrate DocumentMetadata cleanly
  const emptyMeta = createEmptyMetadata();
  const hints = detResult.metadataHints || {};
  const primaryTocMeta = resolvedDoc.tocMetadata || {};
  const pdfHeaderMeta =
    req.drawing.format === 'PDF'
      ? resolvedDoc.pdfMetadata && Object.values(resolvedDoc.pdfMetadata).some(Boolean)
        ? resolvedDoc.pdfMetadata
        : req.filePath && fs.existsSync(req.filePath)
          ? await getPdfPageMetadata(req.filePath, targetPage)
          : null
      : null;

  const pickStationName = (): string => {
    const hName = String(hints.stationName || '').trim();
    const pdfName = String(pdfHeaderMeta?.stationName || '').trim();
    const hCode = String(hints.stationCode || '').trim().toUpperCase();
    const pdfCode = String(pdfHeaderMeta?.stationCode || '').trim().toUpperCase();
    if (
      pdfName &&
      (!hName ||
        hName.length < 4 ||
        (pdfName.length > hName.length &&
          (pdfName.toUpperCase().includes(hName.toUpperCase()) || (hCode && pdfCode === hCode))))
    ) {
      return pdfName;
    }
    return String(hName || primaryTocMeta.stationName || companionHints.stationName || pdfName || '').trim();
  };
  const pickStationCode = (chosenName: string): string => {
    const hCode = String(hints.stationCode || '').trim();
    const pdfCode = String(pdfHeaderMeta?.stationCode || '').trim();
    if (pdfCode && (!hCode || hCode === hints.stationName || (chosenName === pdfHeaderMeta?.stationName && pdfCode.length <= 6))) {
      return pdfCode;
    }
    return String(hCode || primaryTocMeta.stationCode || companionHints.stationCode || pdfCode || '').trim();
  };
  const resolvedStationName = pickStationName();
  const resolvedStationCode = pickStationCode(resolvedStationName);

  const metadata: DocumentMetadata = {
    ...emptyMeta,
    stationName: resolvedStationName,
    stationCode: resolvedStationCode,
    stationId: String(
      hints.stationId || primaryTocMeta.stationId || companionHints.stationId || pdfHeaderMeta?.stationId || ''
    ).trim(),
    stationKm: String(
      hints.stationKm || primaryTocMeta.stationKm || companionHints.stationKm || pdfHeaderMeta?.stationKm || ''
    ).trim(),
    division: String(
      hints.division || primaryTocMeta.division || companionHints.division || pdfHeaderMeta?.division || ''
    ).trim(),
    section: String(
      hints.section || primaryTocMeta.section || companionHints.section || pdfHeaderMeta?.section || ''
    ).trim(),
    sectionSpeedKmph: String(hints.sectionSpeedKmph || companionHints.sectionSpeedKmph || '').trim(),
    versionControl: String(hints.versionControl || emptyMeta.versionControl).trim(),
    sipRef: String(hints.sipRef || primaryTocMeta.sipRef || companionHints.sipRef || '').trim(),
    tocRef: String(hints.tocRef || primaryTocMeta.tocRef || companionHints.tocRef || '').trim(),
    rfidLayoutRef: String(hints.rfidLayoutRef || sourceLabel).trim(),
    drawingNo: String(hints.drawingNo || companionHints.drawingNo || '').trim(),
    signalsOverrideNotRequiredAtZeroSpeed: String(
      hints.signalsOverrideNotRequiredAtZeroSpeed || ''
    ).trim(),
    authorizedSpeedOnDetectionInOs: String(
      hints.authorizedSpeedOnDetectionInOs || ''
    ).trim(),
    preparedBy: String(hints.preparedBy || '').trim(),
    checkedBy: String(hints.checkedBy || '').trim(),
    revisions: [
      {
        revNo: '0',
        description: `Initial offline deterministic extraction from ${sourceLabel}`,
        date: new Date().toISOString().slice(0, 10),
      },
    ],
  };

  if (metadata.stationCode && !metadata.tableDocNo) {
    metadata.tableDocNo = `${metadata.stationCode}-KAVACH-CT-01`;
  }

  // Combine tables deterministically:
  // Use verified companion TOC tables when available for Table 1, Table 4, Table 6, Table 7,
  // while retaining CAD-generated rows for Tables 2, 3, 5, 6B or whenever companion table is empty.
  const baseTables: Record<KavachTableId, TableRowRecord[]> = createEmptyTables();
  const primaryTocTables = resolvedDoc.tocTables;

  for (const t of KAVACH_SPEC_TABLES) {
    const cadRows = detResult.tables[t.id] || [];
    const compRows = companionTables[t.id] || [];
    const directTocRows = primaryTocTables?.[t.id] || [];

    if (compRows.length > 0) {
      baseTables[t.id] = compRows;
    } else if (cadRows.length > 0) {
      baseTables[t.id] = cadRows;
    } else if (directTocRows.length > 0) {
      baseTables[t.id] = directTocRows;
    } else {
      baseTables[t.id] = [];
    }
  }

  // Normalize component classifications strictly by RDSO prefixes
  const componentsMap = new Map<string, ExtractedComponent>();
  for (const c of detResult.components || []) {
    const norm = normalizeComponentByPrefix(c);
    componentsMap.set(norm.label.toUpperCase(), norm);
  }

  // Companion sheets are used ONLY for metadata hints and table rows (handled earlier).
  // Signal/RFID identity comes solely from CAD detection — companion-sheet IDs are NOT trusted.

  const components: ExtractedComponent[] = Array.from(componentsMap.values());
  const relationships: ComponentRelationship[] = [...(detResult.relationships || [])];

  // If CAD generated 0 relationships but Table 1 has routes, create signal_route relationships from Table 1!
  if (relationships.filter((r) => r.type === 'signal_route').length === 0 && baseTables.table1_control.length > 0) {
    const seenRelKeys = new Set<string>();
    let relIdSeq = relationships.length + 1;
    for (const row of baseTables.table1_control) {
      const entry = (row.cells.entrySignal || '').trim();
      const exit = (row.cells.exitSignal || '').trim();
      if (!entry || !exit || exit === '-') continue;
      const key = `${entry.toUpperCase()}->${exit.toUpperCase()}`;
      if (seenRelKeys.has(key)) continue;
      seenRelKeys.add(key);

      const entryComp = componentsMap.get(entry.toUpperCase());
      const exitComp = componentsMap.get(exit.toUpperCase());
      relationships.push({
        id: `rel_t1_${relIdSeq++}`,
        type: 'signal_route',
        fromId: entryComp?.id || `sig_${entry}`,
        fromLabel: entry,
        toId: exitComp?.id || `sig_${exit}`,
        toLabel: exit,
        description: `Route ${entry} → ${exit} on ${row.cells.line || 'Track'}${row.cells.distanceMeters ? ` (${row.cells.distanceMeters}m)` : ''}: Tags [${row.cells.enRouteTags || '-'}]`,
      });
    }
  }

  // Drop route rows whose entry/exit signal ID is not in the detected CAD components set.
  const detectedSignalLabels = new Set(
    (detResult.components || [])
      .filter((c) => c.category === 'signal')
      .map((c) => c.label.toUpperCase())
  );
  const beforeCount = baseTables.table1_control.length;
  baseTables.table1_control = baseTables.table1_control.filter((row) => {
    const entry = (row.cells.entrySignal || '').trim().toUpperCase();
    const exit = (row.cells.exitSignal || '').trim().toUpperCase();
    if (entry && !detectedSignalLabels.has(entry)) return false;
    if (exit && exit !== '-' && !detectedSignalLabels.has(exit)) return false;
    return true;
  });
  const dropped = beforeCount - baseTables.table1_control.length;
  if (dropped > 0) {
    (detResult.missingCompanionInfo = detResult.missingCompanionInfo || []).push(
      `Dropped ${dropped} route row(s) with signal IDs not found in detected components.`
    );
  }

  // Enforce strict RDSO invariants, recalculations, and audit validation offline
  const sanitizedTables = sanitizeExtractedTables(baseTables);
  const calculatedTables = recalculateDependentTables(sanitizedTables, req.settings, metadata);
  const validationIssues = validateKavachDataset(metadata, calculatedTables, req.settings);

  const signalCount = components.filter((c) => c.category === 'signal').length;
  const tagCount = components.filter((c) => c.category === 'rfid_tag').length;
  const pointCount = components.filter((c) => c.category === 'point').length;
  const tinCount = components.filter((c) => c.category === 'tin').length;
  const totalTableRows = KAVACH_SPEC_TABLES.reduce(
    (sum, t) => sum + (calculatedTables[t.id]?.length || 0),
    0
  );

  const stationLabel = metadata.stationName
    ? `${metadata.stationName}${metadata.stationId ? ` (ID ${metadata.stationId})` : ''}`
    : sourceLabel;

  const extractionSummary =
    `Offline deterministic extraction completed for ${stationLabel} from ${vectorSummary}. ` +
    `Detected ${components.length} components (${signalCount} signals, ${tagCount} RFID tags, ${pointCount} points, ${tinCount} TINs), ` +
    `mapped ${relationships.length} forward/reverse signal routes, and generated ${totalTableRows} rows across all RDSO KAVACH tables.`;

  return {
    extractionSummary,
    missingCompanionInfo: detResult.missingCompanionInfo || [],
    metadata,
    components,
    relationships,
    tables: calculatedTables,
    validationIssues,
  };
}
