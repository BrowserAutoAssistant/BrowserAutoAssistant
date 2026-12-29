declare module 'virtual:eaa-bundled-project' {
  import type { ProjectPlugin } from '@baa/sdk'

  export const projectPlugin: ProjectPlugin | null
  export const bundledProjectDir: string | null
  export const allowExternalProject: boolean
}
