import { defineConfig } from 'vite'
import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import react from '@vitejs/plugin-react'
import tailwind from '@tailwindcss/vite'
import { nitro } from 'nitro/vite'

export default defineConfig({
  resolve: { tsconfigPaths: true },
  plugins: [tailwind(), tanstackStart(), react(), nitro({
    preset: 'node-server',
    handlers: [
      { route: '/api/v1/requests', handler: './src/server/http/requests.ts' },
      { route: '/api/v1/requests/**', handler: './src/server/http/requests.ts' },
      { route: '/openai-device', handler: './src/server/device-proxy.ts' },
      { route: '/openai-device/**', handler: './src/server/device-proxy.ts' },
    ],
  })],
})
