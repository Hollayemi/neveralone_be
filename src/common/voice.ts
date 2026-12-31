import { BadRequestException } from '@nestjs/common';
import { decrypt, encrypt } from './crypto.js';

export const MAX_VOICE_BYTES = 1_000_000;
export const MAX_VOICE_SECONDS = 90;

// The first bytes of the formats browsers record. The declared type is not trusted.
function audioType(data: Buffer) {
  if (data.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))) return 'audio/webm';
  if (data.subarray(0, 4).toString('latin1') === 'OggS') return 'audio/ogg';
  if (data.subarray(4, 8).toString('latin1') === 'ftyp') return 'audio/mp4';
  return undefined;
}

// A recording as it is stored: checked, then encrypted.
export function sealVoice(data: Buffer, seconds: number) {
  if (!Buffer.isBuffer(data) || !data.length) throw new BadRequestException('No recording received');
  const type = audioType(data);
  if (!type || data.length > MAX_VOICE_BYTES) throw new BadRequestException('That recording cannot be used');
  return {
    audio: Buffer.from(encrypt(data.toString('base64')), 'base64'),
    audioType: type,
    audioSeconds: Math.min(Math.max(Math.round(seconds) || 1, 1), MAX_VOICE_SECONDS),
  };
}

export function openVoice(audio: Uint8Array) {
  return Buffer.from(decrypt(Buffer.from(audio).toString('base64')), 'base64');
}
