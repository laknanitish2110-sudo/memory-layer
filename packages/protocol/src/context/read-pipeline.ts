import type { Claim, ClaimCategory, Evidence, Sensitivity } from "../memory/types.js";
import type { AuthorizationDecision } from "../authorization/types.js";
import type { ClaimStore, EvidenceStore } from "../memory/repository.js";
import {
  filterClaimsByCategory,
  filterClaimsBySensitivity,
  filterClaimsBySharingPolicy,
} from "../authorization/engine.js";
import {
  synthesize,
  validateOutput,
  type ContextModel,
  type OutputValidationResult,
} from "./context-model.js";

export interface ReadPipelineResult {
  context: ContextModel;
  validation: OutputValidationResult;
  claims_served_count: number;
}

export async function executeReadPipeline(
  auth: Extract<AuthorizationDecision, { decision: "ALLOW" }>,
  passportId: string,
  claimStore: ClaimStore,
  policyVersion: string,
  evidenceStore?: EvidenceStore
): Promise<ReadPipelineResult> {
  const allClaims = await claimStore.getClaims(passportId, {
    categories: auth.effective_categories,
    sensitivity_ceiling: auth.effective_sensitivity_ceiling,
    include_deleted: false,
  });

  const byCat = filterClaimsByCategory(allClaims, auth.effective_categories);
  const bySens = filterClaimsBySensitivity(
    byCat,
    auth.effective_sensitivity_ceiling
  );
  const byPolicy = filterClaimsBySharingPolicy(
    bySens,
    auth.binding_id,
    auth.effective_sensitivity_ceiling
  );

  const now = new Date().toISOString();

  let evidenceMap: Map<string, Evidence[]> | undefined;
  if (evidenceStore) {
    evidenceMap = new Map();
    const evidenceResults = await Promise.all(
      byPolicy.map((c) => evidenceStore.getEvidenceForClaim(passportId, c.id))
    );
    for (let i = 0; i < byPolicy.length; i++) {
      evidenceMap.set(byPolicy[i]!.id, evidenceResults[i]!);
    }
  }

  const items = synthesize(byPolicy, evidenceMap, now);

  const context: ContextModel = {
    items,
    passport_id: passportId,
    generated_at: now,
    policy_version: policyVersion,
  };

  const validation = validateOutput(
    context,
    auth.effective_categories,
    auth.effective_sensitivity_ceiling
  );

  return {
    context,
    validation,
    claims_served_count: byPolicy.length,
  };
}
