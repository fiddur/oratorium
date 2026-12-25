import preact from '@preact/preset-vite'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [preact({ devToolsEnabled: false, prefreshEnabled: false })],

  build: {
    target: 'es2020',
    sourcemap: false,
    lib: { entry: 'src/main.tsx', formats: ['iife'], name: 'Oratorium', fileName: () => 'embed.js' },
  },
})
