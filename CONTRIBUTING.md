# Contributing to GraphQL Mesh

Thanks for your interest in GraphQL Mesh! Issues, pull requests, documentation fixes, and examples
are all welcome. This guide explains how to get a change from idea to merged pull request.

By participating in this project you agree to abide by our
[Code of Conduct](https://github.com/ardatan/graphql-mesh/blob/master/CODE_OF_CONDUCT.md).

## Before you start

- For questions and ideas, start a
  [discussion](https://github.com/ardatan/graphql-mesh/discussions/new).
- For bugs and feature requests, open an [issue](https://github.com/ardatan/graphql-mesh/issues)
  first so the approach can be agreed on before you spend time on code.
- Pull requests that were not discussed beforehand may be closed. This is to keep review effort
  focused on changes that fit the project.
- Look for issues labeled `good first issue` if you are new to the codebase.

## Development setup

Requirements:

- Node.js, matching the version in [`.node-version`](./.node-version)
- Yarn 4 (this repository is a Yarn workspaces monorepo; the version is pinned in `package.json`)

```bash
git clone https://github.com/ardatan/graphql-mesh.git
cd graphql-mesh
yarn install
```

## Repository layout

- `packages/`: the packages published from this repository (compose, transports, loaders, fusion,
  and legacy packages)
- `examples/`: runnable examples
- `e2e/`: end-to-end tests
- `website/`: the documentation site at [graphql-mesh.dev](https://graphql-mesh.dev)

## Useful scripts

Run these from the repository root before you open a pull request:

| Command                 | What it does                                   |
| ----------------------- | ---------------------------------------------- |
| `yarn test`             | Runs the unit test suite with Jest             |
| `yarn test:integration` | Runs the integration tests                     |
| `yarn lint`             | Runs ESLint across package sources             |
| `yarn typecheck`        | Type-checks the repository with `tsc`          |
| `yarn prettier:check`   | Checks formatting (use `yarn prettier` to fix) |
| `yarn build`            | Builds the publishable packages                |

Pre-commit hooks run ESLint and Prettier on staged files through `lint-staged`.

## Making a change

1. Create a branch from `master`.
2. Make your change and add or update tests for it.
3. Update the documentation in `website/` or the package README when behavior changes.
4. If your change affects a published package, add a changeset:

   ```bash
   yarn changeset
   ```

   Pick the affected package and the bump type (`patch`, `minor`, or `major`), then describe the
   change in one or two sentences. Changesets are used to generate the changelog and release
   versions.

5. Run the checks listed above.
6. Open a pull request and fill in the pull request template.

## Commit messages

Keep commit messages short and in the imperative mood. Prefix them with the area when it helps, for
example `website: update the serve page` or `compose: accept an optional routing URL`.

## Pull requests

- Keep each pull request focused on one change.
- Link the related issue in the description.
- Describe how you tested the change.
- Expect review feedback and be open to changing your approach.

## Reporting security issues

Please do not open a public issue for security vulnerabilities. Contact the maintainer,
[@ardatan](https://github.com/ardatan), directly on GitHub so the problem can be fixed before it is
disclosed.

## License

GraphQL Mesh is released under the [MIT License](./LICENSE). By contributing, you agree that your
contributions are licensed under the same license.
