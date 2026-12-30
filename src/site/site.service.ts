import { BadRequestException, Injectable } from '@nestjs/common';
import { isTimeZone } from '../common/time.js';
import { PrismaService } from '../prisma/prisma.service.js';

const text = (max: number) => (v: string) => v.length <= max;
const whole = (min: number, max: number) => (v: string) => /^\d+$/.test(v) && Number(v) >= min && Number(v) <= max;
const phone = (v: string) => v === '' || /^\+?[\d ()-]{3,20}$/.test(v);

// Every editable setting, with its default and whether visitors may read it.
export const SETTINGS = {
  emergencyNumber: { value: '112', public: true, valid: (v: string) => v !== '' && phone(v) },
  emergencyNote: { value: 'In immediate danger, call emergency services or go to someone you trust.', public: true, valid: text(300) },
  helplinePhone: { value: '', public: true, valid: phone },
  supportEmail: { value: '', public: true, valid: (v: string) => v === '' || /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v) },
  announcement: { value: '', public: true, valid: text(300) },
  donationNote: { value: 'Your gift helps us honour and encourage the consultants who give their time.', public: true, valid: text(500) },
  donationsEnabled: { value: 'true', public: true, valid: (v: string) => v === 'true' || v === 'false' },
  coverMonths: { value: '2', public: true, valid: whole(1, 24) },
  offerHours: { value: '24', public: false, valid: whole(1, 168) },
  helpEscalateMinutes: { value: '3', public: false, valid: whole(1, 60) },
  timezone: { value: 'Africa/Lagos', public: true, valid: isTimeZone },
};
export type SettingKey = keyof typeof SETTINGS;

@Injectable()
export class SiteService {
  constructor(private readonly prisma: PrismaService) {}

  async all() {
    const saved = new Map((await this.prisma.siteSetting.findMany()).map((s) => [s.key, s.value]));
    return Object.fromEntries(Object.entries(SETTINGS).map(([k, s]) => [k, saved.get(k) ?? s.value])) as Record<SettingKey, string>;
  }

  async publicSettings() {
    const all = await this.all();
    return Object.fromEntries(Object.entries(all).filter(([k]) => SETTINGS[k as SettingKey].public));
  }

  async number(key: 'coverMonths' | 'offerHours' | 'helpEscalateMinutes') {
    return Number((await this.all())[key]);
  }

  async save(values: Record<string, unknown>) {
    const entries = Object.entries(values).map(([key, raw]) => {
      const setting = Object.hasOwn(SETTINGS, key) ? SETTINGS[key as SettingKey] : undefined;
      const value = typeof raw === 'string' ? raw.trim() : undefined;
      if (!setting || value === undefined || !setting.valid(value)) throw new BadRequestException(`Check the value for ${key.slice(0, 40)}`);
      return { key, value };
    });
    await this.prisma.$transaction(entries.map((e) => this.prisma.siteSetting.upsert({ where: { key: e.key }, create: e, update: { value: e.value } })));
    return this.all();
  }
}
