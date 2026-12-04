'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { parse } = require('yaml');

function workflow(name) {
  return parse(fs.readFileSync(require.resolve(`../.github/workflows/${name}.yml`), 'utf8'));
}

test('only main pushes and main-facing PRs automatically start validation', () => {
  const ci = workflow('ci');
  const hyundai = workflow('hyundai-experiments');
  for (const config of [ci, hyundai]) {
    assert.deepEqual(Object.keys(config.on).sort(), ['pull_request', 'push', 'workflow_dispatch']);
    for (const event of ['push', 'pull_request']) {
      assert.deepEqual(config.on[event].branches, ['main']);
      assert.equal(config.on[event].types, undefined);
    }
    assert.equal(config.concurrency['cancel-in-progress'], true);
    // Main pushes share a group, PRs are independent and manual CI cannot cancel release CI.
    assert.ok(config.concurrency.group.endsWith('${{ github.event_name }}-${{ github.ref }}'));
  }
  // A docs merge following a code merge still builds the complete, deployable main tip.
  assert.deepEqual(ci.on.push, { branches: ['main'] });
  assert.deepEqual(hyundai.on.push.paths, ['experiments/hyundai-api-experiments/**', '.github/workflows/hyundai-experiments.yml']);
  assert.deepEqual(hyundai.on.pull_request.paths, hyundai.on.push.paths);
});

test('APK and legacy suites are manual, and Android has a Gradle cache key before Expo prebuild', () => {
  const android = workflow('android-apk');
  for (const config of [android, workflow('quality')]) {
    assert.deepEqual(Object.keys(config.on), ['workflow_dispatch']);
    assert.equal(config.concurrency['cancel-in-progress'], true);
  }
  const gradle = android.jobs.apk.steps.find(step => step.with?.cache === 'gradle');
  const inputs = gradle.with['cache-dependency-path'].trim().split('\n');
  assert.ok(inputs.includes('package-lock.json'));
  for (const input of inputs) assert.ok(fs.statSync(input).isFile(), input);
});
