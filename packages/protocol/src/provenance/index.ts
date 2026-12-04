export type { ClaimProvenance, ConfidenceBand } from "./types.js";
export { aggregateProvenance } from "./engine.js";
export {
  computeConfidence,
  computeStateBase,
  computeEvidenceQuality,
  computeIndependentLineages,
  computeEvidenceVolume,
  computeRecencyPenalty,
  computeContradictionPenalty,
  scoreToBand,
  type ConfidenceBreakdown,
} from "./confidence.js";
