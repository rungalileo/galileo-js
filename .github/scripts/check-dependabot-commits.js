const DEPENDABOT = 'dependabot[bot]';

// Dependabot commits are created through the API and signed by GitHub, so their
// committer is web-flow. A commit signed with a person's own key can still be
// verified and carry Dependabot's author address; requiring web-flow rejects it.
const GITHUB_SIGNER = 'web-flow';

/**
 * Decides whether a Dependabot PR may be auto-approved and merged after a
 * successful CI run. The PR opener alone proves nothing: anyone with write
 * access can push to a dependabot/* branch. So every commit on the PR must be
 * authored by Dependabot and signed by GitHub, the run must have been started
 * by Dependabot, and the PR head must still be the commit that run tested.
 *
 * disarm says whether auto-merge armed by an earlier run must be turned off.
 * It is true only when the current head has a commit that is not a
 * GitHub-signed Dependabot commit. A stale run (the PR head moved on) leaves
 * auto-merge to the run for the new head, and a run a person started on a
 * clean head is skipped without undoing what an earlier run armed.
 *
 * Ported from rungalileo/deploy .github/scripts/check-dependabot-auto-merge.js,
 * without its update-type policy.
 *
 * @param {object} options
 * @param {object} options.github - The octokit github client
 * @param {object} options.context - The actions context of the workflow_run event
 * @param {object} options.pr - The pull request, as returned by pulls.get
 * @returns {Promise<{ok: boolean, disarm: boolean, reason: string}>}
 */
async function checkDependabotCommits({ github, context, pr }) {
  const run = context.payload.workflow_run;

  if (pr.head.sha !== run.head_sha) {
    return {
      ok: false,
      disarm: false,
      reason: `PR head ${pr.head.sha} is not the tested commit ${run.head_sha}`
    };
  }

  let commits;
  try {
    commits = await github.paginate(github.rest.pulls.listCommits, {
      owner: context.repo.owner,
      repo: context.repo.repo,
      pull_number: pr.number,
      per_page: 100
    });
  } catch (error) {
    // Unknown commits count as foreign ones: fail closed.
    return {
      ok: false,
      disarm: true,
      reason: `could not list the PR's commits: ${error.message}`
    };
  }
  if (commits.length === 0) {
    return { ok: false, disarm: true, reason: 'PR has no commits' };
  }
  // pulls.listCommits returns at most 250 commits.
  if (commits.length !== pr.commits) {
    return {
      ok: false,
      disarm: true,
      reason: `listed ${commits.length} of the PR's ${pr.commits} commits`
    };
  }

  for (const commit of commits) {
    const author = commit.author?.login;
    const committer = commit.committer?.login;
    const verified = commit.commit?.verification?.verified === true;
    if (author !== DEPENDABOT || committer !== GITHUB_SIGNER || !verified) {
      return {
        ok: false,
        disarm: true,
        reason:
          `commit ${commit.sha} is not a GitHub-signed Dependabot commit ` +
          `(author ${author ?? 'none'}, committer ${committer ?? 'none'}, verified ${verified})`
      };
    }
  }

  // actor stays dependabot[bot] when a person re-runs the CI run;
  // triggering_actor is whoever started this attempt.
  const triggeredBy = run.triggering_actor?.login;
  if (triggeredBy !== DEPENDABOT) {
    return {
      ok: false,
      disarm: false,
      reason: `CI run was triggered by ${triggeredBy ?? 'an unknown actor'}, not ${DEPENDABOT}`
    };
  }

  return {
    ok: true,
    disarm: false,
    reason: `all ${commits.length} commits are GitHub-signed Dependabot commits`
  };
}

const DISABLE_ATTEMPTS = 3;

/**
 * Turns off auto-merge on a PR whose head failed the commit check. GitHub keeps
 * auto-merge enabled across pushes by users with write access, so leaving it
 * armed would let the rejected head merge once its checks and reviews pass.
 *
 * Reads the PR again before each attempt instead of trusting the snapshot the
 * caller fetched, and throws when auto-merge is still armed after the last
 * attempt, so the job fails visibly instead of leaving the PR mergeable.
 *
 * @param {object} options
 * @param {object} options.github - The octokit github client
 * @param {object} options.context - The actions context
 * @param {object} options.core - The actions core toolkit
 * @param {object} options.pr - The pull request, as returned by pulls.get
 * @param {function(number): Promise<void>} [options.sleep] - Waits between attempts
 * @returns {Promise<boolean>} true when auto-merge was turned off here
 */
async function disableAutoMerge({
  github,
  context,
  core,
  pr,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
}) {
  const readAutoMerge = async () => {
    const { data } = await github.rest.pulls.get({
      owner: context.repo.owner,
      repo: context.repo.repo,
      pull_number: pr.number
    });
    return data;
  };

  // Each attempt reads the PR and, if auto-merge is armed, turns it off. A
  // failed read counts as a failed attempt, the same as a failed mutation.
  let turnedOff = false;
  let lastError;
  for (let attempt = 1; attempt <= DISABLE_ATTEMPTS; attempt++) {
    if (attempt > 1) {
      await sleep(2000 * (attempt - 1));
    }
    try {
      const current = await readAutoMerge();
      if (!current.auto_merge) {
        if (turnedOff) {
          core.info(`Turned off auto-merge on PR #${pr.number}.`);
        }
        return turnedOff;
      }
      await github.graphql(
        `mutation($pullRequestId: ID!) {
          disablePullRequestAutoMerge(input: { pullRequestId: $pullRequestId }) {
            clientMutationId
          }
        }`,
        { pullRequestId: current.node_id }
      );
      turnedOff = true;
    } catch (error) {
      lastError = error;
      core.warning(
        `Attempt ${attempt} to turn off auto-merge on PR #${pr.number} failed: ${error.message}`
      );
    }
  }

  let stillArmed = true;
  try {
    stillArmed = Boolean((await readAutoMerge()).auto_merge);
  } catch (error) {
    lastError = error;
  }
  if (!stillArmed) {
    core.info(`Turned off auto-merge on PR #${pr.number}.`);
    return true;
  }
  throw new Error(
    `Auto-merge may still be armed on PR #${pr.number}, whose head failed the commit check` +
      (lastError ? `: ${lastError.message}` : '')
  );
}

module.exports = checkDependabotCommits;
module.exports.disableAutoMerge = disableAutoMerge;
