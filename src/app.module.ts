import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { AccountController } from './account/account.controller.js';
import { AdminCasesController } from './admin/admin-cases.controller.js';
import { AdminConsultantsController } from './admin/admin-consultants.controller.js';
import { AdminOverviewController } from './admin/admin-overview.controller.js';
import { AuthModule } from './auth/auth.module.js';
import { CommonModule } from './common/common.module.js';
import { CelebrationsController } from './community/celebrations.controller.js';
import { TestimoniesController } from './community/testimonies.controller.js';
import { ConfessionsController } from './confessions/confessions.controller.js';
import { ConfessionsService } from './confessions/confessions.service.js';
import { ConsultantsController } from './consultants/consultants.controller.js';
import { ConversationsController } from './conversations/conversations.controller.js';
import { ConversationsGateway } from './conversations/conversations.gateway.js';
import { ConversationsService } from './conversations/conversations.service.js';
import { DonationsController } from './donations/donations.controller.js';
import { DonationsService } from './donations/donations.service.js';
import { GroupsController } from './groups/groups.controller.js';
import { GroupsService } from './groups/groups.service.js';
import { HealthController } from './health/health.controller.js';
import { HelpController } from './help/help.controller.js';
import { HelpService } from './help/help.service.js';
import { JourneysController } from './journeys/journeys.controller.js';
import { NotificationsController } from './notify/notifications.controller.js';
import { PaymentsController } from './payments/payments.controller.js';
import { PaymentsService } from './payments/payments.service.js';
import { PaystackService } from './payments/paystack.service.js';
import { PrismaModule } from './prisma/prisma.service.js';
import { RestorationController } from './restoration/restoration.controller.js';
import { SafetyController } from './safety/safety.controller.js';
import { SchedulerService } from './scheduler/scheduler.service.js';
import { SiteController } from './site/site.controller.js';

@Module({
  imports: [
    ThrottlerModule.forRoot({ throttlers: [{ limit: 300, ttl: 60_000 }], skipIf: (ctx) => ctx.getType() !== 'http' }),
    PrismaModule,
    CommonModule,
    AuthModule,
  ],
  controllers: [
    AccountController, AdminCasesController, AdminConsultantsController, AdminOverviewController, CelebrationsController,
    ConfessionsController, ConsultantsController, ConversationsController, DonationsController, GroupsController,
    HealthController, HelpController, JourneysController, NotificationsController, PaymentsController,
    RestorationController, SafetyController, SiteController, TestimoniesController,
  ],
  providers: [
    ConfessionsService, ConversationsService, ConversationsGateway, DonationsService, GroupsService, HelpService,
    PaymentsService, PaystackService, SchedulerService, { provide: APP_GUARD, useClass: ThrottlerGuard },
  ],
})
export class AppModule {}

