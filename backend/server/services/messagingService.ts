import nodemailer from 'nodemailer';
import { randomUUID } from 'node:crypto';
import { Resend } from 'resend';
import { isMongoConnected } from '../db/mongo.ts';
import { DispatchGateModel, GymSettingsModel, NotificationModel } from '../models/index.ts';
import { deliveryPriority, pauseChannel, pauseResendRequests, reserveResendRequest, reserveResendSubmission, retryDelay, type Delivery } from './deliveryPolicy.ts';
import { formatReadableDate } from '../utils/time.ts';
import { getWhatsAppMessagingMode, type WhatsAppMessagingMode } from './whatsappMode.ts';

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export interface TemplateContext {
  member_name: string;
  member_id?: string;
  expiry_date?: string;
  days_remaining?: number | string;
  plan_name?: string;
  amount_paid?: number | string;
  pending_amount?: number | string;
  payment_date?: string;
  receipt_number?: string;
}

export function interpolateTemplate(template: string, ctx: TemplateContext): string {
  const readableExpiry = ctx.expiry_date ? formatReadableDate(ctx.expiry_date) : '';
  const readablePayDate = ctx.payment_date ? formatReadableDate(ctx.payment_date) : '';
  const replacements: Record<string, string> = {
    member_name: ctx.member_name || '',
    member_id: ctx.member_id || '',
    expiry_date: readableExpiry,
    days_remaining: String(ctx.days_remaining ?? ''),
    plan_name: ctx.plan_name || '',
    amount_paid: String(ctx.amount_paid ?? ''),
    pending_amount: String(ctx.pending_amount ?? ''),
    payment_date: readablePayDate,
    receipt_number: ctx.receipt_number || '',
  };
  return template.replace(/\{\{(\w+)\}\}/g, (_, key: string) => replacements[key] ?? '');
}

export function normalizeIndianPhone(mobile: string): string {
  const digits = mobile.replace(/\D/g, '');
  if (digits.length === 10) return `91${digits}`;
  if (digits.length === 11 && digits.startsWith('0')) return `91${digits.slice(1)}`;
  return digits;
}

export async function getWhatsAppConfigStatus(): Promise<{
  configured: boolean;
  apiVersion: string;
  phoneNumberIdMasked: string | null;
  wabaIdMasked: string | null;
  hasAccessToken: boolean;
  hasVerifyToken: boolean;
}> {
  const settings = isMongoConnected()
    ? ((await GymSettingsModel.findOne({ singleton_key: 'default' }).lean()) as
        | { whatsapp_api_version?: string; whatsapp_phone_number_id?: string | null; whatsapp_waba_id?: string | null }
        | null)
    : null;

  const phoneNumberId =
    process.env.WHATSAPP_PHONE_NUMBER_ID?.trim() || settings?.whatsapp_phone_number_id?.trim() || '';
  const wabaId = process.env.WHATSAPP_WABA_ID?.trim() || settings?.whatsapp_waba_id?.trim() || '';
  const accessToken = process.env.WHATSAPP_ACCESS_TOKEN?.trim() || '';
  const verifyToken = process.env.WHATSAPP_VERIFY_TOKEN?.trim() || '';
  const apiVersion =
    process.env.WHATSAPP_API_VERSION?.trim() || settings?.whatsapp_api_version || 'v21.0';

  const mask = (val: string) =>
    val.length > 4 ? `${'•'.repeat(Math.max(4, val.length - 4))}${val.slice(-4)}` : val ? '••••' : null;

  return {
    configured: Boolean(phoneNumberId && accessToken && wabaId),
    apiVersion,
    phoneNumberIdMasked: mask(phoneNumberId),
    wabaIdMasked: mask(wabaId),
    hasAccessToken: Boolean(accessToken),
    hasVerifyToken: Boolean(verifyToken),
  };
}

export async function getEmailConfigStatus(): Promise<{
  configured: boolean;
  provider: 'resend' | 'gmail_oauth' | 'smtp' | 'unconfigured';
  fromName: string;
  fromAddress: string | null;
  smtpHost: string | null;
}> {
  const settings = isMongoConnected()
    ? ((await GymSettingsModel.findOne({ singleton_key: 'default' }).lean()) as
        | { email_from_name?: string; email_from_address?: string | null }
        | null)
    : null;

  const fromName =
    process.env.EMAIL_FROM_NAME?.trim() ||
    settings?.email_from_name ||
    "TITAN X – Faridabad's Home of Strength";
  const fromAddress =
    process.env.RESEND_FROM_ADDRESS?.trim() ||
    process.env.EMAIL_FROM_ADDRESS?.trim() ||
    process.env.SMTP_USER?.trim() ||
    settings?.email_from_address ||
    null;

  const hasResend = Boolean(process.env.RESEND_API_KEY?.trim() && fromAddress);
  const hasOAuth = Boolean(
    process.env.GMAIL_CLIENT_ID?.trim() &&
      process.env.GMAIL_CLIENT_SECRET?.trim() &&
      process.env.GMAIL_REFRESH_TOKEN?.trim() &&
      fromAddress,
  );
  const hasSmtp = Boolean(
    process.env.SMTP_HOST?.trim() &&
      process.env.SMTP_USER?.trim() &&
      process.env.SMTP_PASS?.trim(),
  );

  return {
    configured: hasResend || hasOAuth || hasSmtp,
    provider: hasResend ? 'resend' : hasOAuth ? 'gmail_oauth' : hasSmtp ? 'smtp' : 'unconfigured',
    fromName,
    fromAddress,
    smtpHost: process.env.SMTP_HOST?.trim() || (hasOAuth ? 'smtp.gmail.com' : hasResend ? 'api.resend.com' : null),
  };
}

export interface WhatsAppJob {
  memberDbId: string;
  subscriptionId?: string | null;
  mobile: string;
  optIn: boolean;
  messageBody: string;
  metaTemplateName?: string | null;
  templateParams: string[];
  type: string;
  title: string;
  dedupeKey: string;
  fallbackEmail?: EmailJob;
  validUntil?: Date;
  allowPaidTemplate?: boolean;
}

export const utilityEvents = new Set([
  'expiry_7d', 'expiry_3d', 'expiry_1d', 'expiry_0d',
  'expired_1d', 'expired_renewal', 'welcome',
  'renewal_confirmation', 'payment_receipt', 'emergency_closure',
]);

export async function sendWhatsAppMessage(params: WhatsAppJob) {
  if (!params.optIn || !utilityEvents.has(params.type)) return { ok: false, status: 'skipped' };
  const mode: WhatsAppMessagingMode = await getWhatsAppMessagingMode();
  if (mode !== 'automatic') return { ok: false, status: 'skipped', reason: `WhatsApp automation is ${mode}.` };
  return enqueue('whatsapp', params, params.messageBody);
}

function formatFromHeader(fromName: string, fromAddress: string): string {
  const cleanedAddress = fromAddress.trim().replace(/^["']|["']$/g, '');
  const bracketMatch = /<([^<>]+)>/.exec(cleanedAddress);
  const emailOnly = (bracketMatch ? bracketMatch[1] : cleanedAddress).trim();
  const safeName = fromName.replace(/["<>]/g, '').trim();
  return safeName ? `${safeName} <${emailOnly}>` : emailOnly;
}

export interface EmailAttachment {
  filename: string;
  content: Buffer;
  contentType?: string;
}

export interface EmailJob {
  notificationId?: string;
  memberDbId?: string | null;
  subscriptionId?: string | null;
  toEmail: string | null | undefined;
  subject: string;
  bodyText: string;
  attachments?: EmailAttachment[];
  type: string;
  title: string;
  dedupeKey?: string;
  validUntil?: Date;
}

async function enqueue(channel: 'email' | 'whatsapp', params: WhatsAppJob | EmailJob, message: string) {
  const key = params.dedupeKey || randomUUID();
  const payload = { ...params, ...('attachments' in params ? {
    attachments: params.attachments?.map(a => ({ ...a, content: a.content.toString('base64') })),
  } : {}) };
  const inserted = await NotificationModel.updateOne({ dedupe_key: key }, { $setOnInsert: {
    channel, type: params.type, title: params.title, member_db_id: params.memberDbId,
    subscription_id: params.subscriptionId, message, payload, status: 'queued', due_at: new Date(),
    valid_until: params.validUntil, priority: deliveryPriority(params.type),
  } }, { upsert: true });
  return { ok: true, status: 'queued', inserted: Boolean(inserted.upsertedCount) };
}

export async function sendEmailMessage(params: EmailJob) {
  if (params.dedupeKey && params.toEmail) return enqueue('email', params, params.bodyText);
  const result = await deliverEmail(params);
  await recordNotificationLog({
    type: params.type, channel: 'email', memberDbId: params.memberDbId, title: params.title,
    message: params.type === 'password_reset' ? 'Password reset requested' : params.bodyText,
    status: result.status, errorMessage: result.error, externalMessageId: result.messageId,
  });
  return result;
}

export async function deliverEmail(params: EmailJob, config?: Awaited<ReturnType<typeof getEmailConfigStatus>>): Promise<Delivery> {
  if (!params.toEmail || !params.toEmail.trim()) {
    return { ok: false, status: 'skipped', error: 'Member email address not provided' };
  }

  config ??= await getEmailConfigStatus();
  if (!config.configured || !config.fromAddress) {
    const err = 'Email integration not configured';
    return { ok: false, status: 'failed', error: err };
  }

  try {
    const htmlBody = `
      <div style="background:#080808;color:#ffffff;padding:32px;font-family:Arial,sans-serif;max-width:600px;margin:0 auto;border:1px solid #262626;">
        <div style="border-bottom:2px solid #EF1717;padding-bottom:16px;margin-bottom:24px;">
          <div style="font-size:24px;font-weight:800;letter-spacing:2px;color:#ffffff;">TITAN <span style="color:#EF1717;">X</span></div>
          <div style="font-size:12px;color:#A0A0A0;margin-top:4px;">Faridabad's Home of Strength · Powerbuilding Gym</div>
        </div>
        <div style="font-size:15px;line-height:1.65;color:#EAEAEA;white-space:pre-line;">${escapeHtml(params.bodyText)}</div>
        <div style="margin-top:28px;padding-top:16px;border-top:1px solid #262626;font-size:12px;color:#A0A0A0;">
          <div>Contact: +91 9217258251</div>
          <div>Hours: Mon–Sat 5:00 AM – 11:00 PM · Sun 2:00 PM – 11:00 PM</div>
        </div>
      </div>
    `;

    let externalMessageId: string | undefined;
    const fromHeader = formatFromHeader(config.fromName, config.fromAddress);

    if (config.provider === 'resend') {
      const pause = await DispatchGateModel.findById('resend-cooldown').lean();
      if (pause?.next_at > new Date()) {
        return { ok: false, status: 'deferred', error: 'Resend is paused until its retry window opens.', deferUntil: pause.next_at };
      }
      const availableAt = await reserveResendRequest();
      if (availableAt) return { ok: false, status: 'deferred', deferUntil: availableAt, error: 'Resend API is rate limited.' };
      const budget = await reserveResendSubmission(params.type);
      if (budget) return budget;
      const resend = new Resend(process.env.RESEND_API_KEY!.trim());
      const { data, error, headers } = await resend.emails.send({
        from: fromHeader,
        to: [params.toEmail.trim()],
        subject: params.subject,
        text: params.bodyText,
        html: htmlBody,
        ...(params.notificationId ? { tags: [{ name: "notification_id", value: params.notificationId }] } : {}),
        ...(params.attachments?.length
          ? {
              attachments: params.attachments.map((att) => ({
                filename: att.filename,
                content: att.content,
              })),
            }
          : {}),
      }, { signal: AbortSignal.timeout(15000), ...(params.dedupeKey ? { idempotencyKey: params.dedupeKey } : {}) });
      if (error) {
        const code = error.statusCode || 0;
        let retryAfter: number | undefined;
        let quotaExceeded = false;
        if (['daily_quota_exceeded','monthly_quota_exceeded'].includes(error.name)) {
          quotaExceeded = true;
          const period = error.name === 'daily_quota_exceeded' ? 'daily' : 'monthly';
          const quota = await reserveResendRequest() ? null : await resend.usage.get({ signal: AbortSignal.timeout(10000) }).catch(() => null);
          const reset = quota?.data?.emails[period]?.resets_at;
          retryAfter = reset && Date.parse(reset) > Date.now() ? retryDelay(reset) : 3600;
        } else if (code === 429 || code >= 500 || !code) {
          retryAfter = retryDelay(headers?.['retry-after']);
        }
        if (quotaExceeded || code === 429) {
          const until = new Date(Date.now() + 1000 * (retryAfter ?? 60));
          if (!quotaExceeded) await pauseResendRequests(until);
          await DispatchGateModel.updateOne({ _id: 'resend-cooldown' }, { $max: { next_at: until } }, { upsert: true });
          await pauseChannel('email', until);
          return { ok: false, status: 'deferred', error: error.message, deferUntil: until };
        }
        return { ok: false, status: 'failed', error: error.message, ambiguous: !code || code >= 500, retryAfter };

      }
      externalMessageId = data?.id;
    } else {
      const transporter =
        config.provider === 'gmail_oauth'
          ? nodemailer.createTransport({
              service: 'gmail',
              connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 20000,
              auth: {
                type: 'OAuth2',
                user: config.fromAddress,
                clientId: process.env.GMAIL_CLIENT_ID!.trim(),
                clientSecret: process.env.GMAIL_CLIENT_SECRET!.trim(),
                refreshToken: process.env.GMAIL_REFRESH_TOKEN!.trim(),
              },
            })
          : nodemailer.createTransport({
              host: process.env.SMTP_HOST!.trim(),
              connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 20000,
              port: Number(process.env.SMTP_PORT || 587),
              secure: Number(process.env.SMTP_PORT || 587) === 465,
              auth: {
                user: process.env.SMTP_USER!.trim(),
                pass: process.env.SMTP_PASS!.trim(),
              },
            });

      const info = await transporter.sendMail({
        from: fromHeader,
        to: params.toEmail.trim(),
        subject: params.subject,
        text: params.bodyText,
        html: htmlBody,
        ...(params.attachments?.length
          ? {
              attachments: params.attachments.map((att) => ({
                filename: att.filename,
                content: att.content,
                contentType: att.contentType || 'application/pdf',
              })),
            }
          : {}),
      });
      externalMessageId = info.messageId;
    }

    if (!externalMessageId) return { ok: false, status: 'unconfirmed', ambiguous: true, error: 'Provider returned no message ID.' };
    return { ok: true, status: 'sent', messageId: externalMessageId };
  } catch (error) {
    const errMsg = error instanceof Error ? error.message : 'Email delivery error';
    return { ok: false, status: 'failed', error: errMsg, ambiguous: true, retryAfter: config.provider === 'resend' ? 60 : undefined };
  }
}

export async function recordNotificationLog(entry: {
  type: string;
  channel: 'in_app' | 'whatsapp' | 'email';
  memberDbId?: string | null;
  subscriptionId?: string | null;
  title: string;
  message: string;
  status: string;
  externalMessageId?: string | null;
  errorMessage?: string | null;
  dedupeKey?: string;
}): Promise<void> {
  if (!isMongoConnected()) return;
  const sentAt = entry.status === 'sent' ? new Date() : null;

  await NotificationModel.create({
    type: entry.type,
    channel: entry.channel,
    member_db_id: entry.memberDbId || null,
    subscription_id: entry.subscriptionId || null,
    title: entry.title,
    message: entry.message,
    status: entry.status,
    external_message_id: entry.externalMessageId ?? null,
    error_message: entry.errorMessage ?? null,
    dedupe_key: entry.dedupeKey || undefined,
    sent_at: sentAt,
  });
}

export async function createInAppAlert(
  type: string,
  title: string,
  message: string,
  memberDbId?: string | null,
  subscriptionId?: string | null,
  dedupeKey?: string,
): Promise<boolean> {
  if (!isMongoConnected()) return false;
  const doc = {
    type,
    channel: 'in_app',
    member_db_id: memberDbId || null,
    subscription_id: subscriptionId || null,
    title,
    message,
    status: 'unread',
    dedupe_key: dedupeKey || undefined,
  };
  if (dedupeKey) {
    const result = await NotificationModel.updateOne({ dedupe_key: dedupeKey }, { $setOnInsert: doc }, { upsert: true });
    return Boolean(result.upsertedCount);
  }
  await NotificationModel.create(doc);
  return true;
}
