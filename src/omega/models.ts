import { createProviderFromModel, createSpendBudgetLedger, createSpendBudgetedModelProvider } from "@future-agi/omega-core";
import type { ModelProvider, OmegaModelPrice } from "@future-agi/omega-core";
import { omegaSpend } from "../ledger.ts";
import type { NightLedger } from "../ledger.ts";

export const NIGHT_MODEL_SPEC = "anthropic:claude-haiku-5-5";
export const HAIKU_PRICE: OmegaModelPrice = { inputPerMillionUsd: 0.1, outputPerMillionUsd: 0.5 };
export const ROUND_AGENT_BUDGET_USD = 0.1;
// Per call output cap, reasoning included. Omega's 1024 default cut JSON answers short.
export const NIGHT_OUTPUT_TOKENS = 4096;

const MIN_BUDGET_USD = 0.000001;
const MICROS_PER_USD = 1_000_000;

export function anthropicModel(apiKey: string | undefined): ModelProvider {
  if (!apiKey) throw new Error("NP_ANTHROPIC_API_KEY is not set");
  return createProviderFromModel(NIGHT_MODEL_SPEC, { apiKey, providerDefaults: false });
}

export function createNightModel(options: {
  ledger: NightLedger;
  label: string;
  base?: ModelProvider;
  apiKey?: string;
  maxRunUsd?: number;
  price?: OmegaModelPrice;
}): ModelProvider {
  const base = options.base ?? anthropicModel(options.apiKey);
  const remainingUsd = options.ledger.remainingMicros() / MICROS_PER_USD;
  // Omega refuses a zero budget, so an empty night gets the smallest one, which blocks every call.
  const maxRunUsd = Math.max(MIN_BUDGET_USD, Math.min(options.maxRunUsd ?? ROUND_AGENT_BUDGET_USD, remainingUsd));
  const spend = createSpendBudgetLedger({
    policy: { maxRunUsd, reserveOutputTokens: NIGHT_OUTPUT_TOKENS, priceTable: { [base.id]: options.price ?? HAIKU_PRICE } },
    onSettle: (settlement) => {
      const charged = settlement.chargedSpend;
      options.ledger.record(
        omegaSpend(charged.usd, options.label, base.id, { input: charged.inputTokens, output: charged.outputTokens })
      );
    }
  });
  return createSpendBudgetedModelProvider(base, spend);
}
