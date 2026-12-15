import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const report = JSON.parse(readFileSync(process.argv[2], 'utf8'));
assert.equal(report.success, true, 'Test run did not succeed');
assert.equal(report.numFailedTests, 0, 'Failed tests');
assert.equal(report.numPendingTests, 0, 'Skipped tests are not accepted in Windows validation');
assert.ok(report.numPassedTests > 0, 'No tests ran');
if (process.argv.includes('--windows-shim')) {
  assert.equal(process.platform, 'win32');
  const tests = report.testResults.flatMap((suite) => suite.assertionResults);
  assert.ok(tests.some((test) => test.title.includes('runs a .cmd shim through cmd.exe') && test.status === 'passed'), 'Windows command shim did not run');
}
console.log(`Verified ${report.numPassedTests} tests with no failures or skips.`);
