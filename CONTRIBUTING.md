# Contributing

Contributions should preserve the central boundary: reusable, generalized
assets may enter the partner portfolio; customer-specific material stays in
the customer environment.

## Before opening a pull request

Run:

```bash
npm ci
UV_CACHE_DIR=.uv-cache uv sync --locked
npm run verify
```

`npm run verify` includes formatting, linting, type checks, unit tests,
standalone-boundary tests, AgentCore CLI command smoke tests, license checks,
secret scanning, and Node/Python dependency audits.

## Pull requests

Include:

- The problem being solved.
- The behavior change.
- Test evidence.
- Any new AWS permissions or resources.
- Any new third-party dependency and its license.
- Confirmation that fixtures are synthetic.

By contributing, you agree that your contributions are licensed under MIT-0.
