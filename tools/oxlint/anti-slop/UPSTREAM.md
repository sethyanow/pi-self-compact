# Vendored anti-slop

Source: a fork of [dmmulroy/anti-slop](https://github.com/dmmulroy/anti-slop), commit `13909c9e07590f5a85d93c62712259fe14a883f7`.

Copied from `skills/install-anti-slop/assets/anti-slop/` by the skill's `scripts/install.mjs`. The copied files match upstream tree `54b50f11bed7f52ca1948f8802f4df591644762f` at that commit.

The plugin is MIT-licensed. `LICENSE` is the upstream license, retained verbatim. Keep it with every copy.

`tools/oxlint/anti-slop/index.ts` is the generic plugin, registered in `.oxlintrc.json` as `anti-slop`.

`tools/oxlint/anti-slop/effect/index.ts` is the Effect plugin. It is not registered, because no package depends on `effect`.

`tools/oxlint/anti-slop/vendor/eslint-stylistic/UPSTREAM.md` records the provenance of the vendored ESLint Stylistic rule.

## Local deviations

None.
