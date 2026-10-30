import { io } from 'socket.io-client';
import { SOCKET_URL } from '../utils/apiConfig';

class SocketService {
  constructor() {
    this.socket = null;
    this.listeners = new Set();
    this.initSocket();
  }

  initSocket() {
    try {
      this.socket = io(SOCKET_URL, {
        path: '/socket.io',
        transports: ['websocket', 'polling'],
        reconnection: true,
        reconnectionAttempts: 10,
        reconnectionDelay: 2000,
        autoConnect: true,
      });

      this.socket.on('connect', () => {
        console.log('[SocketService] Đã kết nối Socket.io Gateway thành công:', this.socket.id);
      });

      this.socket.on('disconnect', (reason) => {
        console.warn('[SocketService] Mất kết nối Socket.io Gateway:', reason);
      });

      // Lắng nghe sự kiện giữ chỗ sân thời gian thực (5-10 phút)
      this.socket.on('slot_held', (data) => {
        console.log('[Socket.io Realtime] Nhận sự kiện slot_held:', data);
        this.notifyListeners('slot_held', data);
      });

      // Lắng nghe sự kiện giải phóng sân thời gian thực khi hết hạn giữ chỗ hoặc hủy
      this.socket.on('slot_released', (data) => {
        console.log('[Socket.io Realtime] Nhận sự kiện slot_released:', data);
        this.notifyListeners('slot_released', data);
      });

      // Lắng nghe sự kiện xác nhận thanh toán thành công thời gian thực (VietQR / SePay)
      this.socket.on('payment_confirmed', (data) => {
        console.log('[Socket.io Realtime] Nhận sự kiện payment_confirmed:', data);
        this.notifyListeners('payment_confirmed', data);
      });

      // Lắng nghe sự kiện duyệt hoặc cập nhật đơn đặt sân
      this.socket.on('booking_confirmed', (data) => {
        console.log('[Socket.io Realtime] Nhận sự kiện booking_confirmed:', data);
        this.notifyListeners('booking_confirmed', data);
      });

      this.socket.on('booking_status_update', (data) => {
        console.log('[Socket.io Realtime] Nhận sự kiện booking_status_update:', data);
        this.notifyListeners('booking_status_update', data);
      });

      // Cập nhật trạng thái sân tổng thể
      this.socket.on('court_status_update', (data) => {
        this.notifyListeners('court_status_update', data);
      });
    } catch (err) {
      console.error('[SocketService] Khởi tạo Socket.io thất bại:', err);
    }
  }

  subscribeCourtStatus(callback) {
    if (typeof callback === 'function') {
      this.listeners.add(callback);
    }
    return () => this.unsubscribeCourtStatus(callback);
  }

  unsubscribeCourtStatus(callback) {
    this.listeners.delete(callback);
  }

  notifyListeners(event, data) {
    this.listeners.forEach((callback) => {
      try {
        callback(event, data);
      } catch (e) {
        console.error('[SocketService] Lỗi listener callback:', e);
      }
    });
  }

  joinFieldRoom(fieldId) {
    if (this.socket && this.socket.connected) {
      this.socket.emit('join_field', { fieldId });
    }
  }

  leaveFieldRoom(fieldId) {
    if (this.socket && this.socket.connected) {
      this.socket.emit('leave_field', { fieldId });
    }
  }
}

export const socketService = new SocketService();
export default socketService;
