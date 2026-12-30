# @browser-auto-assistant/desktop

Prebuilt generic Electron desktop shell (`main` / `preload` / `renderer`) for [BrowserAutoAssistant (BAA)](https://github.com/BrowserAutoAssistant/BrowserAutoAssistant) projects.

## Installation & Usage

Distributed as a `.tgz` tarball on [GitHub Releases](https://github.com/BrowserAutoAssistant/BrowserAutoAssistant/releases) alongside `sdk`, `core`, and `cli`. See [BrowserAutoAssistant/baa-plugin-template](https://github.com/BrowserAutoAssistant/baa-plugin-template) for the complete setup, then run with the BAA CLI:

```bash
# Build plugin and launch local Electron desktop window
pnpm exec baa dev

# Bundle your plugin + desktop shell into a standalone desktop app
pnpm exec baa package --dir
pnpm exec baa package --win   # or --mac / --linux
```
