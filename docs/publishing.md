# Publishing Pi extensions

Pi packages can contain extensions, skills, prompt templates, and themes. They can be installed from npm, git, or a local directory. npm publication is the route documented by Pi for gallery discovery: an npm package with the `pi-package` keyword is eligible for the gallery at <https://pi.dev/packages>. A GitHub repository alone is installable with `pi install git:…`, but the package documentation does not describe it as the gallery-discovery mechanism. Gallery eligibility is not a promise of instantaneous indexing.

## Repository model

Use one public monorepo with independently versioned packages under `packages/`. Do not import the private extension directory's git history. Copy only reviewed source into this clean repository, and keep machine-specific extensions, runtime state, credentials, user data, and local audit notes outside the public tree.

Each public package should be useful without the rest of the author's environment. It must fail closed or remain inert when optional credentials and external services are absent. A private default URL is not a portable default. A credential belongs in Pi's credential machinery, an environment variable, or a user-specific configuration file written with restrictive permissions—not in source, tests, examples, issues, or git history.

## Package manifest

Every package needs a unique npm name, an explicit version, a description, a license, the `pi-package` keyword, and a `pi` resource manifest. A minimal extension manifest is:

```json
{
  "name": "pi-example",
  "version": "1.0.0",
  "description": "A useful Pi extension.",
  "keywords": ["pi-package", "pi-extension"],
  "license": "MIT",
  "type": "module",
  "pi": {
    "extensions": ["./index.ts"]
  },
  "peerDependencies": {
    "@earendil-works/pi-coding-agent": "*",
    "typebox": "*"
  }
}
```

Pi supplies `@earendil-works/pi-ai`, `@earendil-works/pi-agent-core`, `@earendil-works/pi-coding-agent`, `@earendil-works/pi-tui`, and `typebox`. Declare the ones imported by the extension as peer dependencies with `"*"`; do not put those host-provided modules in `dependencies` or bundle them. Put other runtime libraries in `dependencies`. Use `files` or an equivalent allowlist so tests, local fixtures, and development debris do not silently enter the npm tarball.

Optional `pi.image` and `pi.video` fields provide gallery previews. `CHANGELOG.md` is read by Pi after updates when its version headings match `package.json`; use headings such as `## [1.1.0]` or `## 1.1.0 - 2026-12-06`.

## README contract

Document the purpose, exact Pi and external-service requirements, npm installation, every tool and command, all settings and their defaults, credential storage and permissions, network calls and privacy implications, failure behavior, platform limitations, tests, and uninstall/reload notes. Examples must use generic paths and reserved example hosts. Do not document a package as publicly installable before its npm release.

Tests must run without personal files or credentials. Live API tests should be separately named, opt-in, and explicit about possible cost. Fixtures must be synthetic; realistic-looking private notes are still private data.

## Local verification

From the repository root:

```bash
npm ci
npm test
npm run typecheck
npm run check
npm run pack:check
npm run smoke
```

The smoke script uses `pi --agent-dir <temporary-directory>` for both installation and execution. This tests Pi's real package discovery without reading or changing the normal agent settings. Repeat the smoke test after every dependency or manifest change. Inspect the tarball file list, not only the working tree.

This repository uses the uniform `pi-ete-` package prefix because several unprefixed names were already owned on npm. Apply it to every package rather than mixing prefixed and unprefixed releases. Before the first release, check the final npm name and add the real `repository`, `homepage`, `bugs`, and `author` fields. Keep the package name, README install command, tags, and npm releases consistent. Scoped packages install normally, for example `pi install npm:@scope/pi-example@1.0.0`.

## Release

1. Review the complete diff and run the hygiene scan, unit tests, package dry-run, and isolated installation.
2. Update the package version and changelog. Commit and tag with a package-specific tag such as `pi-example-v1.0.0`.
3. Publish the public repository and tag to GitHub. Never publish the local audit file or a private-source branch.
4. From the package directory, run `npm publish --access public`. Use an npm account with two-factor authentication; do not save npm tokens in this repository.
5. In another temporary Pi agent directory, install the exact published npm version and run its smoke command. This validates the registry artifact rather than the local directory.
6. Confirm the npm page and later check <https://pi.dev/packages>. If gallery previews are desired, add valid `pi.image` or `pi.video` metadata in a subsequent release.
7. Switch personal installation to the published package only after deciding whether the public version should replace the local development copy. Restart or reload long-lived Pi hosts deliberately.

GitHub preserves source and release history; npm preserves installable artifacts; tags connect the two. Neither replaces ordinary backups of private extensions and runtime configuration.
