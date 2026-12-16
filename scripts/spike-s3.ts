import {
  createProviderFromModel,
  createSpendBudgetedModelProvider,
  createSpendBudgetLedger,
  knownModelPrice,
  runAgent,
} from "@future-agi/omega-core";
import type { OmegaModelPrice } from "@future-agi/omega-core";

const MODEL = "anthropic:claude-haiku-5-5";

const apiKey = process.env.NP_ANTHROPIC_API_KEY;
if (!apiKey) {
  console.log("NP_ANTHROPIC_API_KEY is not set");
  process.exit(2);
}

const provider = createProviderFromModel(MODEL, { apiKey, providerDefaults: false });

// Checked with knownModelPrice: Haiku 5.5 has no built-in price, so the table entry below applies.
const haikuPrice: OmegaModelPrice = { inputPerMillionUsd: 0.1, outputPerMillionUsd: 0.5 };
const priceTable = knownModelPrice(provider.id) ? undefined : { [provider.id]: haikuPrice };

const ledger = createSpendBudgetLedger({
  policy: { maxRunUsd: 0.05, ...(priceTable ? { priceTable } : {}) },
});
const budgeted = createSpendBudgetedModelProvider(provider, ledger);

const result = await runAgent(
  {
    name: "night-porter-spike",
    instructions: "Answer in one short sentence.",
    tools: [],
    model: budgeted.id,
  },
  "Say hello from the night porter.",
  { providers: [budgeted] },
);

const reply =
  typeof result.content === "string"
    ? result.content
    : result.content.map((part) => (part.type === "text" ? part.text : "")).join("");
const spent = ledger.snapshot();

console.log(`reply: ${reply}`);
console.log(`usage: ${JSON.stringify(result.usage ?? null)}`);
console.log(
  `ledger: input=${spent.inputTokens} output=${spent.outputTokens} total=${spent.totalTokens} usd=${spent.usd}`,
);
