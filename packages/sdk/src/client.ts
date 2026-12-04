import type {
  MemoryLayerConfig,
  MemoryClient,
  ContextOptions,
  ContextResponse,
  ObserveInput,
  ObserveResponse,
  RecallOptions,
  PermissionStatus,
  PermissionRequest,
  PermissionGrant,
  Passport,
  Binding,
  Grant,
  ClaimSummary,
  Category,
  MemoryProvenance,
} from "./types.js";
import { MemoryValidationError, MemoryAuthError, MemoryPermissionError } from "./errors.js";
import { request, type HttpConfig } from "./http.js";

function generateIdempotencyKey(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
}

function validateId(id: string, name: string): void {
  if (!id || typeof id !== "string" || !/^[a-zA-Z0-9_-]+$/.test(id)) {
    throw new MemoryValidationError({
      message: `Invalid ${name}: must be a non-empty alphanumeric string.`,
      suggestion: `Check that the ${name} is a valid identifier.`,
    });
  }
}

interface ApiProvenance {
  source_app_ids: string[];
  first_observed_at: string | null;
  last_observed_at: string | null;
  observation_count: number;
  confidence_score: number;
  confidence_band: string;
  algorithm_version: string;
}

function mapProvenance(p: ApiProvenance): MemoryProvenance {
  return {
    sourceApps: p.source_app_ids,
    firstObservedAt: p.first_observed_at,
    lastObservedAt: p.last_observed_at,
    observationCount: p.observation_count,
    confidenceScore: p.confidence_score,
    confidenceBand: p.confidence_band as MemoryProvenance["confidenceBand"],
    algorithmVersion: p.algorithm_version,
  };
}

/**
 * Memory Layer client.
 *
 * Server-side (Node.js, edge runtimes):
 *   const memory = new MemoryLayer({ apiKey: process.env.MEMORY_LAYER_KEY });
 *
 * Browser-side (after user authorization):
 *   const memory = new MemoryLayer({ sessionToken: token });
 *
 * Never put an API key in client-side code.
 */
export class MemoryLayer implements MemoryClient {
  private readonly http: HttpConfig;

  constructor(config: MemoryLayerConfig) {
    if (!config.apiKey && !config.sessionToken) {
      throw new MemoryValidationError({
        message: "Either apiKey or sessionToken is required.",
        suggestion: "Server-side: pass apiKey. Browser-side: pass sessionToken from the auth flow.",
      });
    }
    if (config.apiKey && config.sessionToken) {
      throw new MemoryValidationError({
        message: "Pass either apiKey or sessionToken, not both.",
        suggestion: "Server-side: use apiKey. Browser-side: use sessionToken.",
      });
    }
    if (config.apiKey && typeof globalThis.window !== "undefined" && !config.dangerouslyAllowApiKeyInBrowser) {
      throw new MemoryValidationError({
        message: "Using an API key in a browser environment exposes it to users.",
        suggestion: "Use sessionToken for browser-side integrations, or set dangerouslyAllowApiKeyInBrowser: true if you understand the risk.",
      });
    }

    const baseUrl = config.baseUrl ?? "https://fqizvwkurlwwzchftqnx.supabase.co/functions/v1/memory-layer-api";
    if (!/^https:\/\//.test(baseUrl) && !/^http:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(baseUrl)) {
      throw new MemoryValidationError({
        message: "baseUrl must use HTTPS (or http://localhost for development).",
        suggestion: "Set baseUrl to an https:// URL.",
      });
    }
    const token = config.apiKey ?? config.sessionToken!;

    this.http = {
      baseUrl,
      timeout: config.timeout ?? 10_000,
      fetch: config.fetch ?? globalThis.fetch.bind(globalThis),
      getAuthHeader: () => `Bearer ${token}`,
    };
  }

  // ─── Layer 1: Simple API ─────────────────────────────────

  async context(options?: ContextOptions): Promise<ContextResponse> {
    const query: Record<string, string> = {};
    if (options?.categories?.length) {
      query.categories = options.categories.join(",");
    }
    if (options?.purpose) {
      query.purpose = options.purpose;
    }

    const res = await request<{
      items: Array<{
        claim_id: string;
        category: Category;
        sensitivity: string;
        summary: string;
        confidence_band: string;
        provenance?: ApiProvenance;
      }>;
      generated_at: string;
    }>(this.http, "GET", "/v1/context", undefined, query);

    return {
      items: res.data.items.map((item) => {
        const mapped: ContextResponse["items"][0] = {
          id: item.claim_id,
          category: item.category,
          sensitivity: item.sensitivity as ContextResponse["items"][0]["sensitivity"],
          summary: item.summary,
          confidence: item.confidence_band as ContextResponse["items"][0]["confidence"],
        };
        if (item.provenance) {
          mapped.provenance = mapProvenance(item.provenance);
        }
        return mapped;
      }),
      generatedAt: res.data.generated_at,
    };
  }

  async observe(input: ObserveInput): Promise<ObserveResponse> {
    if (!input.predicate || !input.value) {
      throw new MemoryValidationError({
        message: "predicate and value are required.",
        suggestion: 'memory.observe({ predicate: "learning", value: "Rust" })',
      });
    }
    if (input.predicate.length > 1024) {
      throw new MemoryValidationError({
        message: "predicate must be 1024 characters or fewer.",
        suggestion: "Use a shorter predicate identifier.",
      });
    }
    if (input.value.length > 4096) {
      throw new MemoryValidationError({
        message: "value must be 4096 characters or fewer.",
        suggestion: "Use a shorter value.",
      });
    }
    if (input.context && input.context.length > 10240) {
      throw new MemoryValidationError({
        message: "context must be 10KB or fewer.",
        suggestion: "Summarize the context before passing it.",
      });
    }

    const res = await request<{
      observation_id: string;
      outcome: {
        status: string;
        claim_id?: string;
        evidence_id?: string;
        existing_claim_id?: string;
      };
    }>(this.http, "POST", "/v1/observations", {
      idempotency_key: input.idempotencyKey ?? generateIdempotencyKey(),
      subject: input.subject ?? "user",
      predicate: input.predicate,
      value: input.value,
      qualifiers: input.qualifiers ?? {},
      declared_category: input.category ?? "skills",
      declared_sensitivity: input.sensitivity ?? "public",
      extraction_method: input.method ?? "app_measured",
      raw_context: input.context ?? `${input.predicate}: ${input.value}`,
    });

    return {
      outcome: res.data.outcome.status as ObserveResponse["outcome"],
      observationId: res.data.observation_id,
      claimId: res.data.outcome.claim_id ?? res.data.outcome.existing_claim_id,
      evidenceId: res.data.outcome.evidence_id,
    };
  }

  async recall(options?: RecallOptions): Promise<ContextResponse> {
    if (options?.query) {
      throw new MemoryValidationError({
        message: "Free-text query is not yet supported by the Memory Layer API.",
        suggestion: "Use categories to filter results, or retrieve all context and filter client-side.",
      });
    }
    if (options?.limit !== undefined) {
      throw new MemoryValidationError({
        message: "Limit is not yet supported for recall. The API returns all matching context items.",
        suggestion: "Use categories to narrow results.",
      });
    }
    return this.context({
      categories: options?.categories,
    });
  }

  // ─── Layer 2: Access Management ──────────────────────────

  readonly permissions = {
    status: async (): Promise<PermissionStatus> => {
      try {
        const res = await request<{
          id: string;
          status: string;
          current_grant_id: string;
          grant?: {
            id: string;
            capabilities: string[];
            data_policy: {
              read: { categories: string[]; sensitivity_ceiling: string };
              write: { categories: string[] };
            };
            active: boolean;
          };
        }>(this.http, "GET", "/v1/bindings");

        const grant = res.data.grant;
        return {
          connected: res.data.status === "active",
          capabilities: (grant?.capabilities ?? []) as PermissionStatus["capabilities"],
          readCategories: (grant?.data_policy?.read?.categories ?? []) as Category[],
          writeCategories: (grant?.data_policy?.write?.categories ?? []) as Category[],
          sensitivityCeiling: (grant?.data_policy?.read?.sensitivity_ceiling ?? "public") as PermissionStatus["sensitivityCeiling"],
        };
      } catch (err) {
        if (err instanceof MemoryAuthError || err instanceof MemoryPermissionError) {
          return {
            connected: false,
            capabilities: [],
            readCategories: [],
            writeCategories: [],
            sensitivityCeiling: "public",
          };
        }
        throw err;
      }
    },

    request: async (req: PermissionRequest): Promise<PermissionGrant> => {
      const res = await request<{
        binding: { id: string };
        grant: {
          id: string;
          version: number;
          capabilities: string[];
          data_policy: {
            read: { categories: string[]; sensitivity_ceiling: string };
            write: { categories: string[] };
          };
          active: boolean;
        };
      }>(this.http, "POST", "/v1/bindings", {
        passport_id: "psp_default",
        app_principal_id: "app_sdk",
        requested_capabilities: req.capabilities,
        purposes: req.purposes,
        requested_read_categories: req.readCategories,
        requested_write_categories: req.writeCategories,
      });

      const grant = res.data.grant;
      return {
        grantId: grant.id,
        capabilities: grant.capabilities as PermissionGrant["capabilities"],
        readCategories: grant.data_policy.read.categories as Category[],
        writeCategories: grant.data_policy.write.categories as Category[],
        sensitivityCeiling: grant.data_policy.read.sensitivity_ceiling as PermissionGrant["sensitivityCeiling"],
        consentedAt: new Date().toISOString(),
      };
    },

    revoke: async (): Promise<void> => {
      await request(this.http, "POST", "/v1/bindings/self/revoke", {});
    },
  };

  // ─── Layer 3: Advanced Protocol ──────────────────────────

  readonly advanced = {
    passports: {
      get: async (id: string): Promise<Passport> => {
        validateId(id, "passport ID");
        const res = await request<{ id: string; created_at: string }>(
          this.http, "GET", `/v1/passports/${encodeURIComponent(id)}`
        );
        return { id: res.data.id, createdAt: res.data.created_at };
      },
      list: async (): Promise<Passport[]> => {
        const res = await request<Array<{ id: string; created_at: string }>>(
          this.http, "GET", "/v1/passports"
        );
        return (Array.isArray(res.data) ? res.data : []).map((p) => ({
          id: p.id,
          createdAt: p.created_at,
        }));
      },
    },

    bindings: {
      get: async (id: string): Promise<Binding> => {
        validateId(id, "binding ID");
        const res = await request<{
          id: string; passport_id?: string; status: string; created_at: string;
        }>(this.http, "GET", `/v1/bindings/${encodeURIComponent(id)}`);
        return {
          id: res.data.id,
          passportId: res.data.passport_id ?? "",
          status: res.data.status as Binding["status"],
          createdAt: res.data.created_at,
        };
      },
      list: async (): Promise<Binding[]> => {
        const res = await request<
          | { id: string; passport_id?: string; status: string; created_at: string }
          | Array<{ id: string; passport_id?: string; status: string; created_at: string }>
        >(this.http, "GET", "/v1/bindings");
        const items = Array.isArray(res.data) ? res.data : [res.data];
        return items.map((b) => ({
          id: b.id,
          passportId: b.passport_id ?? "",
          status: b.status as Binding["status"],
          createdAt: b.created_at,
        }));
      },
    },

    grants: {
      get: async (id: string): Promise<Grant> => {
        validateId(id, "grant ID");
        const res = await request<{
          grant: { id: string; binding_id?: string; capabilities: string[]; active: boolean; consented_at?: string };
        }>(this.http, "GET", `/v1/grants/${encodeURIComponent(id)}`);
        const g = res.data.grant;
        return {
          id: g.id,
          bindingId: g.binding_id ?? "",
          capabilities: g.capabilities as Grant["capabilities"],
          active: g.active,
          consentedAt: g.consented_at ?? "",
        };
      },
      consent: async (grantId: string, approved: boolean): Promise<void> => {
        validateId(grantId, "grant ID");
        await request(
          this.http, "POST", `/v1/grants/${encodeURIComponent(grantId)}/consent`, { approved }
        );
      },
    },

    claims: {
      get: async (id: string): Promise<ClaimSummary> => {
        validateId(id, "claim ID");
        const res = await request<{
          id: string; category: string; subject: string; predicate: string;
          value: string; state: string; sensitivity: string;
          confidence_band?: string; provenance?: ApiProvenance;
          created_at: string; updated_at: string;
        }>(this.http, "GET", `/v1/claims/${encodeURIComponent(id)}`);
        const c = res.data;
        const summary: ClaimSummary = {
          id: c.id,
          category: c.category as Category,
          subject: c.subject,
          predicate: c.predicate,
          value: c.value,
          state: c.state,
          sensitivity: c.sensitivity as ClaimSummary["sensitivity"],
          confidence: (c.confidence_band ?? "medium") as ClaimSummary["confidence"],
          createdAt: c.created_at,
          updatedAt: c.updated_at,
        };
        if (c.provenance) {
          summary.provenance = mapProvenance(c.provenance);
        }
        return summary;
      },
      list: async (options?: { category?: Category }): Promise<ClaimSummary[]> => {
        const query: Record<string, string> = {};
        if (options?.category) {
          query.category = options.category;
        }
        const res = await request<{
          items: Array<{
            id: string; category: string; subject: string; predicate: string;
            value: string; state: string; sensitivity: string;
            confidence_band?: string; provenance?: ApiProvenance;
            created_at: string; updated_at: string;
          }>;
        }>(this.http, "GET", "/v1/claims", undefined, query);
        return res.data.items.map((c) => {
          const summary: ClaimSummary = {
            id: c.id,
            category: c.category as Category,
            subject: c.subject,
            predicate: c.predicate,
            value: c.value,
            state: c.state,
            sensitivity: c.sensitivity as ClaimSummary["sensitivity"],
            confidence: (c.confidence_band ?? "medium") as ClaimSummary["confidence"],
            createdAt: c.created_at,
            updatedAt: c.updated_at,
          };
          if (c.provenance) {
            summary.provenance = mapProvenance(c.provenance);
          }
          return summary;
        });
      },
      confirm: async (id: string): Promise<void> => {
        validateId(id, "claim ID");
        await request(this.http, "POST", `/v1/claims/${encodeURIComponent(id)}/confirm`, {});
      },
      correct: async (id: string, newValue: string): Promise<void> => {
        validateId(id, "claim ID");
        await request(this.http, "POST", `/v1/claims/${encodeURIComponent(id)}/correct`, { new_value: newValue });
      },
      dispute: async (id: string): Promise<void> => {
        validateId(id, "claim ID");
        await request(this.http, "POST", `/v1/claims/${encodeURIComponent(id)}/dispute`, {});
      },
      delete: async (id: string): Promise<void> => {
        validateId(id, "claim ID");
        await request(this.http, "POST", `/v1/claims/${encodeURIComponent(id)}/delete`, {});
      },
    },
  };
}
