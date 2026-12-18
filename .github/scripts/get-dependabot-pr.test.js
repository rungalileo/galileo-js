const assert = require('node:assert/strict');
const test = require('node:test');
const getDependabotPr = require('./get-dependabot-pr');

function dependencyPull(number, changedFiles, user = 'dependabot[bot]') {
  return {
    number,
    changed_files: changedFiles,
    state: 'open',
    user: { login: user }
  };
}

async function selectPull(pulls, filePages, routeReviews = true) {
  const reviewRequests = [];
  const fileRequests = [];
  const listFiles = () =>
    assert.fail('List PR files through Octokit pagination');
  const result = await getDependabotPr({
    github: {
      rest: {
        pulls: {
          get: async ({ pull_number }) => ({
            data: pulls.find(({ number }) => number === pull_number)
          }),
          listFiles
        }
      },
      paginate: async (method, options) => {
        assert.equal(method, listFiles);
        assert.equal(options.per_page, 100);
        fileRequests.push(options.pull_number);
        return filePages[options.pull_number].flat();
      }
    },
    context: {
      repo: { owner: 'rungalileo', repo: 'galileo-js' },
      payload: { workflow_run: { pull_requests: pulls } }
    },
    core: { info() {} },
    requestWorkflowReview: routeReviews
      ? async (number) => {
          reviewRequests.push(number);
        }
      : undefined
  });
  return { result, reviewRequests, fileRequests };
}

test('routes a workflow found on a later page and still selects an ordinary dependency PR', async () => {
  const pulls = [dependencyPull(1, 101), dependencyPull(2, 1)];
  const firstPage = Array.from({ length: 100 }, (_, index) => ({
    filename: `docs/${index}.md`
  }));
  const { result, reviewRequests, fileRequests } = await selectPull(pulls, {
    1: [firstPage, [{ filename: '.github/workflows/publish.yaml' }]],
    2: [[{ filename: 'package-lock.json' }]]
  });
  assert.equal(result.prNumber, 2);
  assert.deepEqual(reviewRequests, [1]);
  assert.deepEqual(fileRequests, [1, 2]);
});

test('preserves human review for a workflow or composite action renamed away from .github', async () => {
  const pulls = [dependencyPull(1, 1), dependencyPull(2, 1)];
  const { result, reviewRequests } = await selectPull(pulls, {
    1: [
      [
        {
          filename: 'publish.yaml',
          previous_filename: '.github/workflows/publish.yaml'
        }
      ]
    ],
    2: [
      [
        {
          filename: 'action.yaml',
          previous_filename: '.github/actions/setup/action.yaml'
        }
      ]
    ]
  });
  assert.equal(result, null);
  assert.deepEqual(reviewRequests, [1, 2]);
});

test('requires review when the changed file list is incomplete', async () => {
  const { result, reviewRequests } = await selectPull([dependencyPull(1, 2)], {
    1: [[{ filename: 'package-lock.json' }]]
  });
  assert.equal(result, null);
  assert.deepEqual(reviewRequests, [1]);
});

test('keeps failed-CI notifications eligible without reading the files or requesting a second review', async () => {
  const { result, reviewRequests, fileRequests } = await selectPull(
    [dependencyPull(1, 1, 'human'), dependencyPull(2, 1)],
    {},
    false
  );
  assert.equal(result.prNumber, 2);
  assert.deepEqual(reviewRequests, []);
  assert.deepEqual(fileRequests, []);
});
