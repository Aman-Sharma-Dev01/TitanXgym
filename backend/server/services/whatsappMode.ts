import { isMongoConnected } from '../db/mongo.ts';
import { GymSettingsModel } from '../models/index.ts';

export type WhatsAppMessagingMode = 'manual' | 'automatic' | 'disabled';

export function normalizeWhatsAppMessagingMode(value: unknown): WhatsAppMessagingMode {
  return value === 'automatic' || value === 'disabled' ? value : 'manual';
}

export async function getWhatsAppMessagingMode(): Promise<WhatsAppMessagingMode> {
  if (!isMongoConnected()) return 'manual';
  const settings = await GymSettingsModel.findOne({ singleton_key: 'default' })
    .select('whatsapp_messaging_mode')
    .lean();
  return normalizeWhatsAppMessagingMode(settings?.whatsapp_messaging_mode);
}

export function normalizeWhatsAppPhone(value: string): string | null {
  const input = value.trim().replace(/[\s().-]/g, '');
  if (!input || !/^\+?\d+$/.test(input)) return null;

  const explicitInternational = input.startsWith('+') || input.startsWith('00');
  let digits = input.startsWith('+') ? input.slice(1) : input;
  if (digits.startsWith('00')) digits = digits.slice(2);

  if (digits.length === 10) {
    if (!/^[6-9]\d{9}$/.test(digits)) return null;
    digits = `91${digits}`;
  }
  else if (digits.length === 11 && /^0[6-9]\d{9}$/.test(digits)) digits = `91${digits.slice(1)}`;
  else if (digits.length === 12 && digits.startsWith('91') && !/^91[6-9]\d{9}$/.test(digits)) return null;
  else if (!explicitInternational && digits.length < 11) return null;

  if (!/^[1-9]\d{7,14}$/.test(digits)) return null;
  return digits;
}

export function interpolateManualWhatsAppTemplate(
  template: string,
  values: Record<string, string | number | null | undefined>,
): string {
  const normalizedValues = Object.fromEntries(
    Object.entries(values).map(([key, value]) => [key, value == null ? '' : String(value).trim()]),
  );
  const lines = template.split(/\r?\n/);
  const rendered = lines.flatMap((line) => {
    const missingKeys = [...line.matchAll(/\{\{([a-zA-Z0-9_]+)\}\}/g)]
      .map((match) => match[1])
      .filter((key) => !normalizedValues[key] && normalizedValues[key] !== '0');
    if (missingKeys.length) return [];
    return [line.replace(/\{\{([a-zA-Z0-9_]+)\}\}/g, (_match, key: string) => normalizedValues[key] || '')];
  });
  return rendered.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
