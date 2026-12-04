import { describe, it, expect } from "vitest";
import { aggregateProvenance } from "../../src/provenance/engine.js";
import { makeClaim, makeEvidence } from "../helpers.js";

const NOW = "2026-12-01T00:00:00Z";

describe("aggregateProvenance", () => {
  it("derives source_app_ids from active evidence origin_app_id", () => {
    const claim = makeClaim({ state: "SUPPORTED" });
    const evidence = [
      makeEvidence({ id: "e1", status: "active", lineage: { origin_app_id: "app_tutor", origin_experience_id: "", chain: [] } }),
      makeEvidence({ id: "e2", status: "active", lineage: { origin_app_id: "app_code", origin_experience_id: "", chain: [] } }),
      makeEvidence({ id: "e3", status: "active", lineage: { origin_app_id: "app_tutor", origin_experience_id: "", chain: [] } }),
    ];

    const prov = aggregateProvenance(claim, evidence, NOW);
    expect(prov.source_app_ids).toEqual(["app_code", "app_tutor"]);
  });

  it("excludes retracted evidence from source_app_ids", () => {
    const claim = makeClaim({ state: "OBSERVED" });
    const evidence = [
      makeEvidence({ id: "e1", status: "active", lineage: { origin_app_id: "app_1", origin_experience_id: "", chain: [] } }),
      makeEvidence({ id: "e2", status: "retracted", lineage: { origin_app_id: "app_2", origin_experience_id: "", chain: [] } }),
    ];

    const prov = aggregateProvenance(claim, evidence, NOW);
    expect(prov.source_app_ids).toEqual(["app_1"]);
  });

  it("first_observed_at includes retracted evidence timestamps", () => {
    const claim = makeClaim({ state: "OBSERVED" });
    const evidence = [
      makeEvidence({ id: "e1", status: "retracted", observed_at: "2026-01-01T00:00:00Z" }),
      makeEvidence({ id: "e2", status: "active", observed_at: "2026-06-01T00:00:00Z" }),
    ];

    const prov = aggregateProvenance(claim, evidence, NOW);
    expect(prov.first_observed_at).toBe("2026-01-01T00:00:00Z");
  });

  it("last_observed_at excludes retracted evidence", () => {
    const claim = makeClaim({ state: "OBSERVED" });
    const evidence = [
      makeEvidence({ id: "e1", status: "active", observed_at: "2026-06-01T00:00:00Z" }),
      makeEvidence({ id: "e2", status: "retracted", observed_at: "2026-11-01T00:00:00Z" }),
    ];

    const prov = aggregateProvenance(claim, evidence, NOW);
    expect(prov.last_observed_at).toBe("2026-06-01T00:00:00Z");
  });

  it("observation_count counts only active evidence", () => {
    const claim = makeClaim({ state: "OBSERVED" });
    const evidence = [
      makeEvidence({ id: "e1", status: "active" }),
      makeEvidence({ id: "e2", status: "active" }),
      makeEvidence({ id: "e3", status: "retracted" }),
    ];

    const prov = aggregateProvenance(claim, evidence, NOW);
    expect(prov.observation_count).toBe(2);
  });

  it("zero evidence → minimal provenance", () => {
    const claim = makeClaim({ state: "OBSERVED", contradicted_by: [] });

    const prov = aggregateProvenance(claim, [], NOW);
    expect(prov.source_app_ids).toEqual([]);
    expect(prov.first_observed_at).toBeNull();
    expect(prov.last_observed_at).toBeNull();
    expect(prov.observation_count).toBe(0);
    expect(prov.confidence_score).toBe(20);
    expect(prov.confidence_band).toBe("low");
    expect(prov.algorithm_version).toBe("v1");
  });

  it("uses origin_app_id from lineage, not forwarding app_id", () => {
    const claim = makeClaim({ state: "SUPPORTED" });
    const evidence = [
      makeEvidence({
        id: "e1",
        app_id: "forwarding_proxy",
        lineage: { origin_app_id: "real_source", origin_experience_id: "", chain: ["forwarding_proxy"] },
        observed_at: "2026-11-30T00:00:00Z",
      }),
    ];

    const prov = aggregateProvenance(claim, evidence, NOW);
    expect(prov.source_app_ids).toEqual(["real_source"]);
  });

  it("confidence_band and confidence_score are consistent", () => {
    const claim = makeClaim({ state: "DECLARED", contradicted_by: [] });
    const evidence = [
      makeEvidence({
        source_type: 1,
        observed_at: "2026-11-30T00:00:00Z",
        lineage: { origin_app_id: "app_1", origin_experience_id: "", chain: [] },
      }),
    ];

    const prov = aggregateProvenance(claim, evidence, NOW);
    expect(prov.confidence_score).toBe(90);
    expect(prov.confidence_band).toBe("high");
  });

  it("algorithm_version is always v1", () => {
    const claim = makeClaim({});
    const prov = aggregateProvenance(claim, [], NOW);
    expect(prov.algorithm_version).toBe("v1");
  });

  it("multi-app evidence produces correct full provenance", () => {
    const claim = makeClaim({ state: "SUPPORTED", contradicted_by: [] });
    const evidence = [
      makeEvidence({ id: "e1", source_type: 4, status: "active", observed_at: "2026-09-15T10:00:00Z", lineage: { origin_app_id: "app_tutor", origin_experience_id: "", chain: [] } }),
      makeEvidence({ id: "e2", source_type: 4, status: "active", observed_at: "2026-10-20T14:00:00Z", lineage: { origin_app_id: "app_code", origin_experience_id: "", chain: [] } }),
      makeEvidence({ id: "e3", source_type: 4, status: "active", observed_at: "2026-11-28T14:30:00Z", lineage: { origin_app_id: "app_tutor", origin_experience_id: "", chain: [] } }),
      makeEvidence({ id: "e4", source_type: 2, status: "active", observed_at: "2026-11-29T09:00:00Z", lineage: { origin_app_id: "app_journal", origin_experience_id: "", chain: [] } }),
      makeEvidence({ id: "e5", source_type: 4, status: "retracted", observed_at: "2026-08-01T00:00:00Z", lineage: { origin_app_id: "app_old", origin_experience_id: "", chain: [] } }),
    ];

    const prov = aggregateProvenance(claim, evidence, NOW);

    expect(prov.source_app_ids).toEqual(["app_code", "app_journal", "app_tutor"]);
    expect(prov.first_observed_at).toBe("2026-08-01T00:00:00Z");
    expect(prov.last_observed_at).toBe("2026-11-29T09:00:00Z");
    expect(prov.observation_count).toBe(4);
    expect(prov.confidence_band).toBe("high");
    expect(prov.algorithm_version).toBe("v1");
  });
});

// ─── Repetition vs Evidence Strength (Core Axiom) ────────────

describe("repetition never equals evidence strength", () => {
  it("100 model inferences from one app score lower than 1 user statement from another", () => {
    const claimRepeated = makeClaim({ state: "OBSERVED", contradicted_by: [] });
    const repeatedEvidence = Array.from({ length: 100 }, (_, i) =>
      makeEvidence({
        id: `ev_repeat_${i}`,
        source_type: 5,
        observed_at: "2026-11-30T00:00:00Z",
        lineage: { origin_app_id: "app_spammer", origin_experience_id: "", chain: [] },
      })
    );

    const claimUser = makeClaim({ state: "DECLARED", contradicted_by: [] });
    const userEvidence = [
      makeEvidence({
        source_type: 2,
        observed_at: "2026-11-30T00:00:00Z",
        lineage: { origin_app_id: "app_journal", origin_experience_id: "", chain: [] },
      }),
    ];

    const repeatedProv = aggregateProvenance(claimRepeated, repeatedEvidence, NOW);
    const userProv = aggregateProvenance(claimUser, userEvidence, NOW);

    expect(userProv.confidence_score).toBeGreaterThan(repeatedProv.confidence_score);
  });

  it("volume bonus caps at 8 regardless of count", () => {
    const claim = makeClaim({ state: "OBSERVED", contradicted_by: [] });
    const small = Array.from({ length: 16 }, (_, i) =>
      makeEvidence({
        id: `ev_${i}`,
        source_type: 5,
        observed_at: "2026-11-30T00:00:00Z",
        lineage: { origin_app_id: "app_1", origin_experience_id: "", chain: [] },
      })
    );
    const large = Array.from({ length: 1000 }, (_, i) =>
      makeEvidence({
        id: `ev_${i}`,
        source_type: 5,
        observed_at: "2026-11-30T00:00:00Z",
        lineage: { origin_app_id: "app_1", origin_experience_id: "", chain: [] },
      })
    );

    const provSmall = aggregateProvenance(claim, small, NOW);
    const provLarge = aggregateProvenance(claim, large, NOW);

    expect(provSmall.confidence_score).toBe(provLarge.confidence_score);
  });
});
