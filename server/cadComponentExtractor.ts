import type { CadDocumentData, ExtractionSettings } from '../src/types/project';
import type { DeterministicCadExtraction, OcrAnchorHint, ReviewSignalCandidate } from './extractor/types';
import { runStage1Structure } from './extractor/stage1Structure';
import { runStage2Anchors } from './extractor/stage2Anchors';
import { runStage3Signals } from './extractor/stage3Signals';
import { runStage4RoutingAndTables } from './extractor/stage4Routing';

export type { DeterministicCadExtraction, OcrAnchorHint, ReviewSignalCandidate };

/**
 * Modular 4-Stage Deterministic CAD/PDF Component & Topology Extractor:
 *   Stage 1: Sheet structure, metadata, non-track zoning, track rails, arrows & chambers
 *   Stage 2: Non-signal anchors (RFID, TCs/DPs, TINs, Gates, FM, Turnout Points) + Token Claiming
 *   Stage 3: Dedicated Signals-Only extraction (S, D, ID, A, C, SH, Auto 4-digit & Compound '/' Split)
 *   Stage 4: Start-to-End Arrow-Ordered Route Graph, Relationships & RDSO Tables 1-7
 */
export function extractComponentsFromCad(
  cad: CadDocumentData,
  fileName: string,
  settings: ExtractionSettings
): DeterministicCadExtraction {
  const s1 = runStage1Structure(cad);
  const s2 = runStage2Anchors(s1, s1.effectiveHeight || cad.bounds.height);
  const s3 = runStage3Signals(s1, s2, s1.effectiveWidth || cad.bounds.width);
  return runStage4RoutingAndTables(cad, fileName, settings, s1, s2, s3);
}
