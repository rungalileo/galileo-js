/**
 * Finds an open Dependabot PR from a workflow_run event.
 * Iterates all associated PRs (not just the first) to handle
 * cases where multiple PRs are linked to a single workflow run.
 *
 * @param {object} options
 * @param {object} options.github - The octokit github client
 * @param {object} options.context - The actions context
 * @param {object} options.core - The actions core toolkit
 * @param {(prNumber: number) => Promise<void>} [options.requestWorkflowReview] - Route workflow changes to a reviewer
 * @returns {Promise<{prNumber: number, pr: object} | null>}
 */
module.exports = async function getDependabotPr({
  github,
  context,
  core,
  requestWorkflowReview
}) {
  const workflowRun = context.payload.workflow_run;
  const prs = workflowRun.pull_requests || [];

  if (prs.length === 0) {
    core.info('No pull requests associated with this workflow run.');
    return null;
  }

  for (const candidate of prs) {
    const { data: pr } = await github.rest.pulls.get({
      owner: context.repo.owner,
      repo: context.repo.repo,
      pull_number: candidate.number
    });
    if (pr.user?.login !== 'dependabot[bot]' || pr.state !== 'open') continue;

    if (requestWorkflowReview) {
      const files = await github.paginate(github.rest.pulls.listFiles, {
        owner: context.repo.owner,
        repo: context.repo.repo,
        pull_number: candidate.number,
        per_page: 100
      });
      if (
        files.length !== pr.changed_files ||
        files.some(({ filename, previous_filename }) =>
          [filename, previous_filename].some((path) =>
            /^\.github\/(workflows|actions)\//.test(path ?? '')
          )
        )
      ) {
        core.info(
          `PR #${candidate.number} requires manual review - skipping auto-merge.`
        );
        await requestWorkflowReview(candidate.number);
        continue;
      }
    }

    return { prNumber: candidate.number, pr };
  }

  return null;
};
