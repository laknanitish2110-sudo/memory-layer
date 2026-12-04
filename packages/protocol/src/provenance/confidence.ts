import type { Claim, Evidence, ClaimState, EvidenceTier } from "../memory/types.js";
import type { ConfidenceBand } from "./types.js";

const STATE_BASE: Record<ClaimState, number> = {
  DECLARED: 75,
  SUPPORTED: 60,
  OBSERVED: 40,
  CONTESTED: 20,
  UNKNOWN: 15,
  UNSUPPORTED: 10,
  STALE: 10,
  EXPIRED: 5,
};

const TIER_QUALITY_BONUS: Record<EvidenceTier, number> = {
  1: 15,
  2: 10,
  3: 8,
  4: 3,
  5: 0,
};

const RECENCY_BOUNDARIES_DAYS = [
  { maxDays: 7, penalty: 0 },
  { maxDays: 30, penalty: -3 },
  { maxDays: 90, penalty: -8 },
  { maxDays: 180, penalty: -15 },
] as const;
const RECENCY_BEYOND_180_PENALTY = -20;

export function computeStateBase(state: ClaimState): number {
  return STATE_BASE[state];
}

export function computeEvidenceQuality(activeEvidence: Evidence[]): number {
  if (activeEvidence.length === 0) return 0;

  let bestTier: EvidenceTier = 5;
  for (const e of activeEvidence) {
    if (e.source_type < bestTier) {
      bestTier = e.source_type;
    }
  }
  return TIER_QUALITY_BONUS[bestTier];
}

export function computeIndependentLineages(activeEvidence: Evidence[]): number {
  const uniqueOrigins = new Set<string>();
  for (const e of activeEvidence) {
    uniqueOrigins.add(e.lineage.origin_app_id);
  }

  const count = uniqueOrigins.size;
  if (count >= 3) return 12;
  if (count === 2) return 8;
  return 0;
}

export function computeEvidenceVolume(activeCount: number): number {
  if (activeCount <= 0) return 0;
  return Math.min(Math.floor(Math.log2(activeCount)) * 2, 8);
}

export function computeRecencyPenalty(
  lastObservedAt: string | null,
  now: string
): number {
  if (!lastObservedAt) return RECENCY_BEYOND_180_PENALTY;

  const lastMs = new Date(lastObservedAt).getTime();
  const nowMs = new Date(now).getTime();
  const daysSince = (nowMs - lastMs) / (1000 * 60 * 60 * 24);

  for (const boundary of RECENCY_BOUNDARIES_DAYS) {
    if (daysSince <= boundary.maxDays) return boundary.penalty;
  }
  return RECENCY_BEYOND_180_PENALTY;
}

export function computeContradictionPenalty(
  claim: Claim,
  allEvidence: Evidence[]
): number {
  if (claim.contradicted_by.length > 0) return -20;

  const hasRetracted = allEvidence.some((e) => e.status === "retracted");
  if (hasRetracted) return -5;

  return 0;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function scoreToBand(score: number): ConfidenceBand {
  if (score >= 70) return "high";
  if (score >= 40) return "medium";
  return "low";
}

export interface ConfidenceBreakdown {
  state_base: number;
  evidence_quality: number;
  independent_lineages: number;
  evidence_volume: number;
  recency: number;
  contradiction: number;
  total: number;
  band: ConfidenceBand;
}

export function computeConfidence(
  claim: Claim,
  evidence: Evidence[],
  now: string
): ConfidenceBreakdown {
  const activeEvidence = evidence.filter((e) => e.status === "active");

  const lastObservedAt =
    activeEvidence.length > 0
      ? activeEvidence.reduce((latest, e) =>
          e.observed_at > latest ? e.observed_at : latest,
        activeEvidence[0]!.observed_at)
      : null;

  const stateBase = computeStateBase(claim.state);
  const evidenceQuality = computeEvidenceQuality(activeEvidence);
  const independentLineages = computeIndependentLineages(activeEvidence);
  const evidenceVolume = computeEvidenceVolume(activeEvidence.length);
  const recency = computeRecencyPenalty(lastObservedAt, now);
  const contradiction = computeContradictionPenalty(claim, evidence);

  const total = clamp(
    stateBase + evidenceQuality + independentLineages + evidenceVolume + recency + contradiction,
    0,
    100
  );

  return {
    state_base: stateBase,
    evidence_quality: evidenceQuality,
    independent_lineages: independentLineages,
    evidence_volume: evidenceVolume,
    recency,
    contradiction,
    total,
    band: scoreToBand(total),
  };
}
