# BrowserAutoAssistant (BAA)

English | [简体中文](./README.zh-CN.md)

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Electron](https://img.shields.io/badge/Runtime-Electron-47848F.svg)](https://www.electronjs.org/)
[![Playwright](https://img.shields.io/badge/Automation-Playwright-2EAD33.svg)](https://playwright.dev/)
[![Inspired by MaaFramework](https://img.shields.io/badge/Inspired%20by-MaaFramework-orange.svg)](https://github.com/MaaXYZ/MaaFramework)

**BrowserAutoAssistant** (**BAA**) is a browser automation desktop application framework and business projects monorepo built with TypeScript, React, and Vite 8.

Its workflow and task interface design is inspired by [MaaFramework](https://github.com/MaaXYZ/MaaFramework) (declarative Pipeline node graphs, Project Interface V2 task configuration, `focus` lifecycle notifications, DOM stability waits, and `pipeline_override`), while its runtime is powered by [Electron](https://www.electronjs.org/) and [Playwright](https://playwright.dev/) (`playwright-core` over CDP).

- **Organization**: <https://github.com/BrowserAutoAssistant>
- **Framework Repository**: <https://github.com/BrowserAutoAssistant/BrowserAutoAssistant>
- **Plugin Template**: <https://github.com/BrowserAutoAssistant/baa-plugin-template>
- **Plugin Development**: Start with the [External Plugin Guide & Minimal Example](./docs/plugin-contract.md)

## Features

- **MaaFramework-inspired Pipeline Engine**: Build browser workflows as declarative node graphs with `recognize`, `action`, `next` candidate polling, `onError` fallbacks, DOM freeze waiting (`preWaitFreezes` / `postWaitFreezes`), and `focus` lifecycle messages.
- **Project Interface V2 (`interface.json`)**: Define tasks, options, cascading sub-options, presets, and `pipeline_override` rules declaratively so the generic desktop UI renders task queues and option forms automatically.
- **Playwright + Electron Runtime**: Connects to or launches desktop browsers over CDP via `playwright-core`, wrapped in a reusable Electron desktop shell with browser detection, tab switching, manual pause/resume, and log export.
- **Strict Layer Decoupling & Dual Delivery**: Enforced boundaries across `@browser-auto-assistant/sdk`, `@browser-auto-assistant/core`, `@browser-auto-assistant/desktop`, and `projects/*`, supporting both standalone single-project installers and hot-swappable external plugin packages.

## Prerequisites

- Node.js 22.12 or higher
- pnpm 10 or higher

## Quick Start & Common Commands

```bash
git clone https://github.com/BrowserAutoAssistant/BrowserAutoAssistant.git
cd BrowserAutoAssistant
pnpm install

# Development
pnpm dev                     # Launch the default business project (selected via BAA_PROJECT, or auto-selected if only one exists under projects/)
pnpm dev:shell               # Launch the business-free generic desktop shell (optionally with BAA_PROJECT_DIR=<external-dir>)

# Static checks & tests
pnpm typecheck               # Run TypeScript type checks per package (auto-discovers all business projects under projects/*)
pnpm lint                    # Run ESLint checks (including cross-package dependency boundary enforcement)
pnpm test                    # Run all tests
pnpm test:framework          # Run framework package (packages/*) unit tests only
pnpm test:business           # Run business project (projects/*) tests only

# Build & delivery
pnpm build:packages          # Build distributable packages (sdk / core / cli / desktop) for GitHub Releases
pnpm build                   # Build the default business project (projects/<name>/out)
pnpm build:shell             # Build the business-free generic desktop shell (packages/desktop/out)
pnpm build:shell:unpack      # Package an unpacked generic desktop shell (packages/desktop/dist)
pnpm build:shell:win / build:shell:mac / build:shell:linux
pnpm build:plugin            # Compile an external business plugin package (projects/<name>/dist-plugin)
pnpm validate:plugin <dir>   # Validate a built external plugin package
pnpm build:unpack            # Generate an unpacked standalone desktop app (projects/<name>/dist/linux-unpacked)
pnpm build:win / build:mac / build:linux
```

To add a new business project, simply create a package under `projects/<name>/` (`package.json`, `tsconfig.json`, `src/index.ts`). Root scripts and type checking automatically discover it without modifying root configuration. When multiple projects exist, select one with `BAA_PROJECT=<name>` or `pnpm --filter @baa-project/<name> <script>`.

If Electron binary downloads are slow, specify a mirror before the first install:

```bash
ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ pnpm install
```

## Monorepo Structure & Decoupling Boundaries

```text
packages/
├── sdk/                @browser-auto-assistant/sdk — Pure contracts and business authoring SDK (zero Electron or internal framework dependencies)
│   ├── src/types/      PI V2 config, Workflow node graph, ProjectPlugin, and external manifest types
│   ├── src/helpers/    Actions / Recognizers / definePipeline / PauseGate / Pipeline merge & validation
│   └── src/utils/      Browser-safe file extension validation utilities
├── core/               @browser-auto-assistant/core — Pure Node.js automation engine (zero Electron dependencies)
│   ├── src/browser/    BrowserController (CDP connection & tab control) and OS browser discovery
│   ├── src/workflow/   WorkflowManager state machine, PI V2 loader, option resolver, and config persistence
│   ├── src/project-loader.ts  External plugin manifest & module loader/validator
│   └── src/            BackendLogger and ZIP archive utilities
├── cli/                @browser-auto-assistant/cli — Standalone plugin build / validate / dev CLI (`baa`)
└── desktop/            @browser-auto-assistant/desktop — Generic Electron desktop shell (zero business code or business dependencies)
    ├── src/main/       bootstrap, runtime external project loader (project-loader), IPC registration, file dialogs
    ├── src/preload/    Restricted preload bridge script
    ├── src/renderer/   Generic React UI driven by interface.json and AppMeta
    └── src/shared/     IPC channels and renderer contracts

examples/
└── minimal-plugin/     @baa-example/minimal-plugin — Offline minimal external plugin example

projects/
└── <name>/             Custom business project packages added by you
    ├── package.json    Depends only on @browser-auto-assistant/sdk and its own third-party libraries
    ├── electron-builder.yml  Project-level branding and packaging config
    ├── build/          Installer icons and platform build resources
    ├── assets/         Runtime application window icon
    ├── interface.json  PI V2 task interface
    ├── tasks/          PI V2 task configuration fragments
    ├── src/            Plugin entry (index.ts), pipelines/, and custom/ business implementations
    └── tests/          Business unit and integration tests

scripts/
├── project-cli.mjs     Unified orchestration script for dev / build / external plugin build / standalone packaging
└── run-with-electron-mirror.mjs
```

### Strict Dependency Boundaries (Enforced by pnpm workspace + ESLint)

- `@browser-auto-assistant/sdk`: Lowest-level pure contract package with zero Electron dependencies; cannot import `core`, `desktop`, or any business project.
- `@browser-auto-assistant/core`: Pure Node.js engine depending only on `@browser-auto-assistant/sdk` and `playwright-core`; cannot import `electron`, `desktop`, or any business project. The `workflow` submodule cannot depend on the concrete `BrowserController` implementation.
- `@browser-auto-assistant/desktop`: Generic desktop shell; cannot directly import `projects/*`. Integrates business projects via the build-time virtual module `virtual:baa-bundled-project` and runtime `project-loader`.
- `projects/*/src`: Business source code may only import framework capabilities from `@browser-auto-assistant/sdk`; importing `@browser-auto-assistant/core`, `@browser-auto-assistant/desktop`, or `electron` is forbidden.
- `projects/*/tests`: Business tests may only use `@browser-auto-assistant/sdk` and the controlled testing entry `@browser-auto-assistant/core/testing`.

## Dual Delivery & Runtime Modes

1. **Standalone Installer per Business Project (Default)**
   - Run `pnpm build:unpack` (or `pnpm --filter @baa-project/<name> build:unpack`) to package the framework shell, target business code, `interface.json`, `tasks/`, and only that project's runtime dependencies into a standalone desktop app.
2. **Runtime External Project Directory (Hot-swap Without Rebuilding the Framework)**
   - Build the business plugin package first: `pnpm build:plugin` (outputs to `projects/<name>/dist-plugin/` containing `plugin.mjs`, `interface.json`, `tasks/`, `project.json`, optional `icon.png`, and isolated `node_modules/`).
   - Point the generic shell to that directory via CLI flag (`--project-dir`) or environment variable:
     ```bash
     BAA_PROJECT_DIR=/path/to/dist-plugin pnpm dev:shell
     ```
   - For security, standalone single-project builds disable runtime external project overrides by default (preventing external code injection via environment variables or CLI flags). If you explicitly want a packaged build to support `--project-dir` / `BAA_PROJECT_DIR`, enable it at build time:
     ```bash
     BAA_ALLOW_EXTERNAL_PROJECT=1 pnpm build:unpack
     ```
   - User task queue configurations for external projects are isolated automatically under `userData/projects/<id>/workflow-config.json` without overwriting the default app's configuration.

## Acknowledgements

- [MaaFramework](https://github.com/MaaXYZ/MaaFramework) — Architectural inspiration for the declarative Pipeline node graph and Project Interface V2 design.
- [Electron](https://www.electronjs.org/) — Cross-platform desktop application runtime.
- [Playwright](https://playwright.dev/) — Reliable browser automation engine over CDP (`playwright-core`).

## License

This project is open-sourced under the [MIT License](./LICENSE).
