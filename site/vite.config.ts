import { defineConfig } from 'vitest/config'

export default defineConfig({
  // relative links, so the built folder works on any host and in any subfolder
  base: './',
  build: { target: 'es2022' },
  test: { include: ['src/**/*.test.ts'], environment: 'node' }
})
