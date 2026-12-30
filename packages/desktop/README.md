# @browser-auto-assistant/desktop

Prebuilt generic Electron desktop shell (`main` / `preload` / `renderer`) for [BrowserAutoAssistant (BAA)](https://github.com/BrowserAutoAssistant/BrowserAutoAssistant) projects.

## Usage

Install alongside `electron` and `@browser-auto-assistant/cli` in your plugin repository:

```bash
pnpm add -D @browser-auto-assistant/desktop @browser-auto-assistant/cli electron electron-builder
```

Then run directly with the BAA CLI:

```bash
# Build plugin and launch local Electron desktop window
pnpm exec baa dev

# Bundle your plugin + desktop shell into a standalone desktop app
pnpm exec baa package --dir
pnpm exec baa package --win   # or --mac / --linux
```
