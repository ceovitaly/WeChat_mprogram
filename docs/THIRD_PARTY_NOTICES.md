# Third-party notices

No third-party source code has been copied into Beta 5 beyond the inherited Alpha code and its existing dependencies. The research-only entries in `OPEN_SOURCE_CATALOG.md` are **not** bundled. `typescript@6.0.2` (Apache-2.0) is installed as a dev-only compiler; its emitted JS is packaged, the compiler itself is not. Before adopting any upstream file or package, record repository URL, exact version/commit, source path, license, local modifications, bundled output and required copyright notice here. Do not copy GPL/AGPL code merely because it was used as a functional reference.

TDesign Mini Program `1.18.0` was checked as a candidate (MIT; npm tarball SHA-1 `72b081749956c680fdbc5da1c0dc1f8e45fcef2d`). Not installed or copied. Its ESM/tslib/dayjs and icon-font runtime dependencies require a reviewed Mini Program npm-build integration before actual component use; matching `--td-*` token names alone is not TDesign source reuse.

The inherited `wx-server-sdk` package versions and other historical licenses are not audited here; no license-clearance claim is made.
