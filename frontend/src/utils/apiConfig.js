/**
 * Cấu hình Endpoint tập trung cho SPORTY Frontend
 * Khi chạy qua Localhost, LAN (192.168.x.x), Mobile Dev Tunnels (...devtunnels.ms) hoặc Docker,
 * URL tương đối ('') sẽ đi qua Vite Proxy / Reverse Proxy an toàn không bị chặn CORS hay Mixed Content.
 */
export const API_BASE_URL = import.meta.env?.VITE_API_BASE_URL || '';
export const SOCKET_URL = import.meta.env?.VITE_SOCKET_URL || (typeof window !== 'undefined' ? window.location.origin : '');

export const getApiUrl = (endpoint) => {
  const cleanEndpoint = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
  return `${API_BASE_URL}${cleanEndpoint}`;
};

