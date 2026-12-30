# External Plugin Development

English | [简体中文](./plugin-contract.zh-CN.md) | [Back to README](../README.md)

## Standalone Plugin Repositories (Recommended)

For independent business plugins, create a repository from the official template [BrowserAutoAssistant/baa-plugin-template](https://github.com/BrowserAutoAssistant/baa-plugin-template). The template consumes `@browser-auto-assistant/sdk`, `core`, `desktop`, and `cli` directly from [GitHub Releases](https://github.com/BrowserAutoAssistant/BrowserAutoAssistant/releases) tarballs (no npm registry required), so you can run `pnpm dev` to compile and launch the desktop window locally or `pnpm build:win` / `build:mac` / `build:linux` to package a standalone desktop app directly.

## Running the Minimal Example (Inside This Monorepo)

Run the following commands from the repository root to build, validate, and load the [minimal plugin](../examples/minimal-plugin/src/index.ts):

```bash
pnpm install
pnpm --filter @baa-example/minimal-plugin build:plugin
pnpm validate:plugin examples/minimal-plugin/dist-plugin
BAA_PROJECT_DIR=examples/minimal-plugin/dist-plugin pnpm dev:shell
```

In the desktop shell, launch or connect to a browser, add the greeting task ("填写问候语") to the queue, enter any text, and start the queue. The task opens an embedded HTML page, recognizes the input field, and fills in the text. You can verify the result from both the input value and the task logs; the example runs completely offline.

## Plugin Entry Point

Business code imports `defineProjectPlugin`, `definePipeline`, `Actions`, `Recognizers`, and related authoring types from `@browser-auto-assistant/sdk`. Export your plugin as a named export `projectPlugin` with a stable `id` suitable for a configuration directory name (for example, `minimal-plugin`). Project configurations are isolated by normalized ID, so plugins running in the same host should use distinct IDs. Use `name` to customize the display title. Provide node graphs via `pipelines`, or use a synchronous `loadPipeline` factory when deferred assembly is needed.

`interface.json` defines tasks, options, and presets, and can load fragments from `tasks/` via `import`. Every task's `entry` must correspond to a node in the merged Pipeline. Pipeline-only plugins may omit `interface.json`.

## Build and Versioning

| Field                                   | Convention                                                                                                                                                          |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apiVersion` in `project.json`          | Generated at build time. Matches the plugin contract version supported by the host and `apiVersion` on the plugin object. Bumped only on breaking contract changes. |
| `sdkVersion` in `project.json`          | Package version of `@browser-auto-assistant/sdk` used at build time, recorded for diagnostics.                                                                      |
| `interface_version` in `interface.json` | Task configuration uses PI V2 with value `2`.                                                                                                                       |

The build validates the staged artifact before replacing `dist-plugin`. You can also copy the plugin directory outside the repository and run `pnpm validate:plugin <dir>`. Both entry points require the release manifest to contain `entry` and version fields, and run the desktop shell's project validation logic. If a task references a missing entry node, the error lists the config file, task, and node ID. When a legacy plugin lacks `apiVersion`, the desktop shell logs a migration notice; rebuilding the plugin generates the version fields.

Validation loads and executes the plugin entry point, and the desktop shell also loads it in the Electron main process. Only run these commands on trusted source code.

## Task Execution Behavior

- `next` polls candidate nodes in declaration order and enters the first matched node. Node errors or `next` timeouts can branch into `onError`.
- `ctx.stopTask()` finishes the current task early as completed, while `ctx.failTask(reason)` terminates the current task as a business failure. Both exit the current callback immediately and skip `onError`. When a task ends in failure, the queue marks subsequent tasks as skipped.
- `ctx.pauseForManual(reason)` waits for the user to resume. Long custom waits implemented by a plugin should listen to `ctx.signal` so stop requests exit promptly.
- `session` is shared across the browser session and resets when the browser disconnects. `queue` is shared only during the current queue run, `state` is shared within the current task, and `nodeState` is isolated per node within the current task.
