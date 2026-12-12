import { apiFetch, formatDateIN, formatINR } from './api';
import { normalizeClickToChatPhone } from './manualWhatsAppUrl';

export { buildClickToChatUrl, normalizeClickToChatPhone } from './manualWhatsAppUrl';

export type ManualWhatsAppMessageType =
  | 'welcome'
  | 'expiry_soon'
  | 'expired'
  | 'expired_renewal'
  | 'renewal_confirmation'
  | 'payment_confirmation'
  | 'pending_payment'
  | 'custom';

export type WhatsAppMessagingMode = 'manual' | 'automatic' | 'disabled';

export interface ManualWhatsAppTemplate {
  key: ManualWhatsAppMessageType;
  name: string;
  body: string;
}

export interface ManualWhatsAppConfig {
  mode: WhatsAppMessagingMode;
  branding: {
    gym_name: string;
    tagline: string;
    contact_number: string;
    address: string;
  };
  templates: ManualWhatsAppTemplate[];
}

export interface ManualWhatsAppContext {
  plan_name?: string | null;
  expiry_date?: string | null;
  days_remaining?: number | null;
  payment_amount?: number | null;
  pending_amount?: number | null;
  renewal_date?: string | null;
  payment_date?: string | null;
  receipt_number?: string | null;
  subscription_id?: string | null;
  payment_id?: string | null;
}

export interface ManualWhatsAppRecipient {
  member_db_id: string;
  member_id: string;
  full_name: string;
  mobile: string;
  whatsapp_opt_in: boolean;
}

let configPromise: Promise<ManualWhatsAppConfig> | null = null;
let configExpiresAt = 0;

export function loadManualWhatsAppConfig(): Promise<ManualWhatsAppConfig> {
  if (configPromise && configExpiresAt > Date.now()) return configPromise;
  configExpiresAt = Date.now() + 15000;
  configPromise = apiFetch<ManualWhatsAppConfig>('/api/admin/manual-whatsapp/config')
    .catch((error: unknown) => {
      configPromise = null;
      configExpiresAt = 0;
      throw error;
    });
  return configPromise;
}

export function invalidateManualWhatsAppConfig(): void {
  configPromise = null;
  configExpiresAt = 0;
}

export function renderManualWhatsAppMessage(
  template: string,
  recipient: ManualWhatsAppRecipient,
  context: ManualWhatsAppContext,
  branding: ManualWhatsAppConfig['branding'],
): string {
  const gymPhone = normalizeClickToChatPhone(branding.contact_number);
  const values: Record<string, string> = {
    member_name: recipient.full_name.trim(),
    member_id: recipient.member_id.trim(),
    gym_name: branding.gym_name.trim(),
    gym_tagline: branding.tagline.trim(),
    gym_contact: gymPhone ? `+${gymPhone}` : branding.contact_number.trim(),
    gym_address: branding.address.trim(),
    plan_name: context.plan_name?.trim() || '',
    expiry_date: context.expiry_date ? formatDateIN(context.expiry_date) : '',
    days_remaining: Number.isFinite(context.days_remaining) ? String(context.days_remaining) : '',
    payment_amount: Number.isFinite(context.payment_amount) ? formatINR(context.payment_amount) : '',
    pending_amount: Number.isFinite(context.pending_amount) ? formatINR(context.pending_amount) : '',
    renewal_date: context.renewal_date ? formatDateIN(context.renewal_date) : '',
    payment_date: context.payment_date ? formatDateIN(context.payment_date) : '',
    receipt_number: context.receipt_number?.trim() || '',
  };

  return template.split(/\r?\n/).flatMap((line) => {
    const placeholders = [...line.matchAll(/\{\{([a-zA-Z0-9_]+)\}\}/g)];
    if (placeholders.some((match) => !values[match[1]] && values[match[1]] !== '0')) return [];
    return [line.replace(/\{\{([a-zA-Z0-9_]+)\}\}/g, (_match, key: string) => values[key] || '')];
  }).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
