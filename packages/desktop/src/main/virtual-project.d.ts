declare module 'virtual:baa-bundled-project' {
  import type { ProjectPlugin } from '@browser-auto-assistant/sdk'

  export const projectPlugin: ProjectPlugin | null
  export const bundledProjectDir: string | null
  export const allowExternalProject: boolean
}
