import {
  Actions,
  Recognizers,
  definePipeline,
  defineProjectPlugin
} from '@browser-auto-assistant/sdk'

const pageUrl =
  'data:text/html;charset=utf-8,' +
  encodeURIComponent('<title>插件示例</title><label>问候语 <input id="greeting"></label>')
const pipeline = definePipeline({
  open_demo: {
    action: Actions.navigate(pageUrl),
    next: ['fill_greeting']
  },
  fill_greeting: {
    recognize: Recognizers.selectorVisible('#greeting'),
    action: async (ctx, match) => {
      const message = String(ctx.params.message ?? '你好')
      await Actions.fill('#greeting', message)(ctx, match)
      ctx.log('info', `已填写问候语：${message}`)
    }
  }
})

export const projectPlugin = defineProjectPlugin({
  id: 'minimal-plugin',
  name: '最小插件示例',
  pipelines: [pipeline]
})
