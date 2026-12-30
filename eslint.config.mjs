import { defineConfig } from 'eslint/config'
import tseslint from '@electron-toolkit/eslint-config-ts'
import eslintConfigPrettier from '@electron-toolkit/eslint-config-prettier'
import eslintPluginReact from 'eslint-plugin-react'
import eslintPluginReactHooks from 'eslint-plugin-react-hooks'
import eslintPluginReactRefresh from 'eslint-plugin-react-refresh'

export default defineConfig(
  {
    ignores: [
      '**/node_modules',
      '**/dist',
      '**/dist-plugin',
      '**/.dist-plugin-*',
      '**/dist-stage',
      '**/out',
      '.org-staging'
    ]
  },
  tseslint.configs.recommended,
  eslintPluginReact.configs.flat.recommended,
  eslintPluginReact.configs.flat['jsx-runtime'],
  {
    settings: {
      react: {
        version: 'detect'
      }
    }
  },
  {
    files: ['**/*.{ts,tsx}'],
    plugins: {
      'react-hooks': eslintPluginReactHooks,
      'react-refresh': eslintPluginReactRefresh
    },
    rules: {
      ...eslintPluginReactHooks.configs.recommended.rules,
      ...eslintPluginReactRefresh.configs.vite.rules
    }
  },
  {
    files: ['packages/sdk/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                '@browser-auto-assistant/core',
                '@browser-auto-assistant/core/*',
                '@browser-auto-assistant/cli',
                '@browser-auto-assistant/cli/*',
                '@browser-auto-assistant/desktop',
                '@browser-auto-assistant/desktop/*',
                '@baa-project/*',
                '**/packages/core/**',
                '**/packages/cli/**',
                '**/packages/desktop/**',
                '**/projects/**'
              ],
              message:
                '@browser-auto-assistant/sdk 是最底层纯契约包，禁止依赖 core、cli、desktop 或任何业务项目。'
            },
            {
              group: ['electron'],
              message: '@browser-auto-assistant/sdk 禁止依赖 Electron。'
            }
          ]
        }
      ]
    }
  },
  {
    files: ['packages/core/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                '@browser-auto-assistant/cli',
                '@browser-auto-assistant/cli/*',
                '@browser-auto-assistant/desktop',
                '@browser-auto-assistant/desktop/*',
                '@baa-project/*',
                '**/packages/cli/**',
                '**/packages/desktop/**',
                '**/projects/**'
              ],
              message: '@browser-auto-assistant/core 禁止依赖 cli、桌面壳或任何业务项目。'
            },
            {
              group: ['electron'],
              message: '@browser-auto-assistant/core 是纯 Node.js 引擎，禁止直接依赖 Electron。'
            }
          ]
        }
      ]
    }
  },
  {
    files: ['packages/core/src/workflow/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                '@browser-auto-assistant/cli',
                '@browser-auto-assistant/cli/*',
                '@browser-auto-assistant/desktop',
                '@browser-auto-assistant/desktop/*',
                '@baa-project/*',
                '**/packages/cli/**',
                '**/packages/desktop/**',
                '**/projects/**'
              ],
              message: '@browser-auto-assistant/core 禁止依赖 cli、桌面壳或任何业务项目。'
            },
            {
              group: ['electron'],
              message: '@browser-auto-assistant/core 禁止直接依赖 Electron。'
            },
            {
              group: ['../browser', '../browser/*'],
              message:
                'workflow 引擎禁止依赖 BrowserController 具体实现，请依赖 BrowserSession / WorkflowBrowserPort 接口。'
            }
          ]
        }
      ]
    }
  },
  {
    files: ['packages/cli/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                '@browser-auto-assistant/desktop',
                '@browser-auto-assistant/desktop/*',
                '@baa-project/*',
                '**/packages/desktop/**',
                '**/projects/**'
              ],
              message: '@browser-auto-assistant/cli 禁止依赖桌面壳或任何业务项目。'
            },
            {
              group: ['electron'],
              message: '@browser-auto-assistant/cli 是纯 Node.js CLI，禁止直接依赖 Electron。'
            }
          ]
        }
      ]
    }
  },
  {
    files: ['packages/desktop/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@baa-project/*', '**/projects/**'],
              message:
                '@browser-auto-assistant/desktop 框架代码禁止直接引用业务项目，请通过 virtual:baa-bundled-project 或 project-loader 注入。'
            }
          ]
        }
      ]
    }
  },
  {
    files: ['{projects,examples}/*/src/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                '@browser-auto-assistant/core',
                '@browser-auto-assistant/core/*',
                '@browser-auto-assistant/cli',
                '@browser-auto-assistant/cli/*',
                '@browser-auto-assistant/desktop',
                '@browser-auto-assistant/desktop/*',
                '**/packages/**'
              ],
              message:
                '业务源码禁止引用框架内部包或实现，请统一从 @browser-auto-assistant/sdk 导入公共 API。'
            },
            {
              group: ['electron'],
              message:
                '业务源码禁止直接依赖 Electron，请使用 @browser-auto-assistant/sdk 提供的上下文能力。'
            }
          ]
        }
      ]
    }
  },
  {
    files: ['projects/*/tests/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: '@browser-auto-assistant/core',
              message:
                '业务测试禁止直接依赖 @browser-auto-assistant/core 引擎根入口，请统一从 @browser-auto-assistant/core/testing 导入测试能力。'
            }
          ],
          patterns: [
            {
              group: ['@browser-auto-assistant/core/*', '!@browser-auto-assistant/core/testing'],
              message:
                '业务测试禁止引用 @browser-auto-assistant/core 内部子路径，请统一从 @browser-auto-assistant/core/testing 导入测试能力。'
            },
            {
              group: [
                '@browser-auto-assistant/desktop',
                '@browser-auto-assistant/desktop/*',
                '**/packages/**'
              ],
              message:
                '业务测试禁止依赖框架内部源码或桌面壳，请通过公共包 @browser-auto-assistant/sdk 与 @browser-auto-assistant/core/testing 编写测试。'
            },
            {
              group: ['electron'],
              message: '业务测试禁止直接依赖 Electron。'
            }
          ]
        }
      ]
    }
  },
  {
    files: ['**/*.{js,mjs,cjs}'],
    rules: {
      '@typescript-eslint/explicit-function-return-type': 'off'
    }
  },
  eslintConfigPrettier
)
