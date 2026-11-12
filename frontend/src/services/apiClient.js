import axios from 'axios';
import { API_BASE_URL } from '../utils/apiConfig';

const BASE_URL = API_BASE_URL;

/**
 * Axios Client tập trung kết nối ngầm tới API Gateway (Cổng 5000)
 * Tự động quản lý JWT Bearer Token và xử lý lỗi phân quyền RBAC
 */
export const apiClient = axios.create({
  baseURL: BASE_URL,
  headers: {
    'Content-Type': 'application/json',
  },
  timeout: 15000,
});

// Request Interceptor: Tự động đính kèm JWT Token vào Header
apiClient.interceptors.request.use(
  (config) => {
    let token = localStorage.getItem('token');
    if (!token) {
      try {
        const userStr = localStorage.getItem('user');
        if (userStr) {
          const userObj = JSON.parse(userStr);
          token = userObj.token || userObj.accessToken;
        }
      } catch (e) {
        // Ignore parse error
      }
    }

    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
    }
    return config;
  },
  (error) => Promise.reject(error)
);

// Response Interceptor: Xử lý phản hồi và lỗi xác thực
apiClient.interceptors.response.use(
  (response) => response,
  (error) => {
    if (error.response?.status === 401) {
      console.warn('[ApiClient] Phiên làm việc hết hạn hoặc chưa đăng nhập.');
    }
    return Promise.reject(error);
  }
);

export default apiClient;
