# @browser-auto-assistant/sdk

Pure authoring SDK and contracts for [BrowserAutoAssistant (BAA)](https://github.com/BrowserAutoAssistant/BrowserAutoAssistant) plugins (zero Electron dependencies).

## Installation

Packages are distributed as `.tgz` tarballs on [GitHub Releases](https://github.com/BrowserAutoAssistant/BrowserAutoAssistant/releases). The recommended setup is to start from [BrowserAutoAssistant/baa-plugin-template](https://github.com/BrowserAutoAssistant/baa-plugin-template), or reference the pinned release tarball directly in `package.json`:

```json
{
  "dependencies": {
    "@browser-auto-assistant/sdk": "https://github.com/BrowserAutoAssistant/BrowserAutoAssistant/releases/download/v0.1.0/browser-auto-assistant-sdk-0.1.0.tgz"
  }
}
```

## Usage

```ts
import {
  Actions,
  Recognizers,
  definePipeline,
  defineProjectPlugin
} from '@browser-auto-assistant/sdk'

const pipeline = definePipeline({
  open: {
    action: Actions.navigate('https://example.com'),
    next: ['ready']
  },
  ready: {
    recognize: Recognizers.selectorVisible('h1'),
    action: async (ctx) => {
      ctx.log('info', 'Page ready')
    }
  }
})

export const projectPlugin = defineProjectPlugin({
  id: 'my-plugin',
  name: 'My Plugin',
  pipelines: [pipeline]
})
```

See the [External Plugin Guide](https://github.com/BrowserAutoAssistant/BrowserAutoAssistant/blob/master/docs/plugin-contract.md) and the [plugin template](https://github.com/BrowserAutoAssistant/baa-plugin-template) for complete examples.
