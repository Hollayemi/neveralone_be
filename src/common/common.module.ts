import { Global, Module } from '@nestjs/common';
import { NotifyService } from '../notify/notify.service.js';
import { SiteService } from '../site/site.service.js';
import { RealtimeService } from './realtime.service.js';

@Global()
@Module({ providers: [RealtimeService, SiteService, NotifyService], exports: [RealtimeService, SiteService, NotifyService] })
export class CommonModule {}
