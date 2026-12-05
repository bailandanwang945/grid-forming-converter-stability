import { fileURLToPath } from 'node:url'
import { defineConfig, searchForWorkspaceRoot } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    fs: {
      allow: [
        searchForWorkspaceRoot(process.cwd()),
        fileURLToPath(new URL('../../examples/sienna-test08/platform-cases', import.meta.url)),
      ],
    },
    proxy: { '/api': process.env.GFM_BACKEND_URL ?? 'http://127.0.0.1:8000' },
  },
})
