# Releases

Releases are automated with [semantic-release](https://semantic-release.gitbook.io/).
Every push to `main` runs `publish.yml`: it reruns CI (including installed-artifact
smoke tests), then semantic-release reads Conventional Commit messages since the
last `v*` tag and picks the version:

- `fix:` (and `perf:`) gives a patch release.
- `feat:` gives a minor release.
- `feat!:` or a `BREAKING CHANGE:` footer gives a major release.
- `chore:`, `docs:`, `ci:`, `test:`, `refactor:` and `build:` give no release.

PRs are squash-merged, so the PR title is the release commit and must be a
Conventional Commit. semantic-release then publishes to npm (`latest`) with
provenance, pushes the `v<version>` tag and creates the GitHub release with
generated notes.

The release job runs in the protected GitHub environment `release` (main only) and
uses GitHub OIDC on Node 24 with npm 11.21.1; no npm token is stored in GitHub.

## Initial npm setup

`@zotoio/botz-model-analysis-cli` is not on npm yet. Trusted publishing requires
the package to exist and a trusted publisher entry pointing at this repository.

1. **Bootstrap publish (Andrew, scope owner):** From a machine signed in to npm as
   a `zotoio` owner, after CI has produced a tested tarball (`pnpm pack`), publish
   once without a classic token in CI:

   ```bash
   pnpm pack --pack-destination .artifacts
   npm publish .artifacts/*.tgz --access public --provenance=false
   ```

   Use `--provenance=false` only for this manual bootstrap; GitHub Actions releases
   set provenance via OIDC.

2. **Configure trusted publishing:**

   ```bash
   npm trust github @zotoio/botz-model-analysis-cli \
     --repo zotoio/botz-model-analysis-cli \
     --file publish.yml \
     --env release \
     --allow-publish \
     --yes
   ```

   npm requires 2FA on the publishing account. Verify with `npm trust list @zotoio/botz-model-analysis-cli`.

3. **Smoke the OIDC link (optional):** On `main`, run the **Publish CLI** workflow
   manually with **diagnose** enabled. It exchanges the GitHub OIDC token with npm
   without publishing.

After trusted publishing is configured, merges to `main` with releasable Conventional
Commits publish automatically.