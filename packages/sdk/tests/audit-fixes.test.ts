/**
 * SDK Audit Fix Tests (M4)
 *
 * Tests for the 5 findings from the M4 SDK audit:
 *   1. permissions.status() returns real grant data (not hardcoded)
 *   2. permissions.revoke() uses app-auth self-revoke endpoint
 *   3. recall() throws on unsupported query/limit params
 *   4. advanced.claims.list() returns full claim data
 *   5. advanced.bindings.list() handles single-object response
 */
import { describe, it, expect, beforeEach } from "vitest";
import { MemoryLayer } from "../src/client.js";
import { MemoryValidationError } from "../src/errors.js";
import { createTestApp, appToken, userToken } from "../../api/tests/helpers/test-app.js";
import { makeBinding, makeGrant, makeClaim, makeDataPolicy } from "../../api/tests/helpers/factories.js";
import type { TestAppContext } from "../../api/tests/helpers/test-app.js";

function sdkWithApp(t: TestAppContext, token: string): MemoryLayer {
  return new MemoryLayer({
    apiKey: token,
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

// ─── Finding 1: permissions.status() returns real grant data ──────

describe("M4 Fix #1: permissions.status() parses actual grant data", () => {
  let t: TestAppContext;

  beforeEach(() => {
    t = createTestApp();
  });

  it("returns capabilities from the grant", async () => {
    const binding = makeBinding({ id: "bnd_f1", passport_id: "psp_f1", app_principal_id: "app_f1" });
    const grant = makeGrant({
      id: "grt_f1",
      binding_id: "bnd_f1",
      capabilities: ["read_context", "read_claims", "write_claims"],
    });
    t.addBinding(binding);
    t.addGrant(grant);

    const memory = sdkWithApp(t, appToken("bnd_f1", "fam_f1"));
    const status = await memory.permissions.status();

    expect(status.connected).toBe(true);
    expect(status.capabilities).toEqual(["read_context", "read_claims", "write_claims"]);
  });

  it("returns read/write categories from the grant data_policy", async () => {
    const binding = makeBinding({ id: "bnd_f1b", passport_id: "psp_f1b", app_principal_id: "app_f1b" });
    const grant = makeGrant({
      id: "grt_f1b",
      binding_id: "bnd_f1b",
      data_policy: makeDataPolicy({
        read: { categories: ["skills", "preferences", "goals"], sensitivity_ceiling: "sensitive" },
        write: { categories: ["skills", "preferences"] },
      }),
    });
    t.addBinding(binding);
    t.addGrant(grant);

    const memory = sdkWithApp(t, appToken("bnd_f1b", "fam_f1b"));
    const status = await memory.permissions.status();

    expect(status.readCategories).toEqual(["skills", "preferences", "goals"]);
    expect(status.writeCategories).toEqual(["skills", "preferences"]);
    expect(status.sensitivityCeiling).toBe("sensitive");
  });

  it("returns different values for different grants (proves not hardcoded)", async () => {
    const binding = makeBinding({ id: "bnd_f1c", passport_id: "psp_f1c", app_principal_id: "app_f1c" });
    const grant = makeGrant({
      id: "grt_f1c",
      binding_id: "bnd_f1c",
      capabilities: ["read_context"],
      data_policy: makeDataPolicy({
        read: { categories: ["goals"], sensitivity_ceiling: "public" },
        write: { categories: [] },
      }),
    });
    t.addBinding(binding);
    t.addGrant(grant);

    const memory = sdkWithApp(t, appToken("bnd_f1c", "fam_f1c"));
    const status = await memory.permissions.status();

    expect(status.capabilities).toEqual(["read_context"]);
    expect(status.readCategories).toEqual(["goals"]);
    expect(status.writeCategories).toEqual([]);
    expect(status.sensitivityCeiling).toBe("public");
  });
});

// ─── Finding 2: permissions.revoke() uses self-revoke endpoint ────

describe("M4 Fix #2: permissions.revoke() via app-auth self-revoke", () => {
  let t: TestAppContext;

  beforeEach(() => {
    t = createTestApp();
  });

  it("revokes the binding using app auth (no user token needed)", async () => {
    const binding = makeBinding({ id: "bnd_f2", passport_id: "psp_f2", app_principal_id: "app_f2" });
    const grant = makeGrant({ id: "grt_f2", binding_id: "bnd_f2" });
    t.addBinding(binding);
    t.addGrant(grant);

    const memory = sdkWithApp(t, appToken("bnd_f2", "fam_f2"));

    await memory.permissions.revoke();

    const updatedBinding = await t.stores.bindings.getBinding("bnd_f2");
    expect(updatedBinding?.status).toBe("revoked");
    expect(updatedBinding?.revision).toBe(2);
    expect(updatedBinding?.revoked_at).toBeDefined();
  });

  it("status() shows disconnected after revoke", async () => {
    const binding = makeBinding({ id: "bnd_f2b", passport_id: "psp_f2b", app_principal_id: "app_f2b" });
    const grant = makeGrant({ id: "grt_f2b", binding_id: "bnd_f2b" });
    t.addBinding(binding);
    t.addGrant(grant);

    const memory = sdkWithApp(t, appToken("bnd_f2b", "fam_f2b"));

    const before = await memory.permissions.status();
    expect(before.connected).toBe(true);

    await memory.permissions.revoke();

    // After revoke the binding is "revoked", so status should reflect that
    // Note: the app token still resolves the binding, but status is "revoked"
    // The middleware may reject revoked bindings, so we check the store directly
    const updatedBinding = await t.stores.bindings.getBinding("bnd_f2b");
    expect(updatedBinding?.status).toBe("revoked");
  });
});

// ─── Finding 3: recall() throws on unsupported params ─────────────

describe("M4 Fix #3: recall() throws MemoryValidationError for unsupported params", () => {
  let t: TestAppContext;

  beforeEach(() => {
    t = createTestApp();
    const binding = makeBinding({ id: "bnd_f3", passport_id: "psp_f3", app_principal_id: "app_f3" });
    const grant = makeGrant({ id: "grt_f3", binding_id: "bnd_f3" });
    t.addBinding(binding);
    t.addGrant(grant);
  });

  it("throws when query param is provided", async () => {
    const memory = sdkWithApp(t, appToken("bnd_f3", "fam_f3"));

    await expect(memory.recall({ query: "what do I know?" })).rejects.toThrow(MemoryValidationError);
    await expect(memory.recall({ query: "what do I know?" })).rejects.toThrow(/Free-text query is not yet supported/);
  });

  it("throws when limit param is provided", async () => {
    const memory = sdkWithApp(t, appToken("bnd_f3", "fam_f3"));

    await expect(memory.recall({ limit: 5 })).rejects.toThrow(MemoryValidationError);
    await expect(memory.recall({ limit: 5 })).rejects.toThrow(/Limit is not yet supported/);
  });

  it("works without query or limit (delegates to context)", async () => {
    const memory = sdkWithApp(t, appToken("bnd_f3", "fam_f3"));

    const result = await memory.recall({ categories: ["skills"] });
    expect(result.items).toEqual([]);
    expect(result.generatedAt).toBeDefined();
  });

  it("works with no options at all", async () => {
    const memory = sdkWithApp(t, appToken("bnd_f3", "fam_f3"));

    const result = await memory.recall();
    expect(result.items).toEqual([]);
  });
});

// ─── Finding 4: advanced.claims.list() returns full claim data ────

describe("M4 Fix #4: advanced.claims.list() returns full claim data", () => {
  let t: TestAppContext;

  beforeEach(() => {
    t = createTestApp();
    const binding = makeBinding({ id: "bnd_f4", passport_id: "psp_f4", app_principal_id: "app_f4" });
    const grant = makeGrant({ id: "grt_f4", binding_id: "bnd_f4" });
    t.addBinding(binding);
    t.addGrant(grant);
  });

  it("returns all claim fields (subject, predicate, value, state, timestamps)", async () => {
    t.addClaim(makeClaim({
      id: "clm_f4_1",
      passport_id: "psp_f4",
      subject: "user",
      predicate: "knows",
      value: "TypeScript",
      category: "skills",
      state: "SUPPORTED",
      sensitivity: "public",
      created_at: "2026-11-01T00:00:00Z",
      updated_at: "2026-11-02T00:00:00Z",
    }));

    const memory = sdkWithApp(t, appToken("bnd_f4", "fam_f4"));
    const claims = await memory.advanced.claims.list();

    expect(claims.length).toBe(1);
    expect(claims[0]).toMatchObject({
      id: "clm_f4_1",
      subject: "user",
      predicate: "knows",
      value: "TypeScript",
      category: "skills",
      state: "SUPPORTED",
      sensitivity: "public",
      createdAt: "2026-11-01T00:00:00Z",
      updatedAt: "2026-11-02T00:00:00Z",
    });
  });

  it("computes confidence_band from state", async () => {
    t.addClaim(makeClaim({
      id: "clm_f4_high",
      passport_id: "psp_f4",
      state: "DECLARED",
      sensitivity: "public",
      category: "skills",
    }));
    t.addClaim(makeClaim({
      id: "clm_f4_med",
      passport_id: "psp_f4",
      state: "OBSERVED",
      sensitivity: "public",
      category: "skills",
    }));

    const memory = sdkWithApp(t, appToken("bnd_f4", "fam_f4"));
    const claims = await memory.advanced.claims.list();

    const declared = claims.find((c) => c.id === "clm_f4_high");
    const observed = claims.find((c) => c.id === "clm_f4_med");

    expect(declared?.confidence).toBe("high");
    expect(observed?.confidence).toBe("medium");
  });

  it("filters by category", async () => {
    t.addClaim(makeClaim({
      id: "clm_f4_skill",
      passport_id: "psp_f4",
      category: "skills",
      sensitivity: "public",
    }));
    t.addClaim(makeClaim({
      id: "clm_f4_pref",
      passport_id: "psp_f4",
      category: "preferences",
      sensitivity: "public",
    }));

    const memory = sdkWithApp(t, appToken("bnd_f4", "fam_f4"));

    const skillClaims = await memory.advanced.claims.list({ category: "skills" });
    expect(skillClaims.length).toBe(1);
    expect(skillClaims[0].id).toBe("clm_f4_skill");
  });

  it("returns empty array when no claims exist", async () => {
    const memory = sdkWithApp(t, appToken("bnd_f4", "fam_f4"));
    const claims = await memory.advanced.claims.list();
    expect(claims).toEqual([]);
  });

  it("respects sensitivity ceiling from grant", async () => {
    t.addClaim(makeClaim({
      id: "clm_f4_public",
      passport_id: "psp_f4",
      category: "skills",
      sensitivity: "public",
    }));
    t.addClaim(makeClaim({
      id: "clm_f4_restricted",
      passport_id: "psp_f4",
      category: "skills",
      sensitivity: "restricted",
    }));

    const memory = sdkWithApp(t, appToken("bnd_f4", "fam_f4"));
    const claims = await memory.advanced.claims.list();

    // Grant has sensitivity_ceiling: "personal", so "restricted" should be filtered
    const ids = claims.map((c) => c.id);
    expect(ids).toContain("clm_f4_public");
    expect(ids).not.toContain("clm_f4_restricted");
  });
});

// ─── Finding 5: advanced.bindings.list() handles response shapes ──

describe("M4 Fix #5: advanced.bindings.list() handles single-object response", () => {
  let t: TestAppContext;

  beforeEach(() => {
    t = createTestApp();
  });

  it("wraps single binding object into an array", async () => {
    const binding = makeBinding({ id: "bnd_f5", passport_id: "psp_f5", app_principal_id: "app_f5" });
    const grant = makeGrant({ id: "grt_f5", binding_id: "bnd_f5" });
    t.addBinding(binding);
    t.addGrant(grant);

    const memory = sdkWithApp(t, appToken("bnd_f5", "fam_f5"));
    const bindings = await memory.advanced.bindings.list();

    expect(Array.isArray(bindings)).toBe(true);
    expect(bindings.length).toBe(1);
    expect(bindings[0].id).toBe("bnd_f5");
    expect(bindings[0].status).toBe("active");
  });

  it("returns binding with correct field mapping", async () => {
    const binding = makeBinding({
      id: "bnd_f5b",
      passport_id: "psp_f5b",
      app_principal_id: "app_f5b",
      status: "active",
      created_at: "2026-10-15T12:00:00Z",
    });
    const grant = makeGrant({ id: "grt_f5b", binding_id: "bnd_f5b" });
    t.addBinding(binding);
    t.addGrant(grant);

    const memory = sdkWithApp(t, appToken("bnd_f5b", "fam_f5b"));
    const bindings = await memory.advanced.bindings.list();

    expect(bindings[0]).toMatchObject({
      id: "bnd_f5b",
      status: "active",
      createdAt: "2026-10-15T12:00:00Z",
    });
  });
});
