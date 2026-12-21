const assert = require('node:assert/strict');

const checkDependabotCommits = require('./check-dependabot-commits.js');
const { disableAutoMerge } = checkDependabotCommits;

const HEAD_SHA = 'c67207c2f99ca8a94d8a956911846dee365d1ad1';

function dependabotCommit({ sha = HEAD_SHA } = {}) {
  return {
    sha,
    author: { login: 'dependabot[bot]', type: 'Bot' },
    committer: { login: 'web-flow', type: 'User' },
    commit: {
      message: 'chore(deps): bump example from 1.0.0 to 1.0.1',
      verification: { verified: true, reason: 'valid' }
    }
  };
}

function setup({
  commits = [dependabotCommit()],
  triggeringActor = 'dependabot[bot]',
  runHeadSha = HEAD_SHA,
  prHeadSha = HEAD_SHA,
  prCommitCount = commits.length
} = {}) {
  const listCommits = () => {
    throw new Error('call through github.paginate');
  };
  const paginateCalls = [];
  const github = {
    rest: { pulls: { listCommits } },
    paginate: async (method, params) => {
      paginateCalls.push({ method, params });
      return commits;
    }
  };
  const context = {
    repo: { owner: 'rungalileo', repo: 'example' },
    payload: {
      workflow_run: {
        event: 'pull_request',
        head_sha: runHeadSha,
        actor: { login: 'dependabot[bot]' },
        triggering_actor:
          triggeringActor === null ? null : { login: triggeringActor }
      }
    }
  };
  const pr = {
    number: 42,
    head: { sha: prHeadSha },
    user: { login: 'dependabot[bot]' },
    commits: prCommitCount
  };
  return { args: { github, context, pr }, paginateCalls, listCommits };
}

describe('checkDependabotCommits', () => {
  it('passes a GitHub-signed Dependabot commit and lists commits through paginate', async () => {
    const { args, paginateCalls, listCommits } = setup();
    assert.deepEqual(await checkDependabotCommits(args), {
      ok: true,
      disarm: false,
      reason: 'all 1 commits are GitHub-signed Dependabot commits'
    });
    assert.equal(paginateCalls.length, 1);
    assert.equal(paginateCalls[0].method, listCommits);
    assert.deepEqual(paginateCalls[0].params, {
      owner: 'rungalileo',
      repo: 'example',
      pull_number: 42,
      per_page: 100
    });
  });

  it('passes several Dependabot commits, such as after a rebase', async () => {
    const { args } = setup({
      commits: [dependabotCommit({ sha: 'a'.repeat(40) }), dependabotCommit()]
    });
    assert.equal((await checkDependabotCommits(args)).ok, true);
  });

  it('fails a run that a person triggered on a clean head without disarming', async () => {
    const { args } = setup({ triggeringActor: 'some-engineer' });
    assert.deepEqual(await checkDependabotCommits(args), {
      ok: false,
      disarm: false,
      reason: 'CI run was triggered by some-engineer, not dependabot[bot]'
    });
  });

  it('disarms when a person pushed a commit and triggered the run', async () => {
    const commit = dependabotCommit();
    commit.author = { login: 'some-engineer', type: 'User' };
    const { args } = setup({
      commits: [commit],
      triggeringActor: 'some-engineer'
    });
    const result = await checkDependabotCommits(args);
    assert.equal(result.ok, false);
    assert.equal(result.disarm, true);
    assert.match(result.reason, /author some-engineer/);
  });

  it('fails when triggering_actor is missing', async () => {
    const { args } = setup({ triggeringActor: null });
    assert.equal((await checkDependabotCommits(args)).ok, false);
  });

  it('fails a stale run without disarming when the PR head moved', async () => {
    const { args, paginateCalls } = setup({ prHeadSha: 'b'.repeat(40) });
    const result = await checkDependabotCommits(args);
    assert.equal(result.ok, false);
    assert.equal(result.disarm, false);
    assert.match(result.reason, /is not the tested commit/);
    assert.equal(paginateCalls.length, 0);
  });

  it('fails a commit a person made in the web editor', async () => {
    const commit = dependabotCommit();
    commit.author = { login: 'some-engineer', type: 'User' };
    const { args } = setup({ commits: [commit] });
    const result = await checkDependabotCommits(args);
    assert.equal(result.ok, false);
    assert.equal(result.disarm, true);
    assert.match(
      result.reason,
      /author some-engineer, committer web-flow, verified true/
    );
  });

  it('fails a Dependabot-authored commit signed with a personal key', async () => {
    const commit = dependabotCommit();
    commit.committer = { login: 'some-engineer', type: 'User' };
    const { args } = setup({ commits: [commit] });
    const result = await checkDependabotCommits(args);
    assert.equal(result.ok, false);
    assert.match(result.reason, /committer some-engineer/);
  });

  it('fails an unverified commit', async () => {
    const commit = dependabotCommit();
    commit.commit.verification = { verified: false, reason: 'unsigned' };
    const { args } = setup({ commits: [commit] });
    const result = await checkDependabotCommits(args);
    assert.equal(result.ok, false);
    assert.match(result.reason, /verified false/);
  });

  it('fails a commit whose author is not linked to an account', async () => {
    const commit = dependabotCommit();
    commit.author = null;
    const { args } = setup({ commits: [commit] });
    const result = await checkDependabotCommits(args);
    assert.equal(result.ok, false);
    assert.match(result.reason, /author none/);
  });

  it('fails when the head commit is not from Dependabot', async () => {
    const foreign = dependabotCommit();
    foreign.author = { login: 'some-engineer', type: 'User' };
    const { args } = setup({
      commits: [dependabotCommit({ sha: 'c'.repeat(40) }), foreign]
    });
    const result = await checkDependabotCommits(args);
    assert.equal(result.ok, false);
    assert.match(result.reason, new RegExp(`commit ${HEAD_SHA}`));
  });

  it('fails when an earlier commit is not from Dependabot and the head is', async () => {
    const foreign = dependabotCommit({ sha: 'd'.repeat(40) });
    foreign.author = { login: 'some-engineer', type: 'User' };
    const { args } = setup({ commits: [foreign, dependabotCommit()] });
    const result = await checkDependabotCommits(args);
    assert.equal(result.ok, false);
    assert.match(result.reason, new RegExp(`commit ${'d'.repeat(40)}`));
  });

  it('fails when the commit list is shorter than the PR', async () => {
    const { args } = setup({ prCommitCount: 251 });
    assert.deepEqual(await checkDependabotCommits(args), {
      ok: false,
      disarm: true,
      reason: "listed 1 of the PR's 251 commits"
    });
  });

  it('disarms when the commit list cannot be read', async () => {
    const { args } = setup();
    args.github.paginate = async () => {
      throw new Error('Server Error');
    };
    assert.deepEqual(await checkDependabotCommits(args), {
      ok: false,
      disarm: true,
      reason: "could not list the PR's commits: Server Error"
    });
  });

  it('fails a PR with no commits', async () => {
    const { args } = setup({ commits: [] });
    assert.deepEqual(await checkDependabotCommits(args), {
      ok: false,
      disarm: true,
      reason: 'PR has no commits'
    });
  });
});

describe('disableAutoMerge', () => {
  // states: auto_merge returned by each pulls.get, in order.
  // errors: what each graphql call throws, in order (null for success).
  function setupDisable({ states, errors = [] }) {
    const gets = [];
    const mutations = [];
    const sleeps = [];
    const logs = [];
    const warnings = [];
    const github = {
      rest: {
        pulls: {
          get: async (params) => {
            gets.push(params);
            const autoMerge =
              states[Math.min(gets.length - 1, states.length - 1)];
            if (autoMerge instanceof Error) {
              throw autoMerge;
            }
            return {
              data: { number: 42, node_id: 'PR_node', auto_merge: autoMerge }
            };
          }
        }
      },
      graphql: async (query, variables) => {
        mutations.push({ query, variables });
        const error = errors[mutations.length - 1];
        if (error) {
          throw error;
        }
        return {};
      }
    };
    const context = { repo: { owner: 'rungalileo', repo: 'example' } };
    const core = {
      info: (message) => logs.push(message),
      warning: (message) => warnings.push(message)
    };
    // The caller's snapshot says auto-merge is off: it must not be trusted.
    const pr = { number: 42, node_id: 'PR_node', auto_merge: null };
    const sleep = async (ms) => {
      sleeps.push(ms);
    };
    return {
      args: { github, context, core, pr, sleep },
      gets,
      mutations,
      sleeps,
      logs,
      warnings
    };
  }

  const ARMED = { merge_method: 'squash' };

  it('turns off auto-merge armed after the caller read the PR, and confirms it', async () => {
    const { args, gets, mutations, logs } = setupDisable({
      states: [ARMED, null]
    });
    assert.equal(await disableAutoMerge(args), true);
    assert.equal(mutations.length, 1);
    assert.match(mutations[0].query, /disablePullRequestAutoMerge/);
    assert.deepEqual(mutations[0].variables, { pullRequestId: 'PR_node' });
    assert.deepEqual(gets[0], {
      owner: 'rungalileo',
      repo: 'example',
      pull_number: 42
    });
    assert.equal(gets.length, 2);
    assert.match(logs[0], /Turned off auto-merge/);
  });

  it('does nothing when auto-merge is not armed', async () => {
    const { args, mutations } = setupDisable({ states: [null] });
    assert.equal(await disableAutoMerge(args), false);
    assert.equal(mutations.length, 0);
  });

  it('retries after a failed attempt and waits between attempts', async () => {
    const { args, mutations, sleeps, warnings } = setupDisable({
      states: [ARMED, ARMED, null],
      errors: [new Error('Something went wrong')]
    });
    assert.equal(await disableAutoMerge(args), true);
    assert.equal(mutations.length, 2);
    assert.deepEqual(sleeps, [2000, 4000]);
    assert.match(warnings[0], /Attempt 1 .* failed: Something went wrong/);
  });

  it('treats auto-merge turned off by someone else as done', async () => {
    const { args } = setupDisable({
      states: [ARMED, null],
      errors: [new Error('Pull request auto merge is not enabled')]
    });
    assert.equal(await disableAutoMerge(args), false);
  });

  it('fails the job when auto-merge is still armed after every attempt', async () => {
    const error = new Error('Resource not accessible by integration');
    const { args, mutations } = setupDisable({
      states: [ARMED],
      errors: [error, error, error]
    });
    await assert.rejects(
      disableAutoMerge(args),
      /may still be armed on PR #42.*Resource not accessible/
    );
    assert.equal(mutations.length, 3);
  });

  it('fails the job when the mutation succeeds but auto-merge stays armed', async () => {
    const { args } = setupDisable({ states: [ARMED] });
    await assert.rejects(
      disableAutoMerge(args),
      /may still be armed on PR #42/
    );
  });

  it('retries after a failed read of the PR', async () => {
    const { args, mutations, warnings } = setupDisable({
      states: [new Error('Bad gateway'), ARMED, null]
    });
    assert.equal(await disableAutoMerge(args), true);
    assert.equal(mutations.length, 1);
    assert.match(warnings[0], /Attempt 1 .* failed: Bad gateway/);
  });

  it('fails the job when the PR cannot be read at all', async () => {
    const { args, mutations } = setupDisable({
      states: [new Error('Bad gateway')]
    });
    await assert.rejects(
      disableAutoMerge(args),
      /may still be armed on PR #42.*Bad gateway/
    );
    assert.equal(mutations.length, 0);
  });
});
