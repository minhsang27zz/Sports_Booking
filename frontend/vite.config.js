import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    host: true, // Cho phép truy cập qua LAN / Dev Tunnels
    port: 5173,
    proxy: {
      // 4. AI Service (Port 5004) — timeout rộng cho upload video Trailer dung lượng lớn (<= 300MB)
      '/api/ai': {
        target: 'http://127.0.0.1:5004',
        changeOrigin: true,
        secure: false,
        timeout: 600000,
        proxyTimeout: 600000,
      },
      // 2. Booking Service (Port 5002) - Ưu tiên các route booking cụ thể trước /api/auth và /api/fields
      '/api/payment/cancel-booking': {
        target: 'http://127.0.0.1:5002',
        changeOrigin: true,
        secure: false,
      },
      '/api/auth/bookings': {
        target: 'http://127.0.0.1:5002',
        changeOrigin: true,
        secure: false,
      },
      '/api/admin/bookings': {
        target: 'http://127.0.0.1:5002',
        changeOrigin: true,
        secure: false,
      },
      '/api/admin/promotions': {
        target: 'http://127.0.0.1:5002',
        changeOrigin: true,
        secure: false,
      },
      '/api/admin/reports': {
        target: 'http://127.0.0.1:5002',
        changeOrigin: true,
        secure: false,
      },
      '/api/bookings': {
        target: 'http://127.0.0.1:5002',
        changeOrigin: true,
        secure: false,
      },
      '/api/booking': {
        target: 'http://127.0.0.1:5002',
        changeOrigin: true,
        secure: false,
      },
      '/api/pricing': {
        target: 'http://127.0.0.1:5002',
        changeOrigin: true,
        secure: false,
      },
      '/api/promotions': {
        target: 'http://127.0.0.1:5002',
        changeOrigin: true,
        secure: false,
      },
      '/api/check-ins': {
        target: 'http://127.0.0.1:5002',
        changeOrigin: true,
        secure: false,
      },
      '/api/fields/availability': {
        target: 'http://127.0.0.1:5002',
        changeOrigin: true,
        secure: false,
      },
      '^/api/fields/.*/booked-slots': {
        target: 'http://127.0.0.1:5002',
        changeOrigin: true,
        secure: false,
      },
      // 3. Payment Service (Port 5003)
      '/api/payment': {
        target: 'http://127.0.0.1:5003',
        changeOrigin: true,
        secure: false,
      },
      '/api/admin/payments': {
        target: 'http://127.0.0.1:5003',
        changeOrigin: true,
        secure: false,
      },
      // 1. Identity & Catalog Service (Port 5001)
      '/api/auth': {
        target: 'http://127.0.0.1:5001',
        changeOrigin: true,
        secure: false,
      },
      '/api/users': {
        target: 'http://127.0.0.1:5001',
        changeOrigin: true,
        secure: false,
      },
      '/api/admin/users': {
        target: 'http://127.0.0.1:5001',
        changeOrigin: true,
        secure: false,
      },
      '/api/admin/staff': {
        target: 'http://127.0.0.1:5001',
        changeOrigin: true,
        secure: false,
      },
      '/api/branches': {
        target: 'http://127.0.0.1:5001',
        changeOrigin: true,
        secure: false,
      },
      '/api/admin/branches': {
        target: 'http://127.0.0.1:5001',
        changeOrigin: true,
        secure: false,
      },
      '/api/fields': {
        target: 'http://127.0.0.1:5001',
        changeOrigin: true,
        secure: false,
      },
      '/api/admin/fields': {
        target: 'http://127.0.0.1:5001',
        changeOrigin: true,
        secure: false,
      },
      '/api/reviews': {
        target: 'http://127.0.0.1:5001',
        changeOrigin: true,
        secure: false,
      },
      '/api/matchmaking': {
        target: 'http://127.0.0.1:5001',
        changeOrigin: true,
        secure: false,
      },
      // Fallback sang API Gateway (Port 5000) — đồng bộ timeout rộng cho các tác vụ AI Newsroom chạy Local Ollama
      '/api': {
        target: 'http://127.0.0.1:5000',
        changeOrigin: true,
        secure: false,
        timeout: 600000,
        proxyTimeout: 600000,
      },
      '/socket.io': {
        target: 'http://127.0.0.1:5002',
        ws: true,
        changeOrigin: true,
        secure: false,
      },
    },
  },
})
