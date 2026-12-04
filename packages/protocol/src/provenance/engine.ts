import type { Claim, Evidence } from "../memory/types.js";
import type { ClaimProvenance } from "./types.js";
import { computeConfidence } from "./confidence.js";

export function aggregateProvenance(
  claim: Claim,
  evidence: Evidence[],
  now: string
): ClaimProvenance {
  const activeEvidence = evidence.filter((e) => e.status === "active");

  const sourceAppIds = [
    ...new Set(activeEvidence.map((e) => e.lineage.origin_app_id)),
  ].sort();

  const allTimestamps = evidence.map((e) => e.observed_at);
  const activeTimestamps = activeEvidence.map((e) => e.observed_at);

  const firstObservedAt =
    allTimestamps.length > 0
      ? allTimestamps.reduce((min, t) => (t < min ? t : min))
      : null;

  const lastObservedAt =
    activeTimestamps.length > 0
      ? activeTimestamps.reduce((max, t) => (t > max ? t : max))
      : null;

  const confidence = computeConfidence(claim, evidence, now);

  return {
    source_app_ids: sourceAppIds,
    first_observed_at: firstObservedAt,
    last_observed_at: lastObservedAt,
    observation_count: activeEvidence.length,
    confidence_score: confidence.total,
    confidence_band: confidence.band,
    algorithm_version: "v1",
  };
}
