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

  it('fails a run that a person triggered, such as a re-run', async () => {
    const { args, paginateCalls } = setup({ triggeringActor: 'some-engineer' });
    assert.deepEqual(await checkDependabotCommits(args), {
      ok: false,
      reason: 'CI run was triggered by some-engineer, not dependabot[bot]'
    });
    assert.equal(paginateCalls.length, 0);
  });

  it('fails when triggering_actor is missing', async () => {
    const { args } = setup({ triggeringActor: null });
    assert.equal((await checkDependabotCommits(args)).ok, false);
  });

  it('fails when the PR head moved after the CI run', async () => {
    const { args, paginateCalls } = setup({ prHeadSha: 'b'.repeat(40) });
    const result = await checkDependabotCommits(args);
    assert.equal(result.ok, false);
    assert.match(result.reason, /is not the tested commit/);
    assert.equal(paginateCalls.length, 0);
  });

  it('fails a commit a person made in the web editor', async () => {
    const commit = dependabotCommit();
    commit.author = { login: 'some-engineer', type: 'User' };
    const { args } = setup({ commits: [commit] });
    const result = await checkDependabotCommits(args);
    assert.equal(result.ok, false);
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
      reason: "listed 1 of the PR's 251 commits"
    });
  });

  it('fails a PR with no commits', async () => {
    const { args } = setup({ commits: [] });
    assert.deepEqual(await checkDependabotCommits(args), {
      ok: false,
      reason: 'PR has no commits'
    });
  });
});

describe('disableAutoMerge', () => {
  function setupDisable({
    autoMerge = { merge_method: 'squash' },
    graphqlError = null
  } = {}) {
    const calls = [];
    const logs = [];
    const github = {
      graphql: async (query, variables) => {
        calls.push({ query, variables });
        if (graphqlError) {
          throw graphqlError;
        }
        return {};
      }
    };
    const core = { info: (message) => logs.push(message) };
    const pr = { number: 42, node_id: 'PR_node', auto_merge: autoMerge };
    return { args: { github, core, pr }, calls, logs };
  }

  it('turns off auto-merge that an earlier run armed', async () => {
    const { args, calls } = setupDisable();
    assert.equal(await disableAutoMerge(args), true);
    assert.equal(calls.length, 1);
    assert.match(calls[0].query, /disablePullRequestAutoMerge/);
    assert.deepEqual(calls[0].variables, { pullRequestId: 'PR_node' });
  });

  it('does nothing when auto-merge is not armed', async () => {
    const { args, calls } = setupDisable({ autoMerge: null });
    assert.equal(await disableAutoMerge(args), false);
    assert.equal(calls.length, 0);
  });

  it('treats auto-merge already turned off as done', async () => {
    const { args, logs } = setupDisable({
      graphqlError: new Error('Pull request auto merge is not enabled')
    });
    assert.equal(await disableAutoMerge(args), false);
    assert.match(logs[0], /already off/);
  });

  it('fails the job on any other error', async () => {
    const { args } = setupDisable({
      graphqlError: new Error('Resource not accessible by integration')
    });
    await assert.rejects(disableAutoMerge(args), /Resource not accessible/);
  });
});
