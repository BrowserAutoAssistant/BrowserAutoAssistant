# @browser-auto-assistant/core

Pure Node.js browser automation and workflow runtime engine for [BrowserAutoAssistant (BAA)](https://github.com/BrowserAutoAssistant/BrowserAutoAssistant) (zero Electron dependencies).

## Installation

Distributed as a `.tgz` tarball on [GitHub Releases](https://github.com/BrowserAutoAssistant/BrowserAutoAssistant/releases). See [BrowserAutoAssistant/baa-plugin-template](https://github.com/BrowserAutoAssistant/baa-plugin-template) for a ready-to-use `package.json` and `pnpm-workspace.yaml` configuration.

## Entry Points

- `@browser-auto-assistant/core` — Full runtime engine (`BrowserController`, `WorkflowManager`, PI V2 loader, logger, ZIP utilities)
- `@browser-auto-assistant/core/testing` — Controlled testing utilities for business plugin unit and integration tests
- `@browser-auto-assistant/core/interface` — Project Interface V2 (`interface.json`) loader
- `@browser-auto-assistant/core/project-loader` — External plugin manifest & module loader/validator
