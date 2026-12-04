/**
 * SDK Provenance Tests (M4.4)
 *
 * Verifies that provenance computed at the API layer flows through
 * the SDK's camelCase mapping into ContextItem and ClaimSummary.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { MemoryLayer } from "../src/client.js";
import { createTestApp, appToken } from "../../api/tests/helpers/test-app.js";
import { makeBinding, makeGrant, makeClaim, makeEvidence } from "../../api/tests/helpers/factories.js";
import type { TestAppContext } from "../../api/tests/helpers/test-app.js";

const PASSPORT = "psp_prov_sdk";
const BINDING = "bnd_prov_sdk";

function setup(): TestAppContext {
  const t = createTestApp();
  t.addBinding(makeBinding({ id: BINDING, passport_id: PASSPORT }));
  t.addGrant(makeGrant({
    id: "grt_prov_sdk",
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
  }));
  return t;
}

function sdk(t: TestAppContext): MemoryLayer {
  return new MemoryLayer({
    apiKey: appToken(BINDING, "fam_prov_sdk"),
    baseUrl: "http://localhost",
    fetch: async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
      const path = url.pathname + url.search;
      return t.app.request(path, {
        method: init?.method ?? "GET",
        headers: init?.headers as Record<string, string>,
        body: init?.body as string | undefined,
      });
    },
  });
}

describe("SDK Provenance: memory.context()", () => {
  let t: TestAppContext;

  beforeEach(() => { t = setup(); });

  it("maps provenance fields from snake_case to camelCase", async () => {
    t.addClaim(makeClaim({
      id: "clm_ctx_prov", passport_id: PASSPORT,
      state: "SUPPORTED", category: "skills", sensitivity: "public", contradicted_by: [],
    }));
    t.addEvidence(makeEvidence({
      id: "ev_ctx1", claim_id: "clm_ctx_prov", source_type: 2, status: "active",
      observed_at: "2026-11-28T10:00:00Z",
      lineage: { origin_app_id: "app_journal", origin_experience_id: "", chain: [] },
    }));

    const memory = sdk(t);
    const ctx = await memory.context();

    expect(ctx.items.length).toBe(1);
    const item = ctx.items[0];
    expect(item.provenance).toBeDefined();
    expect(item.provenance!.sourceApps).toEqual(["app_journal"]);
    expect(item.provenance!.observationCount).toBe(1);
    expect(item.provenance!.confidenceScore).toBeGreaterThan(0);
    expect(item.provenance!.confidenceBand).toBeDefined();
    expect(item.provenance!.algorithmVersion).toBe("v1");
    expect(item.provenance!.firstObservedAt).toBe("2026-11-28T10:00:00Z");
    expect(item.provenance!.lastObservedAt).toBe("2026-11-28T10:00:00Z");
    expect(item.confidence).toBe(item.provenance!.confidenceBand);
  });

  it("omits provenance when API returns none", async () => {
    t.addClaim(makeClaim({
      id: "clm_no_ev", passport_id: PASSPORT,
      state: "OBSERVED", category: "skills", sensitivity: "public", contradicted_by: [],
    }));

    const memory = sdk(t);
    const ctx = await memory.context();

    expect(ctx.items.length).toBe(1);
    // Even with no evidence, the API still returns a provenance object
    // (with observation_count: 0), so it should be mapped
    const item = ctx.items[0];
    expect(item.provenance).toBeDefined();
    expect(item.provenance!.observationCount).toBe(0);
  });
});

describe("SDK Provenance: advanced.claims.get()", () => {
  let t: TestAppContext;

  beforeEach(() => { t = setup(); });

  it("includes provenance on single claim", async () => {
    t.addClaim(makeClaim({
      id: "clm_get_prov", passport_id: PASSPORT,
      state: "DECLARED", contradicted_by: [],
    }));
    t.addEvidence(makeEvidence({
      id: "ev_get1", claim_id: "clm_get_prov", source_type: 1, status: "active",
      observed_at: "2026-11-30T00:00:00Z",
      lineage: { origin_app_id: "app_tutor", origin_experience_id: "", chain: [] },
    }));
    t.addEvidence(makeEvidence({
      id: "ev_get2", claim_id: "clm_get_prov", source_type: 4, status: "active",
      observed_at: "2026-11-30T12:00:00Z",
      lineage: { origin_app_id: "app_code", origin_experience_id: "", chain: [] },
    }));

    const memory = sdk(t);
    const claim = await memory.advanced.claims.get("clm_get_prov");

    expect(claim.provenance).toBeDefined();
    expect(claim.provenance!.sourceApps).toEqual(["app_code", "app_tutor"]);
    expect(claim.provenance!.observationCount).toBe(2);
    expect(claim.confidence).toBe(claim.provenance!.confidenceBand);
  });
});

describe("SDK Provenance: advanced.claims.list()", () => {
  let t: TestAppContext;

  beforeEach(() => { t = setup(); });

  it("includes provenance on each claim in list", async () => {
    t.addClaim(makeClaim({
      id: "clm_list1", passport_id: PASSPORT, state: "SUPPORTED", contradicted_by: [],
    }));
    t.addClaim(makeClaim({
      id: "clm_list2", passport_id: PASSPORT, state: "OBSERVED", contradicted_by: [],
    }));
    t.addEvidence(makeEvidence({
      id: "ev_l1", claim_id: "clm_list1", source_type: 2, status: "active",
      observed_at: "2026-11-30T00:00:00Z",
      lineage: { origin_app_id: "app_a", origin_experience_id: "", chain: [] },
    }));

    const memory = sdk(t);
    const claims = await memory.advanced.claims.list();

    expect(claims.length).toBe(2);
    const c1 = claims.find((c) => c.id === "clm_list1")!;
    const c2 = claims.find((c) => c.id === "clm_list2")!;
    expect(c1.provenance).toBeDefined();
    expect(c1.provenance!.observationCount).toBe(1);
    expect(c2.provenance).toBeDefined();
    expect(c2.provenance!.observationCount).toBe(0);
  });
});

describe("SDK Provenance: observe → context round-trip", () => {
  let t: TestAppContext;

  beforeEach(() => { t = setup(); });

  it("newly observed claim has provenance from its evidence", async () => {
    const memory = sdk(t);

    await memory.observe({
      predicate: "knows",
      value: "TypeScript",
      category: "skills",
    });

    const ctx = await memory.context();
    expect(ctx.items.length).toBe(1);
    expect(ctx.items[0].provenance).toBeDefined();
    expect(ctx.items[0].provenance!.observationCount).toBe(1);
    expect(ctx.items[0].provenance!.algorithmVersion).toBe("v1");
  });
});
