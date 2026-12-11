import { createHash, timingSafeEqual } from 'node:crypto';
import {
  CanActivate,
  ExecutionContext,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import {
  workerConfig,
  type WorkerConfig,
} from '../config/worker.config.js';

export const WORKER_SHARED_SECRET_HEADER = 'x-autoqa-worker-secret';

@Injectable()
export class WorkerSecretGuard implements CanActivate {
  constructor(
    @Inject(workerConfig.KEY)
    private readonly config: WorkerConfig,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<{
      headers?: Record<string, string | string[] | undefined>;
    }>();

    const provided = req?.headers?.[WORKER_SHARED_SECRET_HEADER];
    if (typeof provided !== 'string' || provided.length === 0) {
      throw new UnauthorizedException(
        'Missing internal worker authentication secret.',
      );
    }

    const providedDigest = createHash('sha256').update(provided).digest();
    const expectedDigest = createHash('sha256')
      .update(this.config.sharedSecret)
      .digest();

    if (!timingSafeEqual(providedDigest, expectedDigest)) {
      throw new UnauthorizedException(
        'Invalid internal worker authentication secret.',
      );
    }

    return true;
  }
}
