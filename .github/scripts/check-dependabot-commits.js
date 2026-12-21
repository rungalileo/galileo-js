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
 * Ported from rungalileo/deploy .github/scripts/check-dependabot-auto-merge.js,
 * without its update-type policy.
 *
 * @param {object} options
 * @param {object} options.github - The octokit github client
 * @param {object} options.context - The actions context of the workflow_run event
 * @param {object} options.pr - The pull request, as returned by pulls.get
 * @returns {Promise<{ok: boolean, reason: string}>}
 */
async function checkDependabotCommits({ github, context, pr }) {
  const run = context.payload.workflow_run;

  // actor stays dependabot[bot] when a person re-runs the CI run;
  // triggering_actor is whoever started this attempt.
  const triggeredBy = run.triggering_actor?.login;
  if (triggeredBy !== DEPENDABOT) {
    return {
      ok: false,
      reason: `CI run was triggered by ${triggeredBy ?? 'an unknown actor'}, not ${DEPENDABOT}`
    };
  }

  if (pr.head.sha !== run.head_sha) {
    return {
      ok: false,
      reason: `PR head ${pr.head.sha} is not the tested commit ${run.head_sha}`
    };
  }

  const commits = await github.paginate(github.rest.pulls.listCommits, {
    owner: context.repo.owner,
    repo: context.repo.repo,
    pull_number: pr.number,
    per_page: 100
  });
  if (commits.length === 0) {
    return { ok: false, reason: 'PR has no commits' };
  }
  // pulls.listCommits returns at most 250 commits.
  if (commits.length !== pr.commits) {
    return {
      ok: false,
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
        reason:
          `commit ${commit.sha} is not a GitHub-signed Dependabot commit ` +
          `(author ${author ?? 'none'}, committer ${committer ?? 'none'}, verified ${verified})`
      };
    }
  }

  return {
    ok: true,
    reason: `all ${commits.length} commits are GitHub-signed Dependabot commits`
  };
}

/**
 * Turns off auto-merge that an earlier run armed on a PR this run rejected.
 * GitHub keeps auto-merge enabled across pushes by users with write access, so
 * returning without this would let the rejected head merge once its checks pass.
 *
 * @param {object} options
 * @param {object} options.github - The octokit github client
 * @param {object} options.core - The actions core toolkit
 * @param {object} options.pr - The pull request, as returned by pulls.get
 * @returns {Promise<boolean>} true when auto-merge was turned off here
 */
async function disableAutoMerge({ github, core, pr }) {
  if (!pr.auto_merge) {
    return false;
  }
  try {
    await github.graphql(
      `mutation($pullRequestId: ID!) {
        disablePullRequestAutoMerge(input: { pullRequestId: $pullRequestId }) {
          clientMutationId
        }
      }`,
      { pullRequestId: pr.node_id }
    );
  } catch (error) {
    // Someone else turned it off between pulls.get and this call.
    if (
      /auto[- ]?merge is not enabled|not in the correct state/i.test(
        error.message ?? ''
      )
    ) {
      core.info(`Auto-merge on PR #${pr.number} was already off.`);
      return false;
    }
    throw error;
  }
  core.info(`Turned off auto-merge on PR #${pr.number}.`);
  return true;
}

module.exports = checkDependabotCommits;
module.exports.disableAutoMerge = disableAutoMerge;
