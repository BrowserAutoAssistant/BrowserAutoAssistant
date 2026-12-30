# BrowserAutoAssistant (BAA)

[English](./README.md) | 简体中文

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Electron](https://img.shields.io/badge/Runtime-Electron-47848F.svg)](https://www.electronjs.org/)
[![Playwright](https://img.shields.io/badge/Automation-Playwright-2EAD33.svg)](https://playwright.dev/)
[![Inspired by MaaFramework](https://img.shields.io/badge/Inspired%20by-MaaFramework-orange.svg)](https://github.com/MaaXYZ/MaaFramework)

**BrowserAutoAssistant**（简称 **BAA**）是一个基于 TypeScript、React 和 Vite 8 构建的浏览器自动化桌面应用框架与业务项目 Monorepo。

本项目的设计与实现借鉴了 [MaaFramework](https://github.com/MaaXYZ/MaaFramework)（声明式 Pipeline 节点图、Project Interface V2 任务配置、`focus` 生命周期消息、DOM 稳定等待与 `pipeline_override` 等），运行时依赖 [Electron](https://www.electronjs.org/) 与 [Playwright](https://playwright.dev/)（基于 `playwright-core` 的 CDP 浏览器控制）。

- **GitHub 组织**：<https://github.com/BrowserAutoAssistant>
- **框架主仓库**：<https://github.com/BrowserAutoAssistant/BrowserAutoAssistant>
- **独立插件模板**：<https://github.com/BrowserAutoAssistant/baa-plugin-template>
- **插件开发**：开发外置插件可从[插件开发指南与最小示例](./docs/plugin-contract.zh-CN.md)开始

## 核心特性

- **借鉴 MaaFramework 的 Pipeline 引擎**：以声明式节点图编排浏览器自动化流程，支持 `recognize`、`action`、`next` 顺序轮询、`onError` 异常兜底、DOM 稳定等待（`preWaitFreezes` / `postWaitFreezes`）与 `focus` 生命周期提示。
- **Project Interface V2（`interface.json`）**：声明式定义任务、选项、级联子选项、预设与 `pipeline_override`，由通用桌面界面自动渲染任务队列与参数表单。
- **Electron + Playwright 运行时**：通过 `playwright-core` 经 CDP 连接或拉起本地浏览器，结合通用 Electron 桌面壳提供浏览器探测、标签页切换、人工介入暂停/恢复与日志导出等能力。
- **严格分层解耦与双模交付**：在 `@browser-auto-assistant/sdk`、`@browser-auto-assistant/core`、`@browser-auto-assistant/desktop` 与 `projects/*` 之间强制守护依赖边界，同时支持单业务独立安装包与免重编热切换的外置插件包。

## 开发环境

- Node.js 22.12 或更高版本
- pnpm 10 或更高版本

## 快速开始与常用命令

```bash
git clone https://github.com/BrowserAutoAssistant/BrowserAutoAssistant.git
cd BrowserAutoAssistant
pnpm install

# 开发调试
pnpm dev                     # 启动默认业务项目（BAA_PROJECT 指定；projects/ 下仅有一个项目时自动选中）
pnpm dev:shell               # 启动零业务的通用桌面壳（可叠加 BAA_PROJECT_DIR=<外置目录>）

# 静态检查与测试
pnpm typecheck               # 按包独立执行全部 TypeScript 类型检查（自动发现 projects/* 下的全部业务项目）
pnpm lint                    # ESLint 校验（含跨包依赖边界守护）
pnpm test                    # 运行全部测试
pnpm test:framework          # 仅运行框架包（packages/*）单元测试
pnpm test:business           # 仅运行业务项目（projects/*）测试

# 构建与交付
pnpm build:packages          # 构建用于 GitHub Releases 分发的框架包（sdk / core / cli / desktop）
pnpm build                   # 构建默认业务项目（projects/<name>/out）
pnpm build:shell             # 构建零业务的通用桌面壳（packages/desktop/out）
pnpm build:shell:unpack      # 打包未封装通用桌面壳（packages/desktop/dist）
pnpm build:shell:win / build:shell:mac / build:shell:linux
pnpm build:plugin            # 编译外置业务插件包（projects/<name>/dist-plugin）
pnpm validate:plugin <目录>  # 校验已构建的外置插件包
pnpm build:unpack            # 生成未封装独立桌面应用（projects/<name>/dist/linux-unpacked）
pnpm build:win / build:mac / build:linux
```

新增业务项目只需在 `projects/<name>/` 下创建包（`package.json`、`tsconfig.json`、`src/index.ts`），根目录脚本与类型检查会自动发现，无需修改根目录配置；存在多个项目时通过 `BAA_PROJECT=<name>` 或 `pnpm --filter @baa-project/<name> <script>` 选择目标项目。

如果 Electron 二进制下载较慢，可在首次安装前指定镜像：

```bash
ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ pnpm install
```

## Monorepo 目录结构与解耦边界

```text
packages/
├── sdk/                @browser-auto-assistant/sdk — 纯契约与业务开发 SDK（零 Electron 依赖、零框架内部反向依赖）
│   ├── src/types/      PI V2 配置、Workflow 节点图、ProjectPlugin 与外置清单类型
│   ├── src/helpers/    Actions / Recognizers / definePipeline / PauseGate / Pipeline 合并校验
│   └── src/utils/      浏览器安全的文件后缀校验工具
├── core/               @browser-auto-assistant/core — 纯 Node.js 自动化引擎（零 Electron 依赖）
│   ├── src/browser/    BrowserController（CDP 连接与标签页控制）与纯 OS 浏览器探测
│   ├── src/workflow/   WorkflowManager 状态机、PI V2 加载器、选项解析与配置持久化
│   ├── src/project-loader.ts  外置插件清单与模块加载校验器
│   └── src/            BackendLogger 与 ZIP 归档工具
├── cli/                @browser-auto-assistant/cli — 独立插件构建 / 校验 / 调试 CLI（`baa`）
└── desktop/            @browser-auto-assistant/desktop — 通用 Electron 桌面壳（零业务代码、零业务依赖）
    ├── src/main/       bootstrap、运行期外置项目加载器（project-loader）、IPC 注册、文件对话框
    ├── src/preload/    受限预加载桥接脚本
    ├── src/renderer/   由 interface.json 与 AppMeta 驱动的通用 React 界面
    └── src/shared/     IPC 通道与渲染进程契约

examples/
└── minimal-plugin/     @baa-example/minimal-plugin — 可离线运行的最小外置插件示例

projects/
└── <name>/             自行添加的业务项目包
    ├── package.json    仅依赖 @browser-auto-assistant/sdk 与业务自身第三方库
    ├── electron-builder.yml  项目级品牌与打包配置
    ├── build/          安装器图标与平台构建资源
    ├── assets/         应用运行期窗口图标
    ├── interface.json  PI V2 任务接口
    ├── tasks/          PI V2 任务配置分片
    ├── src/            插件入口（index.ts）、pipelines/ 与 custom/ 业务实现
    └── tests/          业务单测与集成测试

scripts/
├── project-cli.mjs     统一的开发 / 构建 / 外置插件编译 / 独立安装包打包编排脚本
└── run-with-electron-mirror.mjs
```

### 强依赖边界（由 pnpm workspace + ESLint 强制守护）

- `@browser-auto-assistant/sdk`：最底层纯契约包，零 Electron 依赖，禁止引用 `core`、`desktop` 或任何业务项目。
- `@browser-auto-assistant/core`：纯 Node.js 引擎，仅依赖 `@browser-auto-assistant/sdk` 与 `playwright-core`，禁止引用 `electron`、`desktop` 或任何业务项目；`workflow` 子模块禁止依赖 `BrowserController` 具体实现。
- `@browser-auto-assistant/desktop`：通用桌面壳，禁止直接引用 `projects/*`；通过构建期虚拟模块 `virtual:baa-bundled-project` 与运行期 `project-loader` 接入业务项目。
- `projects/*/src`：业务源码仅允许从 `@browser-auto-assistant/sdk` 导入框架能力，禁止引用 `@browser-auto-assistant/core`、`@browser-auto-assistant/desktop` 或 `electron`。
- `projects/*/tests`：业务测试仅允许使用 `@browser-auto-assistant/sdk` 与受控测试入口 `@browser-auto-assistant/core/testing`。

## 双模交付与运行

1. **一业务一独立安装包（默认）**
   - 执行 `pnpm build:unpack`（或 `pnpm --filter @baa-project/<name> build:unpack`），将框架壳、目标业务代码、`interface.json`、`tasks/` 与仅属于该项目的运行期依赖打包成独立桌面应用。
2. **运行时外置项目目录（免重编框架热切换）**
   - 先编译业务插件包：`pnpm build:plugin`（输出至 `projects/<name>/dist-plugin/`，内含 `plugin.mjs`、`interface.json`、`tasks/`、`project.json`、可选的 `icon.png` 及独立 `node_modules/`）。
   - 启动通用壳时通过 CLI 参数（`--project-dir`）或环境变量指向该目录：
     ```bash
     BAA_PROJECT_DIR=/path/to/dist-plugin pnpm dev:shell
     ```
   - 出于安全边界考虑，单业务独立安装包默认禁用运行期外部项目覆盖（防止通过环境变量或启动参数注入外部代码）；如需让某次打包产物同时支持 `--project-dir` / `BAA_PROJECT_DIR`，可在构建时显式开启：
     ```bash
     BAA_ALLOW_EXTERNAL_PROJECT=1 pnpm build:unpack
     ```
   - 外置项目的用户任务队列配置自动隔离存放在 `userData/projects/<id>/workflow-config.json`，不会覆盖默认应用的配置。

## 致谢

- [MaaFramework](https://github.com/MaaXYZ/MaaFramework) — 为本项目的声明式 Pipeline 节点图与 Project Interface V2 设计提供了核心灵感。
- [Electron](https://www.electronjs.org/) — 跨平台桌面应用运行时。
- [Playwright](https://playwright.dev/) — 基于 CDP 的可靠浏览器自动化能力（`playwright-core`）。

## 开源协议

本项目采用 [MIT License](./LICENSE) 开源协议。
