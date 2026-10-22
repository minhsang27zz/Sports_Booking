import { Injectable, CanActivate, ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ROLES_KEY, UserRole } from './roles.decorator';

const ROLE_MAP: Record<number, UserRole> = {
  1: 'admin',
  2: 'staff',
  3: 'user',
};

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const requiredRoles = this.reflector.getAllAndOverride<UserRole[]>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    if (!requiredRoles || requiredRoles.length === 0) {
      return true;
    }

    const request = context.switchToHttp().getRequest();
    const user = request.user;

    if (!user) {
      throw new ForbiddenException('Chưa xác thực thông tin người dùng.');
    }

    const roleName = user.role || ROLE_MAP[user.role_id] || 'user';
    const hasRole = requiredRoles.includes(roleName);

    if (!hasRole) {
      throw new ForbiddenException(
        `Bạn không có quyền thực hiện hành động này. Yêu cầu một trong các quyền: [${requiredRoles.join(', ')}]`
      );
    }

    return true;
  }
}
