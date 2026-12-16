import { NightLedger, omegaSpend } from "../../src/ledger.ts";

const [path, night, capArg, usdArg] = process.argv.slice(2);
if (path === undefined || night === undefined || capArg === undefined || usdArg === undefined) {
  process.stderr.write("usage: ledger-child.ts <path> <night> <capUsd> <spendUsd>\n");
  process.exit(2);
}

const ledger = NightLedger.open(path, { capUsd: Number(capArg), night });
ledger.record(omegaSpend(Number(usdArg), "child", "test-model", { input: 10, output: 5 }));
process.stdout.write("recorded\n");

// Keep the event loop alive until the parent kills this process.
setInterval(() => {}, 1000);
