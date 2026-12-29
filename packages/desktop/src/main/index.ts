import { allowExternalProject, bundledProjectDir, projectPlugin } from 'virtual:baa-bundled-project'
import { bootstrapApp } from './bootstrap'

void bootstrapApp({
  bundledProject: projectPlugin
    ? {
        plugin: projectPlugin,
        projectDir: bundledProjectDir ?? undefined
      }
    : null,
  allowExternalProject
})
