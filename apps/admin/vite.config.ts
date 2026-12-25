import preact from '@preact/preset-vite'
import { defineConfig } from 'vite'

export default defineConfig({
  base: '/admin/',
  plugins: [preact()],

  server: {
    proxy: Object.fromEntries(
      ['/api', '/auth', '/embed.js', '/demo'].map((prefix) => [
        prefix,
        { target: 'http://localhost:3000', changeOrigin: false },
      ]),
    ),
  },

  build: { sourcemap: true },
})
