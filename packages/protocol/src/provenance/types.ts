export type ConfidenceBand = "high" | "medium" | "low";

export interface ClaimProvenance {
  source_app_ids: string[];
  first_observed_at: string | null;
  last_observed_at: string | null;
  observation_count: number;
  confidence_score: number;
  confidence_band: ConfidenceBand;
  algorithm_version: "v1";
}
