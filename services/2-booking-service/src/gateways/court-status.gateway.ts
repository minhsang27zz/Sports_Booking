import {
  WebSocketGateway,
  WebSocketServer,
  SubscribeMessage,
  OnGatewayConnection,
  OnGatewayDisconnect,
  MessageBody,
  ConnectedSocket,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { Logger } from '@nestjs/common';

@WebSocketGateway({
  cors: {
    origin: '*',
    methods: ['GET', 'POST'],
    credentials: true,
  },
})
export class CourtStatusGateway implements OnGatewayConnection, OnGatewayDisconnect {
  @WebSocketServer()
  server: Server;

  private readonly logger = new Logger(CourtStatusGateway.name);

  handleConnection(client: Socket) {
    this.logger.log(`[Socket.io - CourtStatusGateway] Client connected: ${client.id}`);
  }

  handleDisconnect(client: Socket) {
    this.logger.log(`[Socket.io - CourtStatusGateway] Client disconnected: ${client.id}`);
  }

  /**
   * Phát sự kiện khi một khung giờ được giữ chỗ tạm thời (5-10 phút)
   */
  broadcastSlotHold(data: {
    fieldId: number;
    date: string;
    startTime: string;
    endTime: string;
    expiresAt: string;
    holdToken?: string;
  }) {
    if (this.server) {
      this.logger.log(`[Socket.io] Emitting 'slot_held' for Field ${data.fieldId} on ${data.date} (${data.startTime}-${data.endTime})`);
      this.server.emit('slot_held', data);
    }
  }

  /**
   * Phát sự kiện khi một khung giờ được giải phóng (hủy giữ hoặc tự động hết hạn)
   */
  broadcastSlotReleased(data: {
    fieldId: number;
    date: string;
    startTime: string;
    endTime: string;
  }) {
    if (this.server) {
      this.logger.log(`[Socket.io] Emitting 'slot_released' for Field ${data.fieldId} on ${data.date} (${data.startTime}-${data.endTime})`);
      this.server.emit('slot_released', data);
    }
  }

  /**
   * Phát sự kiện khi một đơn đặt sân được xác nhận đặt thành công
   */
  broadcastBookingConfirmed(data: {
    bookingId: number;
    bookingCode: string;
    fieldId: number;
    date: string;
    startTime?: string;
    endTime?: string;
  }) {
    if (this.server) {
      this.logger.log(`[Socket.io] Emitting 'booking_confirmed' for Code ${data.bookingCode}`);
      this.server.emit('booking_confirmed', data);
    }
  }

  /**
   * Cho phép client đăng ký nhận thông báo theo sân cụ thể (Room pattern)
   */
  @SubscribeMessage('join_field_room')
  handleJoinFieldRoom(@MessageBody() data: { fieldId: number }, @ConnectedSocket() client: Socket) {
    const room = `field_${data.fieldId}`;
    client.join(room);
    this.logger.log(`Client ${client.id} joined room ${room}`);
    return { event: 'joined_field_room', room };
  }
}

// Export alias để tương thích ngược 100% với các import cũ
export const BookingGateway = CourtStatusGateway;
