import { existsSync } from 'fs'
import { basename, join } from 'path'
import type { BrowserCandidate, BrowserKind } from '../types'

interface KnownBrowserSpec {
  id: string
  name: string
  kind: BrowserKind
  paths: Record<NodeJS.Platform, string[]>
}

const KNOWN_BROWSERS: KnownBrowserSpec[] = [
  {
    id: 'chrome',
    name: 'Google Chrome',
    kind: 'chrome',
    paths: {
      linux: [
        '/usr/bin/google-chrome',
        '/usr/bin/google-chrome-stable',
        '/opt/google/chrome/google-chrome'
      ],
      win32: [
        join(
          process.env['PROGRAMFILES'] ?? 'C:\\Program Files',
          'Google\\Chrome\\Application\\chrome.exe'
        ),
        join(
          process.env['PROGRAMFILES(X86)'] ?? 'C:\\Program Files (x86)',
          'Google\\Chrome\\Application\\chrome.exe'
        ),
        ...(process.env['LOCALAPPDATA']
          ? [join(process.env['LOCALAPPDATA'], 'Google\\Chrome\\Application\\chrome.exe')]
          : [])
      ],
      darwin: ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'],
      aix: [],
      android: [],
      freebsd: [],
      haiku: [],
      openbsd: [],
      sunos: [],
      cygwin: [],
      netbsd: []
    }
  },
  {
    id: 'edge',
    name: 'Microsoft Edge',
    kind: 'edge',
    paths: {
      linux: ['/usr/bin/microsoft-edge', '/usr/bin/microsoft-edge-stable'],
      win32: [
        join(
          process.env['PROGRAMFILES(X86)'] ?? 'C:\\Program Files (x86)',
          'Microsoft\\Edge\\Application\\msedge.exe'
        ),
        join(
          process.env['PROGRAMFILES'] ?? 'C:\\Program Files',
          'Microsoft\\Edge\\Application\\msedge.exe'
        )
      ],
      darwin: ['/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'],
      aix: [],
      android: [],
      freebsd: [],
      haiku: [],
      openbsd: [],
      sunos: [],
      cygwin: [],
      netbsd: []
    }
  },
  {
    id: 'chromium',
    name: 'Chromium',
    kind: 'chromium',
    paths: {
      linux: ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/snap/bin/chromium'],
      win32: process.env['LOCALAPPDATA']
        ? [join(process.env['LOCALAPPDATA'], 'Chromium\\Application\\chrome.exe')]
        : [],
      darwin: ['/Applications/Chromium.app/Contents/MacOS/Chromium'],
      aix: [],
      android: [],
      freebsd: [],
      haiku: [],
      openbsd: [],
      sunos: [],
      cygwin: [],
      netbsd: []
    }
  },
  {
    id: 'brave',
    name: 'Brave Browser',
    kind: 'brave',
    paths: {
      linux: ['/usr/bin/brave-browser', '/opt/brave.com/brave/brave-browser'],
      win32: [
        join(
          process.env['PROGRAMFILES'] ?? 'C:\\Program Files',
          'BraveSoftware\\Brave-Browser\\Application\\brave.exe'
        )
      ],
      darwin: ['/Applications/Brave Browser.app/Contents/MacOS/Brave Browser'],
      aix: [],
      android: [],
      freebsd: [],
      haiku: [],
      openbsd: [],
      sunos: [],
      cygwin: [],
      netbsd: []
    }
  }
]

export function discoverBrowsers(): BrowserCandidate[] {
  const platform = process.platform
  const seen = new Set<string>()
  const candidates: BrowserCandidate[] = []

  for (const spec of KNOWN_BROWSERS) {
    const paths = spec.paths[platform] ?? []
    for (const candidatePath of paths) {
      if (!candidatePath || seen.has(candidatePath)) continue
      if (existsSync(candidatePath)) {
        seen.add(candidatePath)
        candidates.push({
          id: `${spec.id}:${candidatePath}`,
          name: spec.name,
          kind: spec.kind,
          executablePath: candidatePath
        })
        break
      }
    }
  }

  return candidates
}

export function createCustomBrowserCandidate(executablePath: string): BrowserCandidate {
  const fileName = basename(executablePath)
  const lower = fileName.toLowerCase()

  let kind: BrowserKind = 'custom'
  if (lower.includes('edge') || lower.includes('msedge')) kind = 'edge'
  else if (lower.includes('brave')) kind = 'brave'
  else if (lower.includes('chromium')) kind = 'chromium'
  else if (lower.includes('chrome')) kind = 'chrome'

  return {
    id: `custom:${executablePath}`,
    name: `自定义 (${fileName})`,
    kind,
    executablePath
  }
}
