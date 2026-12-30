import { Injectable } from '@nestjs/common';
import { EventEmitter } from 'node:events';

export interface LiveEvent {
  // User ids, or null for everyone signed in.
  to: string[] | null;
  name: string;
  data: object;
}

// Services publish here and the socket gateway delivers.
@Injectable()
export class RealtimeService {
  readonly events = new EventEmitter<{ live: [LiveEvent] }>();

  emit(to: string[] | null, name: string, data: object) {
    this.events.emit('live', { to, name, data });
  }
}
