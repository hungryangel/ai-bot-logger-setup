# Static HTML reader

The standard parser is bundled so a checkout and the skill ZIP both work offline with Node alone. No target page scripts run. The generated file uses [parse5 8.1.1](https://github.com/inikulin/parse5) ([MIT](parse5.LICENSE)) and [entities 9.0.0](https://github.com/fb55/entities) ([BSD-2-Clause](entities.LICENSE)). Their notices apply to those portions. esbuild is a build tool only.

To reproduce from the project root:

```sh
npm install --prefix .tmp/tools-v1 --ignore-scripts --no-audit --no-fund --save-exact parse5@8.1.1 entities@9.0.0 esbuild@0.28.2
node scripts/vendor/rebuild.mjs
git diff --exit-code -- scripts/vendor
```
