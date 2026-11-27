import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import basicSsl from '@vitejs/plugin-basic-ssl'

// https://vite.dev/config/
export default defineConfig(({ mode }) => ({
  plugins: [
    react(),
    // `npm run dev:handy` -> HTTPS with a self-signed certificate, so phones in the
    // same WiFi can use GPS (browsers only allow location on HTTPS).
    ...(mode === 'handy' ? [basicSsl()] : []),
  ],
}))
