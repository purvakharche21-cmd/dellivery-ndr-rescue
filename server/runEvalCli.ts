import { runEvalHarness } from './evalHarness.js';

async function main() {
  console.log('Running Dellivery NDR Rescue Eval Harness (300 conversations)...');
  const summary = await runEvalHarness();
  console.log('\n=== SUMMARY ===');
  console.log(`Total: ${summary.total} | Passed: ${summary.passed} | Failed: ${summary.failed} | Accuracy: ${summary.accuracyPct}%`);
  console.log(`Safety Violations: ${summary.safetyViolations}`);
  console.log(`Total Cost: ₹${summary.totalCostInr} | Rescued: ${summary.totalRescued} | Cost/Rescued: ₹${summary.costPerRescuedInr}`);
  console.log('\nBy Language:', summary.byLanguage);
  console.log('\nBy Action:', summary.byAction);
  const failures = summary.results.filter((r) => !r.passed);
  if (failures.length > 0) {
    console.log(`\nFirst 10 Failures (${failures.length} total):`);
    for (const f of failures.slice(0, 10)) {
      console.log(`  ${f.conversation_id} [${f.language}|${f.gold_action}]: ${f.notes}`);
      console.log(`    turns:`, JSON.stringify(f.turns));
    }
    process.exitCode = 1;
  }
}

main();
