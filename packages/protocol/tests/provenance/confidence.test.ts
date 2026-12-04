import { describe, it, expect } from "vitest";
import {
  computeConfidence,
  computeStateBase,
  computeEvidenceQuality,
  computeIndependentLineages,
  computeEvidenceVolume,
  computeRecencyPenalty,
  computeContradictionPenalty,
  scoreToBand,
} from "../../src/provenance/confidence.js";
import { makeClaim, makeEvidence } from "../helpers.js";
import type { ClaimState, EvidenceTier } from "../../src/memory/types.js";

const NOW = "2026-12-01T00:00:00Z";

// ─── State Base ──────────────────────────────────────────────

describe("computeStateBase", () => {
  const expected: [ClaimState, number][] = [
    ["DECLARED", 75],
    ["SUPPORTED", 60],
    ["OBSERVED", 40],
    ["CONTESTED", 20],
    ["UNKNOWN", 15],
    ["UNSUPPORTED", 10],
    ["STALE", 10],
    ["EXPIRED", 5],
  ];

  it.each(expected)("state %s → base %d", (state, base) => {
    expect(computeStateBase(state)).toBe(base);
  });
});

// ─── Evidence Quality ────────────────────────────────────────

describe("computeEvidenceQuality", () => {
  it("returns 0 for no evidence", () => {
    expect(computeEvidenceQuality([])).toBe(0);
  });

  it("returns bonus for best tier only (tier 1 = +15)", () => {
    const evidence = [
      makeEvidence({ id: "e1", source_type: 1 }),
      makeEvidence({ id: "e2", source_type: 4 }),
    ];
    expect(computeEvidenceQuality(evidence)).toBe(15);
  });

  it("tier 5 only gives +0", () => {
    const evidence = [
      makeEvidence({ id: "e1", source_type: 5 }),
      makeEvidence({ id: "e2", source_type: 5 }),
    ];
    expect(computeEvidenceQuality(evidence)).toBe(0);
  });

  it("tier 2 = +10", () => {
    const evidence = [makeEvidence({ source_type: 2 })];
    expect(computeEvidenceQuality(evidence)).toBe(10);
  });

  it("tier 3 = +8", () => {
    const evidence = [makeEvidence({ source_type: 3 })];
    expect(computeEvidenceQuality(evidence)).toBe(8);
  });

  it("tier 4 = +3", () => {
    const evidence = [makeEvidence({ source_type: 4 })];
    expect(computeEvidenceQuality(evidence)).toBe(3);
  });
});

// ─── Independent Lineages ────────────────────────────────────

describe("computeIndependentLineages", () => {
  it("1 origin app → +0", () => {
    const evidence = [
      makeEvidence({ id: "e1", lineage: { origin_app_id: "app_1", origin_experience_id: "", chain: [] } }),
      makeEvidence({ id: "e2", lineage: { origin_app_id: "app_1", origin_experience_id: "", chain: [] } }),
    ];
    expect(computeIndependentLineages(evidence)).toBe(0);
  });

  it("2 origin apps → +8", () => {
    const evidence = [
      makeEvidence({ id: "e1", lineage: { origin_app_id: "app_1", origin_experience_id: "", chain: [] } }),
      makeEvidence({ id: "e2", lineage: { origin_app_id: "app_2", origin_experience_id: "", chain: [] } }),
    ];
    expect(computeIndependentLineages(evidence)).toBe(8);
  });

  it("3+ origin apps → +12 (capped)", () => {
    const evidence = [
      makeEvidence({ id: "e1", lineage: { origin_app_id: "app_1", origin_experience_id: "", chain: [] } }),
      makeEvidence({ id: "e2", lineage: { origin_app_id: "app_2", origin_experience_id: "", chain: [] } }),
      makeEvidence({ id: "e3", lineage: { origin_app_id: "app_3", origin_experience_id: "", chain: [] } }),
      makeEvidence({ id: "e4", lineage: { origin_app_id: "app_4", origin_experience_id: "", chain: [] } }),
    ];
    expect(computeIndependentLineages(evidence)).toBe(12);
  });

  it("uses origin_app_id not app_id (forwarded evidence)", () => {
    const evidence = [
      makeEvidence({ id: "e1", app_id: "forwarder", lineage: { origin_app_id: "real_source_1", origin_experience_id: "", chain: [] } }),
      makeEvidence({ id: "e2", app_id: "forwarder", lineage: { origin_app_id: "real_source_2", origin_experience_id: "", chain: [] } }),
    ];
    expect(computeIndependentLineages(evidence)).toBe(8);
  });
});

// ─── Evidence Volume ─────────────────────────────────────────

describe("computeEvidenceVolume", () => {
  const cases: [number, number][] = [
    [0, 0],
    [1, 0],
    [2, 2],
    [3, 2],
    [4, 4],
    [7, 4],
    [8, 6],
    [15, 6],
    [16, 8],
    [100, 8],
  ];

  it.each(cases)("count %d → bonus %d", (count, expected) => {
    expect(computeEvidenceVolume(count)).toBe(expected);
  });
});

// ─── Recency ─────────────────────────────────────────────────

describe("computeRecencyPenalty", () => {
  it("null lastObservedAt → −20", () => {
    expect(computeRecencyPenalty(null, NOW)).toBe(-20);
  });

  it("within 7 days → 0", () => {
    expect(computeRecencyPenalty("2026-11-25T00:00:00Z", NOW)).toBe(0);
  });

  it("8–30 days → −3", () => {
    expect(computeRecencyPenalty("2026-11-15T00:00:00Z", NOW)).toBe(-3);
  });

  it("31–90 days → −8", () => {
    expect(computeRecencyPenalty("2026-10-01T00:00:00Z", NOW)).toBe(-8);
  });

  it("91–180 days → −15", () => {
    expect(computeRecencyPenalty("2026-07-01T00:00:00Z", NOW)).toBe(-15);
  });

  it("over 180 days → −20", () => {
    expect(computeRecencyPenalty("2026-01-01T00:00:00Z", NOW)).toBe(-20);
  });

  it("exactly 7 days → 0 (boundary)", () => {
    expect(computeRecencyPenalty("2026-11-24T00:00:00Z", NOW)).toBe(0);
  });
});

// ─── Contradiction Penalty ───────────────────────────────────

describe("computeContradictionPenalty", () => {
  it("active contradictions → −20", () => {
    const claim = makeClaim({ contradicted_by: ["clm_other"] });
    expect(computeContradictionPenalty(claim, [])).toBe(-20);
  });

  it("retracted evidence (no contradictions) → −5", () => {
    const claim = makeClaim({ contradicted_by: [] });
    const evidence = [makeEvidence({ status: "retracted" })];
    expect(computeContradictionPenalty(claim, evidence)).toBe(-5);
  });

  it("contradiction takes precedence over retraction", () => {
    const claim = makeClaim({ contradicted_by: ["clm_other"] });
    const evidence = [makeEvidence({ status: "retracted" })];
    expect(computeContradictionPenalty(claim, evidence)).toBe(-20);
  });

  it("neither → 0", () => {
    const claim = makeClaim({ contradicted_by: [] });
    const evidence = [makeEvidence({ status: "active" })];
    expect(computeContradictionPenalty(claim, evidence)).toBe(0);
  });
});

// ─── Score to Band ───────────────────────────────────────────

describe("scoreToBand", () => {
  it("70+ → high", () => {
    expect(scoreToBand(70)).toBe("high");
    expect(scoreToBand(100)).toBe("high");
  });

  it("40–69 → medium", () => {
    expect(scoreToBand(40)).toBe("medium");
    expect(scoreToBand(69)).toBe("medium");
  });

  it("0–39 → low", () => {
    expect(scoreToBand(0)).toBe("low");
    expect(scoreToBand(39)).toBe("low");
  });
});

// ─── Full Confidence Computation ─────────────────────────────

describe("computeConfidence (integrated)", () => {
  it("Scenario A: 10 model inferences from one app → medium (46)", () => {
    const claim = makeClaim({ state: "OBSERVED", contradicted_by: [] });
    const evidence = Array.from({ length: 10 }, (_, i) =>
      makeEvidence({
        id: `ev_${i}`,
        source_type: 5,
        observed_at: "2026-11-30T00:00:00Z",
        lineage: { origin_app_id: "app_1", origin_experience_id: "", chain: [] },
      })
    );

    const result = computeConfidence(claim, evidence, NOW);
    expect(result.state_base).toBe(40);
    expect(result.evidence_quality).toBe(0);
    expect(result.independent_lineages).toBe(0);
    expect(result.evidence_volume).toBe(6);
    expect(result.recency).toBe(0);
    expect(result.contradiction).toBe(0);
    expect(result.total).toBe(46);
    expect(result.band).toBe("medium");
  });

  it("Scenario B: 1 user correction → high (90)", () => {
    const claim = makeClaim({ state: "DECLARED", contradicted_by: [] });
    const evidence = [
      makeEvidence({
        source_type: 1,
        observed_at: "2026-11-30T00:00:00Z",
        lineage: { origin_app_id: "app_1", origin_experience_id: "", chain: [] },
      }),
    ];

    const result = computeConfidence(claim, evidence, NOW);
    expect(result.total).toBe(90);
    expect(result.band).toBe("high");
  });

  it("user correction (90) always outweighs 10 model inferences (46)", () => {
    const claimA = makeClaim({ state: "OBSERVED", contradicted_by: [] });
    const evidenceA = Array.from({ length: 10 }, (_, i) =>
      makeEvidence({
        id: `ev_${i}`,
        source_type: 5,
        observed_at: "2026-11-30T00:00:00Z",
        lineage: { origin_app_id: "app_1", origin_experience_id: "", chain: [] },
      })
    );

    const claimB = makeClaim({ state: "DECLARED", contradicted_by: [] });
    const evidenceB = [
      makeEvidence({
        source_type: 1,
        observed_at: "2026-11-30T00:00:00Z",
        lineage: { origin_app_id: "app_1", origin_experience_id: "", chain: [] },
      }),
    ];

    const scoreA = computeConfidence(claimA, evidenceA, NOW).total;
    const scoreB = computeConfidence(claimB, evidenceB, NOW).total;

    expect(scoreB).toBeGreaterThan(scoreA);
    expect(scoreB - scoreA).toBeGreaterThanOrEqual(40);
  });

  it("Scenario C: 3 independent apps, app-measured, recent → high (77)", () => {
    const claim = makeClaim({ state: "SUPPORTED", contradicted_by: [] });
    const evidence = [
      makeEvidence({ id: "e1", source_type: 4, observed_at: "2026-11-30T00:00:00Z", lineage: { origin_app_id: "app_1", origin_experience_id: "", chain: [] } }),
      makeEvidence({ id: "e2", source_type: 4, observed_at: "2026-11-30T00:00:00Z", lineage: { origin_app_id: "app_2", origin_experience_id: "", chain: [] } }),
      makeEvidence({ id: "e3", source_type: 4, observed_at: "2026-11-30T00:00:00Z", lineage: { origin_app_id: "app_3", origin_experience_id: "", chain: [] } }),
    ];

    const result = computeConfidence(claim, evidence, NOW);
    expect(result.total).toBe(77);
    expect(result.band).toBe("high");
  });

  it("Scenario D: old single model inference, contradicted → low (0)", () => {
    const claim = makeClaim({ state: "CONTESTED", contradicted_by: ["clm_other"] });
    const evidence = [
      makeEvidence({
        source_type: 5,
        observed_at: "2026-05-01T00:00:00Z",
        lineage: { origin_app_id: "app_1", origin_experience_id: "", chain: [] },
      }),
    ];

    const result = computeConfidence(claim, evidence, NOW);
    expect(result.total).toBe(0);
    expect(result.band).toBe("low");
  });

  it("Scenario E: user confirmed, old and contradicted → medium (55)", () => {
    const claim = makeClaim({ state: "DECLARED", contradicted_by: ["clm_other"] });
    const evidence = [
      makeEvidence({
        source_type: 1,
        observed_at: "2026-08-20T00:00:00Z",
        lineage: { origin_app_id: "app_1", origin_experience_id: "", chain: [] },
      }),
    ];

    const result = computeConfidence(claim, evidence, NOW);
    expect(result.total).toBe(55);
    expect(result.band).toBe("medium");
  });

  it("zero evidence → state-only confidence with recency and no-evidence penalties", () => {
    const claim = makeClaim({ state: "OBSERVED", contradicted_by: [] });

    const result = computeConfidence(claim, [], NOW);
    expect(result.state_base).toBe(40);
    expect(result.evidence_quality).toBe(0);
    expect(result.independent_lineages).toBe(0);
    expect(result.evidence_volume).toBe(0);
    expect(result.recency).toBe(-20);
    expect(result.total).toBe(20);
    expect(result.band).toBe("low");
  });

  it("retracted evidence excluded from quality, lineage, volume", () => {
    const claim = makeClaim({ state: "OBSERVED", contradicted_by: [] });
    const evidence = [
      makeEvidence({
        id: "e_active",
        source_type: 5,
        status: "active",
        observed_at: "2026-11-30T00:00:00Z",
        lineage: { origin_app_id: "app_1", origin_experience_id: "", chain: [] },
      }),
      makeEvidence({
        id: "e_retracted",
        source_type: 1,
        status: "retracted",
        observed_at: "2026-11-30T00:00:00Z",
        lineage: { origin_app_id: "app_2", origin_experience_id: "", chain: [] },
      }),
    ];

    const result = computeConfidence(claim, evidence, NOW);
    expect(result.evidence_quality).toBe(0);
    expect(result.independent_lineages).toBe(0);
    expect(result.evidence_volume).toBe(0);
    expect(result.contradiction).toBe(-5);
  });

  it("score clamps to 0 (never negative)", () => {
    const claim = makeClaim({ state: "EXPIRED", contradicted_by: ["clm_x"] });
    const result = computeConfidence(claim, [], NOW);
    expect(result.total).toBe(0);
    expect(result.band).toBe("low");
  });

  it("score clamps to 100", () => {
    const claim = makeClaim({ state: "DECLARED", contradicted_by: [] });
    const evidence = Array.from({ length: 20 }, (_, i) =>
      makeEvidence({
        id: `ev_${i}`,
        source_type: 1,
        observed_at: "2026-11-30T00:00:00Z",
        lineage: { origin_app_id: `app_${i}`, origin_experience_id: "", chain: [] },
      })
    );

    const result = computeConfidence(claim, evidence, NOW);
    expect(result.total).toBe(100);
  });
});
