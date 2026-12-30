# @browser-auto-assistant/cli

Official CLI (`baa`) for building, validating, and developing external [BrowserAutoAssistant (BAA)](https://github.com/BrowserAutoAssistant/BrowserAutoAssistant) plugins.

## Installation

```bash
pnpm add -D @browser-auto-assistant/cli
```

## Commands

```bash
# Build and validate a plugin into ./dist-plugin
baa build [projectDir] [--out <dir>] [--no-validate]

# Validate an existing plugin output directory
baa validate [pluginDir]

# Build, optionally watch for changes, and launch BAA-Shell with --project-dir
baa dev [projectDir] [--shell <path-to-baa-shell>] [--out <dir>] [--watch]
```

You can set `BAA_SHELL_PATH` to avoid passing `--shell` on every `baa dev` invocation. Download prebuilt `BAA-Shell` binaries from [GitHub Releases](https://github.com/BrowserAutoAssistant/BrowserAutoAssistant/releases).
