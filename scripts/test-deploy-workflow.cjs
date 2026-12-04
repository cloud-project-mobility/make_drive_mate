/* Execute the workflow's actual preflight with synthetic GitHub responses only. */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const { parse } = require('yaml');
const workflow = parse(fs.readFileSync(require.resolve('../.github/workflows/deploy.yml'), 'utf8'));
const { deploy } = workflow.jobs;
const verified = deploy.steps.find(step => step.id === 'verified');
const rollout = deploy.steps.find(step => step.id === 'rollout');
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const current = 'a'.repeat(40);
const role = 'arn:aws:iam::123456789012:role/synthetic-deploy';

function jobAllowed(event, { arn = role, result = 'success', upstream = 'push', branch = 'main', ref = 'refs/heads/main', sha = current, upstreamSha = current } = {}) {
  const github = { ref, sha, event_name: event, event: { workflow_run: { conclusion: result, event: upstream, head_branch: branch, head_sha: upstreamSha } } };
  return new Function('github', 'vars', `return ${deploy.if};`)(github, { AWS_ROLE_ARN: arn });
}

async function preflight({ event = 'workflow_run', arn = role, change = {}, main = current, triggered = 42, candidate } = {}) {
  const outputs = {}; const calls = [];
  const run = { id: 42, conclusion: 'success', status: 'completed', event: 'push', head_branch: 'main',
    head_repository: { full_name: 'cloud-project-mobility/make_drive_mate' }, path: '.github/workflows/ci.yml', head_sha: current, ...change };
  const github = { rest: {
    actions: {
      getWorkflowRun: async () => { calls.push('run'); return { data: run }; },
      listWorkflowRuns: async (query) => {
        assert.equal(query.head_sha, main);
        assert.equal(query.workflow_id, 'ci.yml');
        assert.equal(query.branch, 'main');
        assert.equal(query.event, 'push');
        assert.equal(query.status, 'success');
        calls.push('lookup');
        return { data: { workflow_runs: candidate ? [{ ...run, ...candidate }] : [] } };
      },
    },
    repos: { getBranch: async () => { calls.push('main'); return { data: { commit: { sha: main } } }; } },
  } };
  const context = { eventName: event, repo: { owner: 'cloud-project-mobility', repo: 'make_drive_mate' }, payload: { workflow_run: { id: triggered } } };
  await new AsyncFunction('github', 'context', 'core', 'process', verified.with.script)(github, context,
    { notice() {}, setOutput: (key, value) => { outputs[key] = value; } }, { env: { CI_RUN_ID: '42', AWS_ROLE_ARN: arn } });
  return { outputs, calls };
}

test('automatic trigger and job guard require successful main push with connected role', () => {
  assert.deepEqual(workflow.on.workflow_run, { workflows: ['DriveMate CI'], types: ['completed'], branches: ['main'] });
  assert.equal(verified.env.CI_RUN_ID, "${{ github.event_name == 'workflow_run' && github.event.workflow_run.id || inputs.ci_run_id }}");
  assert.equal(jobAllowed('workflow_run'), true);
  for (const options of [{ arn: '' }, { result: 'failure' }, { upstream: 'pull_request' }, { upstream: 'workflow_dispatch' }, { branch: 'feature' }, { ref: 'refs/heads/feature' }]) {
    assert.equal(jobAllowed('workflow_run', options), false);
  }
  assert.equal(jobAllowed('workflow_dispatch', { arn: '' }), true);
});

test('automatic preflight verifies triggered run and current main; manual keeps explicit run selection', async () => {
  assert.deepEqual((await preflight()).outputs, { revision: current, run_id: '42' });
  assert.deepEqual((await preflight({ main: 'b'.repeat(40) })).outputs, {});
  await assert.rejects(preflight({ triggered: 43 }), /identity does not match/);
  const manual = await preflight({ event: 'workflow_dispatch', main: 'b'.repeat(40) });
  assert.deepEqual(manual.calls, ['run']);
});

test('missing role fails manual preflight clearly and untrusted CI still cannot deploy', async () => {
  await assert.rejects(preflight({ event: 'workflow_dispatch', arn: '' }), /AWS_ROLE_ARN is not configured/);
  for (const change of [{ event: 'pull_request' }, { event: 'workflow_dispatch' }, { conclusion: 'failure' },
    { status: 'in_progress' }, { head_branch: 'feature' }, { path: '.github/workflows/other.yml' },
    { head_repository: { full_name: 'other/repo' } }, { head_sha: 'invalid' }]) {
    await assert.rejects(preflight({ change }), /Only a successful main push/);
  }
});

async function checkCurrent(step, sha, eventName = 'workflow_run') {
  const github = { rest: { repos: { getBranch: async () => ({ data: { commit: { sha } } }) } } };
  return new AsyncFunction('github', 'context', 'core', 'process', step.with.script)(
    github, { eventName, repo: { owner: 'cloud-project-mobility', repo: 'make_drive_mate' } },
    { notice() {} }, { env: { SOURCE_REVISION: current } });
}

test('check main under lock and immediately before rollout, preserving explicit manual selection', async () => {
  assert.equal(deploy.steps[0], verified);
  assert.equal(deploy.steps[deploy.steps.indexOf(rollout) + 1].if, "steps.rollout.outputs.result == 'true'");
  assert.equal(await checkCurrent(rollout, current), true);
  assert.equal(await checkCurrent(rollout, 'b'.repeat(40)), false);
  assert.equal(await checkCurrent(rollout, 'b'.repeat(40), 'workflow_dispatch'), true);
});

test('only eligible completions can compete for the one replaceable pending production slot', () => {
  assert.equal(workflow.concurrency, undefined);
  assert.deepEqual(deploy.concurrency, { group: 'drivemate-production-deploy', 'cancel-in-progress': false });
  for (const options of [{ result: 'cancelled' }, { result: 'skipped' }, { upstreamSha: 'b'.repeat(40) }]) {
    assert.equal(jobAllowed('workflow_run', options), false);
  }
});

test('a late candidate that displaced a newer one can only recover the trusted current main artifact', async () => {
  const main = 'b'.repeat(40);
  const candidate = { id: 55, head_sha: main };
  const recovery = await preflight({ main, candidate });
  assert.deepEqual(recovery.calls, ['run', 'main', 'lookup']);
  assert.deepEqual(recovery.outputs, { revision: main, run_id: '55' });
  for (const change of [
    { head_sha: current }, { event: 'pull_request' }, { head_repository: { full_name: 'other/repo' } },
    { path: '.github/workflows/other.yml' }, { conclusion: 'failure' }, { status: 'in_progress' },
  ]) {
    await assert.rejects(preflight({ main, candidate: { ...candidate, ...change } }),
      /Only a successful main push|different revision/);
  }
  const download = deploy.steps.find(step => step.uses?.startsWith('actions/download-artifact@'));
  assert.equal(download.with['run-id'], '${{ steps.verified.outputs.run_id }}');
  assert.equal(download.with.name, 'code-release-${{ steps.verified.outputs.revision }}');
});

test('when the latest CI has not succeeded, neither AWS setup nor publication can start', async () => {
  assert.deepEqual((await preflight({ main: 'b'.repeat(40) })).outputs, {});
  for (const step of deploy.steps.slice(1, deploy.steps.indexOf(rollout))) {
    const guard = step.run?.includes('static_web_cd.py stage')
      ? "steps.web.outputs.mode == 'static'" : "steps.verified.outputs.revision != ''";
    assert.equal(step.if, guard, step.name ?? step.uses ?? step.run);
  }
  assert.equal(rollout.if, "steps.verified.outputs.revision != ''");
  const promote = deploy.steps.find(step => step.run?.includes('static_web_cd.py promote'));
  assert.equal(promote.if, "steps.rollout.outputs.result == 'true' && steps.web.outputs.mode == 'static'");
});
