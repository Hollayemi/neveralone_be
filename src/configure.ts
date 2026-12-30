import { ValidationPipe } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { env } from './config/env.js';
import { MAX_VOICE_BYTES } from './groups/groups.service.js';

// Shared by the server and the tests, so tests run the real pipeline.
export function configure(app: NestExpressApplication) {
  app.set('trust proxy', env.trustProxy);
  app.useBodyParser('json', { limit: '50kb' });
  app.useBodyParser('raw', { type: 'audio/*', limit: MAX_VOICE_BYTES });
  app.use(helmet());
  app.use(cookieParser());
  app.enableCors({ origin: env.corsOrigins, credentials: true });
  app.setGlobalPrefix('api/v1');
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  app.enableShutdownHooks();
}
