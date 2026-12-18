# Developer Documentation

Developer guide for setting up, configuring, and deploying this project.

Built on [Cloudflare Workers](https://workers.cloudflare.com/) with [Wrangler](https://developers.cloudflare.com/workers/wrangler/) and Firebase Realtime Database.

## Getting started

The repository includes a preconfigured [Dev Container](https://containers.dev/) for [GitHub Codespaces](https://github.com/features/codespaces). It installs Node.js 24 and, on creation, installs npm dependencies, writes configured secrets to `.dev.vars`, and generates Wrangler types. The authoritative setup is [`.devcontainer.json`](../.devcontainer.json).

Fork the repository if you plan to contribute through a pull request. Before creating a Codespace, configure these values as Codespaces secrets:

- `FIREBASE_REALTIME_DATABASE_URL`
- `FIREBASE_HIDDEN_PATH`
- `IP_HASH_SALT`
- `ADMIN_KEY`
- `MONITORING_KEY`

For local development outside Codespaces, place the same variables in `.dev.vars` at the repository root. This file is ignored by Git and must not be committed. Wrangler is installed as a local npm dependency.

Authenticate Wrangler with Cloudflare before deploying:

```bash
npm run cf:login
```

Local development does not require Cloudflare authentication.

## Configuration

The current Worker settings, required secrets, KV binding, and Smart Placement setting are maintained in [`wrangler.jsonc`](../wrangler.jsonc). Application limits and defaults are maintained in [`config.ts`](../config.ts), with minimum-value validation in [`main.ts`](../main.ts). Refer to these files for current values instead of maintaining duplicate copies here.

The Worker uses a Cloudflare Workers KV namespace bound as `RATE_LIMIT_KV` for daily write limits. To create a namespace for your own deployment, run:

```bash
npx wrangler kv namespace create RATE_LIMIT_KV
```

Set the returned namespace ID in `wrangler.jsonc` and keep the binding name `RATE_LIMIT_KV`, which is used by the Worker code.

The required runtime variables are `FIREBASE_REALTIME_DATABASE_URL`, `FIREBASE_HIDDEN_PATH`, `IP_HASH_SALT`, `ADMIN_KEY`, and `MONITORING_KEY`. Use a separate Firebase database for local testing when possible. The Firebase connection values should point to the database used by that environment; the salt and API keys can differ between local and deployed environments.

For a deployed Worker, set the values as Cloudflare secrets. Run each command separately:

```bash
npx wrangler secret put FIREBASE_REALTIME_DATABASE_URL
npx wrangler secret put FIREBASE_HIDDEN_PATH
npx wrangler secret put IP_HASH_SALT
npx wrangler secret put ADMIN_KEY
npx wrangler secret put MONITORING_KEY
```

Keep `FIREBASE_HIDDEN_PATH`, `IP_HASH_SALT`, `ADMIN_KEY`, and `MONITORING_KEY` private. Use strong, randomly generated values for the path, salt, and keys.

## Firebase Realtime Database setup

The database stores each link's destination, creation time, and verification state, along with a counter of stored links.

1. Create a Firebase project and a Realtime Database.
2. In the database **Rules** tab, add the following rules. Replace `YOUR_SECRET_PATH` with the value configured as `FIREBASE_HIDDEN_PATH`, then save the rules.

```json
{
    "rules": {
        "YOUR_SECRET_PATH": {
            ".read": false,
            ".write": false,
            "meta": {
                ".write": "newData.hasChild('_url_counter')",
                "_url_counter": {
                    ".read": true,
                    ".validate": "newData.isNumber() && newData.val() >= 0"
                }
            },
            "urls": {
                ".read": true,
                "$shortcode": {
                    ".write": "(!data.exists() && newData.exists()) || (data.exists() && !newData.exists()) || (data.exists() && newData.exists() && data.child('long_url').val() === newData.child('long_url').val() && data.child('post_date').val() === newData.child('post_date').val())",
                    ".validate": "(!newData.exists()) || (newData.child('is_verified').isBoolean() && newData.child('long_url').isString() && newData.child('long_url').val().length <= 2000 && newData.child('long_url').val().matches(/^(ht|f)tp(s?):\\/\\/[0-9a-zA-Z]([\\-\\.\\w]*[0-9a-zA-Z])*(?::[0-9]+)?(\\/.*)?$/) && newData.child('post_date').isString() && newData.child('post_date').val().matches(/^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(\\.\\d{3})?Z$/))",
                    "long_url": {
                        ".validate": "newData.isString() && newData.val().length <= 2000"
                    },
                    "post_date": {
                        ".validate": "newData.isString()"
                    },
                    "is_verified": {
                        ".validate": "newData.isBoolean()"
                    },
                    "$other": {
                        ".validate": false
                    }
                }
            }
        }
    }
}
```

These rules keep the database root and unspecified paths private. They allow reads of the URL collection and counter, constrain URL records to the expected fields, and permit the Worker to create, verify, delete links, and update the counter.

## Development and deployment

Generate Worker types after changing Wrangler configuration:

```bash
npm run cf:types
npm run ts:check
```

`npm run ts:check` checks the application, unit tests, and integration tests in sequence. Use `npm run ts:check:app`, `npm run ts:check:unit`, or `npm run ts:check:integration` to check a single configuration. Generate the Wrangler types first so `worker-configuration.d.ts` is available.

Start the local Worker with `npm run cf:dev`. Run `npm run test` to execute both test suites, or use `npm run test:unit` and `npm run test:integration` separately. Integration tests use the Cloudflare Worker runtime and create and delete links in the configured Firebase database, so use an isolated test database and never use the public service or a production database.

Use `npm run test:unit:coverage` to collect unit coverage and enforce the configured thresholds. For continuous testing, use `npm run test:watch:unit` or `npm run test:watch:integration`. The integration watch mode also interacts with the configured database.

Format files with `npm run fmt` or check formatting with `npm run fmt:check`. For the complete command list and CI details, see [`CONTRIBUTING.md`](../CONTRIBUTING.md).

Run `npm run check` for formatting, TypeScript checks, and both test suites in sequence. This command includes integration tests, so configure an isolated test database first.

After configuring Cloudflare secrets, deploy with:

```bash
npm run cf:deploy
```

## Support

For issues or questions, open an [issue on GitHub](https://github.com/Nde-Code/NSH/issues).
