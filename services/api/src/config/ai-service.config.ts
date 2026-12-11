import { registerAs } from '@nestjs/config';
import { aiServiceEnvSchema } from './env.validation.js';

export interface AiServiceConfig {
  baseUrl: string;
  timeoutMs: number;
  sharedSecret?: string;
}

export const aiServiceConfig = registerAs(
  'aiService',
  (): AiServiceConfig => {
    const parsed = aiServiceEnvSchema.parse(process.env);
    return {
      baseUrl: parsed.AI_SERVICE_BASE_URL,
      timeoutMs: parsed.AI_SERVICE_TIMEOUT_MS,
      sharedSecret: parsed.AI_SERVICE_SHARED_SECRET,
    };
  },
);
