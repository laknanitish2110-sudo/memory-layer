/**
 * Integration: Provenance in API Responses (M4.3)
 *
 * Verifies that GET /v1/context, GET /v1/claims, and GET /v1/claims/:id
 * return computed provenance from evidence at read time.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { createTestApp, appToken, type TestAppContext } from "../helpers/test-app.js";
import { makeBinding, makeGrant, makeClaim, makeEvidence } from "../helpers/factories.js";

const PASSPORT = "psp_prov";
const BINDING = "bnd_prov";

function setup(): TestAppContext {
  const t = createTestApp();

  const binding = makeBinding({ id: BINDING, passport_id: PASSPORT });
  const grant = makeGrant({
    id: "grt_prov",
    binding_id: BINDING,
    data_policy: {
      read: { categories: ["skills", "preferences"], sensitivity_ceiling: "personal" },
      write: {
        categories: ["skills"],
        sensitivity_ceiling: "personal",
        rate_limit: { max_observations_per_hour: 100, max_observations_per_day: 1000, max_per_request: 10 },
        semantic_limits: { max_new_claims_per_category_per_day: 50, min_interval_same_tuple_hours: 1, max_active_claims_per_category: 500 },
        evidence_required: true,
      },
    },
  });
  t.addBinding(binding);
  t.addGrant(grant);
  return t;
}

function token(): string {
  return appToken(BINDING, "fam_prov");
}

describe("Integration: Provenance in API Responses", () => {
  let t: TestAppContext;

  beforeEach(() => {
    t = setup();
  });

  describe("GET /v1/claims", () => {
    it("includes provenance object in each claim item", async () => {
      const claim = makeClaim({ id: "clm_py", passport_id: PASSPORT, state: "SUPPORTED", contradicted_by: [] });
      t.addClaim(claim);
      t.addEvidence(makeEvidence({
        id: "ev_1", claim_id: "clm_py", source_type: 4, status: "active",
        observed_at: "2026-11-30T00:00:00Z",
        lineage: { origin_app_id: "app_tutor", origin_experience_id: "", chain: [] },
      }));

      const res = await t.app.request("/v1/claims", {
        method: "GET",
        headers: { Authorization: `Bearer ${token()}` },
      });
      expect(res.status).toBe(200);
      const body = await res.json();

      const item = body.data.items[0];
      expect(item.provenance).toBeDefined();
      expect(item.provenance.algorithm_version).toBe("v1");
      expect(item.provenance.source_app_ids).toEqual(["app_tutor"]);
      expect(item.provenance.observation_count).toBe(1);
      expect(item.provenance.confidence_score).toBeGreaterThan(0);
      expect(item.provenance.confidence_band).toBeDefined();
      expect(item.confidence_band).toBe(item.provenance.confidence_band);
    });

    it("provenance reflects evidence quality — user correction > model inference", async () => {
      const claimA = makeClaim({ id: "clm_infer", passport_id: PASSPORT, state: "OBSERVED", contradicted_by: [] });
      const claimB = makeClaim({ id: "clm_user", passport_id: PASSPORT, state: "DECLARED", contradicted_by: [] });
      t.addClaim(claimA);
      t.addClaim(claimB);

      t.addEvidence(makeEvidence({
        id: "ev_infer", claim_id: "clm_infer", source_type: 5, status: "active",
        observed_at: "2026-11-30T00:00:00Z",
        lineage: { origin_app_id: "app_1", origin_experience_id: "", chain: [] },
      }));
      t.addEvidence(makeEvidence({
        id: "ev_user", claim_id: "clm_user", source_type: 1, status: "active",
        observed_at: "2026-11-30T00:00:00Z",
        lineage: { origin_app_id: "app_1", origin_experience_id: "", chain: [] },
      }));

      const res = await t.app.request("/v1/claims", {
        method: "GET",
        headers: { Authorization: `Bearer ${token()}` },
      });
      const body = await res.json();
      const items = body.data.items as Array<{ id: string; provenance: { confidence_score: number } }>;

      const infer = items.find((i) => i.id === "clm_infer")!;
      const user = items.find((i) => i.id === "clm_user")!;
      expect(user.provenance.confidence_score).toBeGreaterThan(infer.provenance.confidence_score);
    });

    it("claim with no evidence gets minimal provenance", async () => {
      const claim = makeClaim({ id: "clm_empty", passport_id: PASSPORT, state: "OBSERVED", contradicted_by: [] });
      t.addClaim(claim);

      const res = await t.app.request("/v1/claims", {
        method: "GET",
        headers: { Authorization: `Bearer ${token()}` },
      });
      const body = await res.json();
      const item = body.data.items[0];

      expect(item.provenance.observation_count).toBe(0);
      expect(item.provenance.source_app_ids).toEqual([]);
      expect(item.provenance.first_observed_at).toBeNull();
      expect(item.provenance.last_observed_at).toBeNull();
      expect(item.provenance.confidence_band).toBe("low");
    });
  });

  describe("GET /v1/claims/:id", () => {
    it("includes full provenance in single claim response", async () => {
      const claim = makeClaim({ id: "clm_single", passport_id: PASSPORT, state: "DECLARED", contradicted_by: [] });
      t.addClaim(claim);

      t.addEvidence(makeEvidence({
        id: "ev_s1", claim_id: "clm_single", source_type: 2, status: "active",
        observed_at: "2026-11-28T10:00:00Z",
        lineage: { origin_app_id: "app_journal", origin_experience_id: "", chain: [] },
      }));
      t.addEvidence(makeEvidence({
        id: "ev_s2", claim_id: "clm_single", source_type: 4, status: "active",
        observed_at: "2026-11-29T14:00:00Z",
        lineage: { origin_app_id: "app_code", origin_experience_id: "", chain: [] },
      }));

      const res = await t.app.request("/v1/claims/clm_single", {
        method: "GET",
        headers: { Authorization: `Bearer ${token()}` },
      });
      expect(res.status).toBe(200);
      const body = await res.json();

      expect(body.data.provenance).toBeDefined();
      expect(body.data.provenance.source_app_ids).toEqual(["app_code", "app_journal"]);
      expect(body.data.provenance.observation_count).toBe(2);
      expect(body.data.provenance.first_observed_at).toBe("2026-11-28T10:00:00Z");
      expect(body.data.provenance.confidence_band).toBe("high");
      expect(body.data.confidence_band).toBe(body.data.provenance.confidence_band);
    });

    it("retracted evidence excluded from observation_count but included in first_observed_at", async () => {
      const claim = makeClaim({ id: "clm_retracted", passport_id: PASSPORT, state: "OBSERVED", contradicted_by: [] });
      t.addClaim(claim);

      t.addEvidence(makeEvidence({
        id: "ev_old", claim_id: "clm_retracted", source_type: 4, status: "retracted",
        observed_at: "2026-01-01T00:00:00Z",
        lineage: { origin_app_id: "app_old", origin_experience_id: "", chain: [] },
      }));
      t.addEvidence(makeEvidence({
        id: "ev_new", claim_id: "clm_retracted", source_type: 4, status: "active",
        observed_at: "2026-11-30T00:00:00Z",
        lineage: { origin_app_id: "app_new", origin_experience_id: "", chain: [] },
      }));

      const res = await t.app.request("/v1/claims/clm_retracted", {
        method: "GET",
        headers: { Authorization: `Bearer ${token()}` },
      });
      const body = await res.json();

      expect(body.data.provenance.observation_count).toBe(1);
      expect(body.data.provenance.first_observed_at).toBe("2026-01-01T00:00:00Z");
      expect(body.data.provenance.source_app_ids).toEqual(["app_new"]);
    });
  });

  describe("GET /v1/context", () => {
    it("includes provenance in context items", async () => {
      const claim = makeClaim({
        id: "clm_ctx", passport_id: PASSPORT, state: "SUPPORTED",
        category: "skills", sensitivity: "public", contradicted_by: [],
      });
      t.addClaim(claim);

      t.addEvidence(makeEvidence({
        id: "ev_ctx1", claim_id: "clm_ctx", source_type: 4, status: "active",
        observed_at: "2026-11-30T00:00:00Z",
        lineage: { origin_app_id: "app_tutor", origin_experience_id: "", chain: [] },
      }));
      t.addEvidence(makeEvidence({
        id: "ev_ctx2", claim_id: "clm_ctx", source_type: 4, status: "active",
        observed_at: "2026-11-30T00:00:00Z",
        lineage: { origin_app_id: "app_code", origin_experience_id: "", chain: [] },
      }));

      const res = await t.app.request("/v1/context", {
        method: "GET",
        headers: { Authorization: `Bearer ${token()}` },
      });
      expect(res.status).toBe(200);
      const body = await res.json();

      const item = body.data.items.find((i: any) => i.claim_id === "clm_ctx");
      expect(item).toBeDefined();
      expect(item.provenance).toBeDefined();
      expect(item.provenance.source_app_ids).toEqual(["app_code", "app_tutor"]);
      expect(item.provenance.observation_count).toBe(2);
      expect(item.confidence_band).toBe(item.provenance.confidence_band);
    });

    it("context confidence_band driven by provenance, not state alone", async () => {
      const claim = makeClaim({
        id: "clm_obs", passport_id: PASSPORT, state: "OBSERVED",
        category: "skills", sensitivity: "public", contradicted_by: [],
      });
      t.addClaim(claim);

      t.addEvidence(makeEvidence({
        id: "ev_obs1", claim_id: "clm_obs", source_type: 4, status: "active",
        observed_at: "2026-11-30T00:00:00Z",
        lineage: { origin_app_id: "app_1", origin_experience_id: "", chain: [] },
      }));
      t.addEvidence(makeEvidence({
        id: "ev_obs2", claim_id: "clm_obs", source_type: 4, status: "active",
        observed_at: "2026-11-30T00:00:00Z",
        lineage: { origin_app_id: "app_2", origin_experience_id: "", chain: [] },
      }));
      t.addEvidence(makeEvidence({
        id: "ev_obs3", claim_id: "clm_obs", source_type: 4, status: "active",
        observed_at: "2026-11-30T00:00:00Z",
        lineage: { origin_app_id: "app_3", origin_experience_id: "", chain: [] },
      }));

      const res = await t.app.request("/v1/context", {
        method: "GET",
        headers: { Authorization: `Bearer ${token()}` },
      });
      const body = await res.json();
      const item = body.data.items[0];

      // OBSERVED state alone would be "medium", but 3 independent apps with
      // recent evidence should push confidence into the medium-to-high range
      expect(item.provenance.confidence_score).toBeGreaterThanOrEqual(55);
    });
  });
});
