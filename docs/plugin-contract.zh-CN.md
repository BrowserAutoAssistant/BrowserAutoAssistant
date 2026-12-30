# 外置插件开发

[English](./plugin-contract.md) | 简体中文 | [返回 README](../README.zh-CN.md)

## 独立插件仓库开发（推荐）

开发独立业务插件时，推荐直接基于官方模板仓库 [BrowserAutoAssistant/baa-plugin-template](https://github.com/BrowserAutoAssistant/baa-plugin-template) 创建项目。模板直接通过 [GitHub Releases](https://github.com/BrowserAutoAssistant/BrowserAutoAssistant/releases) 分发的 `.tgz` 包安装 `@browser-auto-assistant/sdk`、`core`、`desktop` 与 `cli`（无需依赖 npm 仓库）：运行 `pnpm dev` 即可一起编译插件并直接启动本地桌面应用窗口，运行 `pnpm build:win` / `build:mac` / `build:linux` 可直接打包自有品牌的独立桌面安装包。

## 在主仓内跑通最小示例

在仓库根目录运行以下命令，构建、校验并加载[最小插件](../examples/minimal-plugin/src/index.ts)。

```bash
pnpm install
pnpm --filter @baa-example/minimal-plugin build:plugin
pnpm validate:plugin examples/minimal-plugin/dist-plugin
BAA_PROJECT_DIR=examples/minimal-plugin/dist-plugin pnpm dev:shell
```

在桌面壳启动或连接浏览器，把「填写问候语」加入队列，填写任意文本并启动队列。任务会打开内嵌的 HTML，识别输入框并填入文本。输入框内容和任务日志可以用来确认结果，示例全程可离线运行。

## 插件入口

业务代码从 `@browser-auto-assistant/sdk` 导入 `defineProjectPlugin`、`definePipeline`、`Actions`、`Recognizers` 以及插件编写所需的类型。入口用命名导出 `projectPlugin`，给它一个可用作配置目录名的稳定 `id`，例如 `minimal-plugin`。项目配置按归一化后的 ID 隔离，同一宿主中的插件应使用不同的 ID。修改显示名称可用 `name`。通常用 `pipelines` 提供节点图，需要延迟组装时可用同步的 `loadPipeline`。

`interface.json` 定义任务、选项和预设。可以用 `import` 从 `tasks/` 加载分片。每个任务的 `entry` 必须对应合并后的 Pipeline 节点。只运行 Pipeline 的插件可以省略 `interface.json`。

## 构建和版本

| 字段                                    | 约定                                                                                                 |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `project.json` 的 `apiVersion`          | 构建生成。与宿主支持的插件契约版本以及插件对象中的 `apiVersion` 一致。插件契约有破坏性变更时才递增。 |
| `project.json` 的 `sdkVersion`          | 构建写入所用 SDK 的包版本，用于诊断。                                                                |
| `interface.json` 的 `interface_version` | 任务配置使用 PI V2，值为 `2`。                                                                       |

构建会校验准备交付的产物，通过后才替换 `dist-plugin`。也可以把插件目录复制到仓库外，再运行 `pnpm validate:plugin <目录>`。两个入口都要求发布清单包含 `entry` 和版本字段，并使用桌面壳的项目校验逻辑。任务引用不存在的入口时，错误会列出配置文件、任务和节点。旧版插件缺少 `apiVersion` 时，桌面壳会记录迁移提示，重新构建即可生成版本字段。

校验会加载并执行插件入口，桌面壳也会在主进程加载该入口。请对可信源码调用这些命令。

## 任务运行行为

- `next` 按声明顺序轮询识别，优先进入首个命中的候选节点。节点异常或等待 `next` 超时可以进入 `onError` 分支。
- `ctx.stopTask()` 提前正常完成当前任务，`ctx.failTask(reason)` 以业务失败结束当前任务。这两个调用都会立即退出当前回调，跳过 `onError`。任务最终失败时，队列将后续任务标记为跳过。
- `ctx.pauseForManual(reason)` 等待用户恢复。插件自行实现的长等待应响应 `ctx.signal`，使停止操作能尽快退出。
- `session` 随浏览器会话共享，浏览器断开时重置。`queue` 只在本次队列执行期间共享，`state` 只在当前任务内共享，`nodeState` 在当前任务内按节点隔离。
