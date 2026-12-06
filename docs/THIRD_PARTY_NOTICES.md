# Third-party notices

`typescript@6.0.2` (Apache-2.0) is installed as a dev-only compiler; its emitted JS is packaged, the compiler itself is not. Before adopting any upstream file or package, record repository URL, exact version/commit, source path, license, local modifications, bundled output and required copyright notice here. Do not copy GPL/AGPL code merely because it was used as a functional reference.

Guest Wallet pilots real TDesign Mini Program `tag` from https://github.com/Tencent/tdesign-miniprogram, version `1.18.0` (MIT; npm tarball SHA-1 `72b081749956c680fdbc5da1c0dc1f8e45fcef2d`, git tag commit `24eb55925d6a6b547f3f11fc33f84d617a827c32`). Physically copied `tag/`, its minimal `common/` import closure and `LICENSE` into `apps/guest/miniprogram/tdesign/`. All JS remains byte-identical to donor; adapted only `tag/tag.json` and `tag/tag.wxml` to omit the unused close icon and remote icon font. Original MIT notice included at `apps/guest/miniprogram/tdesign/LICENSE`.

Runtime helper `tslib@2.8.1` from https://github.com/microsoft/tslib (0BSD; npm SHA-1 `612efe4ed235d567e8aba5f2a5fab70280ade83f`) is copied as `apps/guest/miniprogram/miniprogram_npm/tslib/index.js`; 0BSD notice at `LICENSE.txt` alongside it. These two files are explicitly tracked despite the inherited `miniprogram_npm/` ignore rule. Do not run WeChat's “Build npm” without checking that it preserves this vendored helper. No Starter Retail code was copied: its metadata says ISC while LICENSE says MIT, and its cards pull additional assets/dependencies. No cloud/DevTools runtime verification yet.

The inherited `wx-server-sdk` package versions and other historical licenses are not audited here; no license-clearance claim is made.
