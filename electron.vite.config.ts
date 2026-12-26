import { defineConfig } from 'electron-vite'
import { resolve } from 'node:path'
import { version } from './package.json'

const at = (p: string): string => resolve(__dirname, p)

export default defineConfig({
  main: {
    // a build looks for its successors where it was made itself; not on build servers, whose folders nobody has
    define: { __APP_VERSION__: JSON.stringify(version), __BUILD_FOLDER__: JSON.stringify(process.env.CI ? null : at('dist')) },
    // native modules must stay real files on disk
    build: { rollupOptions: { input: { index: at('src/main/index.ts'), cli: at('src/cli/index.ts') }, external: ['uiohook-napi', 'koffi'] } }
  },
  preload: {
    define: { __APP_VERSION__: JSON.stringify(version) },
    // each one a single file: a sandboxed preload cannot load others
    build: { isolatedEntries: true, rollupOptions: { input: { index: at('src/preload/index.ts'), engine: at('src/preload/engine.ts'), overlay: at('src/preload/overlay.ts'), stream: at('src/preload/stream.ts') } } }
  },
  renderer: {
    root: at('src'),
    oxc: { jsx: { runtime: 'automatic', importSource: 'preact' } },
    build: {
      rollupOptions: {
        input: {
          index: at('src/renderer/index.html'),
          engine: at('src/engine/index.html'),
          hud: at('src/hud/index.html'),
          countdown: at('src/countdown/index.html'),
          liveView: at('src/liveView/index.html'),
          aim: at('src/aim/index.html'),
          stream: at('src/stream/index.html')
        }
      }
    }
  }
})
