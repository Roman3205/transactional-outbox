import { createHash, timingSafeEqual } from 'node:crypto';
import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import type { Request } from 'express';

const sha = (s: string) => createHash('sha256').update(s).digest();

@Injectable()
export class AdminGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const expected = process.env.ADMIN_TOKEN;
    const given = context.switchToHttp().getRequest<Request>().header('x-admin-token');
    if (!expected || !given) return false;

    return timingSafeEqual(sha(given), sha(expected));
  }
}