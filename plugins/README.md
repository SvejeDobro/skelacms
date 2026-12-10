# Plugins

Tier 2 plugins that are developed together with the core live here, one folder per plugin. The first one will be the shop.

A plugin is a workspace package. It may depend on `@skelacms/core`, `@skelacms/sdk` and `@skelacms/admin`, and on nothing else in this repository. The boundary rules in `.dependency-cruiser.cjs` enforce that.
