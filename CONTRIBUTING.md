# Contributing

Thank you for your interest in contributing to NSH. Contributions are welcome, whether they involve improving existing functionality, fixing bugs, or introducing new features.

Before submitting a contribution, please take the time to read the following guidelines.

## Understanding the project

NSH is a small personal project. Its codebase is intentionally kept relatively simple, without extensive documentation or unnecessary architectural complexity.

The technical documentation is available in [`docs/documentation.md`](docs/documentation.md). However, this document mainly covers setup, configuration, and deployment. It is not intended to explain every implementation detail or coding decision.

Before making any changes, you are expected to take the time to explore the repository and understand how the project works.

In particular:

- Read the existing source code and understand its structure.
- Familiarize yourself with how different modules interact.
- Pay attention to existing naming conventions, formatting, coding patterns, and architectural choices.
- Understand how existing functionality is implemented before attempting to modify or extend it.

The existing codebase should be your main reference when working on the project.

The goal is not to introduce new conventions or restructure the project unnecessarily, but to produce code that fits naturally into the existing implementation.

## Code contributions

All submitted code must follow the conventions and patterns already used throughout the project.

Please make sure that:

- Your code follows the existing naming and formatting conventions.
- New functionality is implemented consistently with the existing architecture.
- Changes remain focused and avoid unnecessary complexity.
- Existing functionality is not broken by unrelated modifications.
- Types are properly defined and used throughout the TypeScript codebase.

Avoid introducing additional dependencies, abstractions, or architectural changes unless they are genuinely necessary.

The project intentionally does not use ESLint. For a project of this size, I consider the additional configuration and maintenance unnecessary. TypeScript and Prettier provide the checks needed for the current codebase.

### Comments

Please avoid adding unnecessary comments.

Code should be understandable through its structure, naming, and implementation rather than relying on comments to explain what it does.

Comments should only be added when a particular implementation detail or decision genuinely requires clarification.

## Available commands

The project uses npm scripts to provide the following commands:

| Command                          | Description                                             |
| -------------------------------- | ------------------------------------------------------- |
| `npm run cf:dev`                 | Start the local development server using Wrangler.      |
| `npm run cf:deploy`              | Deploy the Worker.                                      |
| `npm run cf:types`               | Generate Cloudflare Workers TypeScript definitions.     |
| `npm run cf:login`               | Authenticate with Cloudflare through Wrangler.          |
| `npm run ts:check`               | Check TypeScript types without generating output.       |
| `npm run test:unit`              | Run unit tests.                                         |
| `npm run test:unit:coverage`     | Run unit tests and enforce coverage thresholds.         |
| `npm run test:integration`       | Run integration tests in the Cloudflare Worker runtime. |
| `npm run test:watch:unit`        | Run unit tests in watch mode.                           |
| `npm run test:watch:integration` | Run integration tests in watch mode.                    |
| `npm test`                       | Run unit and integration test suites.                   |
| `npm run fmt:check`              | Check formatting with Prettier.                         |
| `npm run fmt`                    | Format project files using Prettier.                    |

## Commit messages

This project follows the [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/) specification.

Please use this convention for all commit messages to keep the project history consistent and readable.

## Continuous integration

The project uses GitHub Actions to automatically validate changes and maintain the reliability of the codebase.

The CI workflow is triggered by:

- Pushes to the `main` branch.
- Pull requests.
- A monthly scheduled execution on the 17th at 01:27 UTC.
- Manual executions through GitHub Actions (`workflow_dispatch`).

The CI pipeline consists of four jobs:

- **Format check (Prettier):** Installs npm dependencies and runs `npm run fmt:check` to verify that the submitted code follows the project's formatting rules.
- **Type check (TypeScript):** Installs npm dependencies, generates Cloudflare Workers TypeScript definitions using `npm run cf:types`, and runs `npm run ts:check` to verify that the code is correctly typed.
- **Unit tests:** Runs `npm run test:unit` to validate individual functions independently of the Worker integration environment.
- **Integration tests:** Creates `.dev.vars` using the required GitHub Actions secrets and runs `npm run test:integration` against the Cloudflare Worker runtime.

The execution conditions differ depending on the event:

| Job               | Push | Pull request | Schedule | Manual |
| ----------------- | :--: | :----------: | :------: | :----: |
| Format check      | Yes  |     Yes      |    No    |  Yes   |
| Type check        | Yes  |     Yes      |    No    |  Yes   |
| Unit tests        | Yes  |     Yes      |    No    |  Yes   |
| Integration tests | Yes  |      No      |   Yes    |  Yes   |

Integration tests are intentionally excluded from pull requests because they require repository secrets and interact with the configured Firebase database.

The scheduled execution runs the integration test suite monthly, providing an additional check of the application against its configured Firebase environment.

The workflow uses Node.js 24 and installs dependencies with `npm ci` to ensure a consistent environment across CI executions.

All jobs use read-only repository permissions (`contents: read`).

Automated checks are an important part of the review process. Contributions must not introduce unexplained failures or bypass existing validation mechanisms.

## Testing

Tests are written in TypeScript with Vitest and live in separate directories:

- `tests/unit/` tests helpers, Firebase adapters, configuration, and Worker route logic with external dependencies isolated.
- `tests/integration/` exercises the application through the Cloudflare Worker runtime and checks its API behavior against the configured Firebase database.

Add focused unit tests beside the relevant domain area under `tests/unit/`. Add API-level scenarios to `tests/integration/`. Import production values from [`config.ts`](config.ts) instead of duplicating them in tests.

Run `npm run test:unit` for unit tests, `npm run test:unit:coverage` for unit tests with coverage, `npm run test:watch:unit` while developing, `npm run test:integration` for API integration tests, or `npm test` for both suites.

Coverage reports are written to `coverage/`; the coverage command enforces 100% statements, branches, functions, and lines.

Integration tests create links, exercise quotas, and delete their test links afterward. They run the real Worker code, but still interact with the Firebase database configured in `.dev.vars`.

**Only run integration tests with an isolated test database or another environment for which you have explicit authorization. Never point them at the public NSH service or a production database.**

Codespaces inject the five required environment variables (`FIREBASE_REALTIME_DATABASE_URL`, `FIREBASE_HIDDEN_PATH`, `IP_HASH_SALT`, `ADMIN_KEY`, and `MONITORING_KEY`) and write them to `.dev.vars` during initialization.

The `.dev.vars` file is git-ignored and must never be committed.

CI creates `.dev.vars` directly from the corresponding GitHub Actions secrets before running integration tests. All five secrets must be configured in the repository for the integration environment to work correctly. Missing or invalid values can cause the integration tests to fail.

## Pull requests

Every pull request must include a clear and sufficiently detailed description of the proposed changes.

Please explain:

- **What:** What has been implemented or modified.
- **Why:** Why the change is necessary and what problem it addresses.
- **How:** How the implementation works and what approach was chosen.
- **Constraints:** Any relevant limitations, technical constraints, or design decisions.

The description should demonstrate that you understand the implementation and the reasons behind your choices.

Before submitting your pull request, please make sure that:

- You have taken the time to understand the existing codebase.
- Your changes follow the project's existing conventions.
- TypeScript checks pass successfully.
- Prettier formatting checks pass successfully.
- Unit tests pass with the configured coverage thresholds.
- Integration tests have been run only against an authorized, isolated test database.
- Your pull request clearly explains the purpose and implementation of your changes.

Pull requests containing unexplained changes, unnecessary complexity, or code that does not follow the project's conventions may be rejected.

## AI-assisted contributions

The use of AI tools is absolutely welcome.

However, **you must fully understand every line of code you submit, from beginning to end.**

Using AI to generate, modify, or review code does not remove your responsibility for understanding its behavior, implementation, and potential consequences.

You must be able to explain your changes, justify your technical decisions, and take responsibility for the submitted code.

Code that you cannot properly explain or maintain is not an acceptable contribution, regardless of how it was produced.

## Final notes

NSH is intentionally a small and relatively lightweight project. Maintaining its simplicity, consistency, and reliability is more important than introducing unnecessary features or complexity.

Take the time to understand the project before contributing, and make sure your changes fit naturally into the existing codebase.

Thank you for taking the time to help improve NSH.
