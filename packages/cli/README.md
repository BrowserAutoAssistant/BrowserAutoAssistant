# @browser-auto-assistant/cli

Official CLI (`baa`) for developing, building, validating, and packaging [BrowserAutoAssistant (BAA)](https://github.com/BrowserAutoAssistant/BrowserAutoAssistant) plugins.

## Installation

Distributed as a `.tgz` tarball on [GitHub Releases](https://github.com/BrowserAutoAssistant/BrowserAutoAssistant/releases). See [BrowserAutoAssistant/baa-plugin-template](https://github.com/BrowserAutoAssistant/baa-plugin-template) for a preconfigured project setup.

## Commands

```bash
# Build plugin and launch the local Electron desktop app window
baa dev [projectDir] [--watch] [--out <dir>]

# Build and validate a standalone external plugin package (./dist-plugin)
baa build [projectDir] [--out <dir>] [--no-validate]

# Validate an existing plugin output directory
baa validate [pluginDir]

# Package your plugin + desktop shell into a standalone desktop app
baa package [projectDir] --dir
baa package [projectDir] --win   # or --mac / --linux
```
