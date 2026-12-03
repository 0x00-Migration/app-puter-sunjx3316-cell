# Puter for Dopame OS

This repository builds the Puter GUI, filesystem, account services, SQLite database and local S3-compatible storage from [HeyPuter/puter](https://github.com/HeyPuter/puter/tree/47a7ccf10d7537eb0d79c0a21af04a7831d03ddb). The upstream submodule and bundled upstream software use AGPL-3.0. The desktop adaptation and local editor are also distributed under AGPL-3.0. The migration uses OpenAI Codex.

The desktop edition adds a local UTF-8 text editor to the original Files open-with registry. It uses Puter's file-scoped read and write signatures and checks the last loaded content version before saving. Its default database stores accounts and files in the app's private data directory. The Linux packaging target is x86-64 and includes Node.js 24, the upstream runtime dependencies and the local editor assets.

Build commands and pinned installer digests are in the Check and build workflow. The standalone development launcher is `node .puter-stage/preview/desktop/runtime/main.cjs` after building the upstream checkout and running `node tools/stage.mjs --preview`. The test instance is available at `http://puter.localhost:4195`.
