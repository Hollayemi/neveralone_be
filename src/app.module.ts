import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { AdminCasesController } from './admin/admin-cases.controller.js';
import { AdminConsultantsController } from './admin/admin-consultants.controller.js';
import { AuthModule } from './auth/auth.module.js';
import { ConfessionsController } from './confessions/confessions.controller.js';
import { ConfessionsService } from './confessions/confessions.service.js';
import { ConsultantsController } from './consultants/consultants.controller.js';
import { ConversationsController } from './conversations/conversations.controller.js';
import { ConversationsGateway } from './conversations/conversations.gateway.js';
import { ConversationsService } from './conversations/conversations.service.js';
import { RestorationController } from './restoration/restoration.controller.js';
import { PaymentsController } from './payments/payments.controller.js';
import { PaymentsService } from './payments/payments.service.js';
import { HealthController } from './health/health.controller.js';
import { PrismaModule } from './prisma/prisma.service.js';

@Module({
  imports: [ThrottlerModule.forRoot({ throttlers: [{ limit: 100, ttl: 60_000 }], skipIf: (ctx) => ctx.getType() !== 'http' }), PrismaModule, AuthModule],
  controllers: [PaymentsController, AdminCasesController, AdminConsultantsController, HealthController, ConsultantsController, ConfessionsController, ConversationsController, RestorationController],
  providers: [PaymentsService, ConfessionsService, ConversationsService, ConversationsGateway, { provide: APP_GUARD, useClass: ThrottlerGuard }],
})
export class AppModule {}

