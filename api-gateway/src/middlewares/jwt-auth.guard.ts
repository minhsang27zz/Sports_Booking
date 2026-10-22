import {
  Injectable,
  CanActivate,
  ExecutionContext,
  UnauthorizedException,
  ForbiddenException,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import * as jwt from 'jsonwebtoken';

export const ROLES_KEY = 'roles';
export type UserRole = 'admin' | 'staff' | 'user';
export const Roles = (...roles: UserRole[]) => SetMetadata(ROLES_KEY, roles);

const ROLE_MAP: Record<number, UserRole> = {
  1: 'admin',
  2: 'staff',
  3: 'user',
};

@Injectable()
export class JwtAuthGuard implements CanActivate {
  private readonly jwtSecret = process.env.JWT_SECRET || 'sporty_jwt_super_secret_key_2026';

  constructor(private reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const requiredRoles = this.reflector.getAllAndOverride<UserRole[]>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    const request = context.switchToHttp().getRequest();
    const authHeader = request.headers['authorization'];

    // Nếu route không yêu cầu roles cụ thể thì cho phép đi qua
    if (!requiredRoles || requiredRoles.length === 0) {
      return true;
    }

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw new UnauthorizedException('Thiếu token xác thực hoặc Bearer token không hợp lệ.');
    }

    const token = authHeader.split(' ')[1];

    try {
      const decoded: any = jwt.verify(token, this.jwtSecret);
      request.user = decoded;

      const userRole = ROLE_MAP[decoded.role_id] || decoded.role || 'user';
      request.user.role = userRole;

      const hasRole = requiredRoles.includes(userRole);
      if (!hasRole) {
        throw new ForbiddenException(
          `Bạn không có quyền thực hiện hành động này. Yêu cầu một trong các quyền: [${requiredRoles.join(', ')}]`
        );
      }

      return true;
    } catch (err: any) {
      if (err instanceof ForbiddenException) throw err;
      throw new UnauthorizedException('Token không hợp lệ hoặc đã hết hạn.');
    }
  }
}
