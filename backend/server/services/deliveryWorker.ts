import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { DispatchGateModel, GymSettingsModel, MemberModel, NotificationModel, NotificationTemplateModel, SubscriptionModel } from '../models/index.ts';
import { getTodayIST } from '../utils/time.ts';
import { deliverEmail, getEmailConfigStatus, normalizeIndianPhone, sendEmailMessage, utilityEvents, type EmailJob, type WhatsAppJob } from './messagingService.ts';
import { hasServiceWindow, messagingLimits, recordWhatsAppAttempt, retryDelay, type Channel, type Delivery } from './deliveryPolicy.ts';
import { getWhatsAppMessagingMode } from './whatsappMode.ts';

function expiryReminderIsStale(expiryDate: string, reminderOffset: number, today: string) {
  const daysRemaining = (Date.parse(expiryDate) - Date.parse(today)) / 86400000;
  const checkpoints = [7, 3, 1, 0];
  const nextCheckpoint = checkpoints[checkpoints.indexOf(reminderOffset) + 1];
  return daysRemaining > reminderOffset ||
    (nextCheckpoint === undefined ? daysRemaining !== reminderOffset : daysRemaining <= nextCheckpoint);
}

async function deliverUtility(job: WhatsAppJob, callback: string): Promise<Delivery> {
  if (await getWhatsAppMessagingMode() !== 'automatic') {
    return { ok: false, status: 'skipped', error: 'Automatic WhatsApp delivery is disabled by the messaging mode.' };
  }
  if (!utilityEvents.has(job.type)) return { ok: false, status: 'skipped' };
  const tpl = await NotificationTemplateModel.findOne({ template_key: job.type, channel: 'whatsapp', enabled: true }).lean();
  if (!tpl?.meta_template_name) return { ok: false, status: 'skipped', error: 'Utility template disabled or missing.' };
  const settings = await GymSettingsModel.findOne({ singleton_key: 'default' }).lean();
  const phone = process.env.WHATSAPP_PHONE_NUMBER_ID || settings?.whatsapp_phone_number_id;
  const waba = process.env.WHATSAPP_WABA_ID || settings?.whatsapp_waba_id;
  const version = process.env.WHATSAPP_API_VERSION || settings?.whatsapp_api_version || 'v21.0';
  const token = process.env.WHATSAPP_ACCESS_TOKEN;
  if (!phone || !waba || !token) return { ok: false, status: 'failed', error: 'Configure the WhatsApp phone, WABA and access token.' };
  if (messagingLimits().freeWhatsAppOnly && !job.allowPaidTemplate &&
      !await hasServiceWindow(phone, normalizeIndianPhone(job.mobile))) {
    return { ok: false, status: 'skipped', error: 'No recent inbound WhatsApp message for a free utility reply.' };
  }
  const language = process.env.WHATSAPP_TEMPLATE_LANGUAGE || 'en';
  const root = 'https://graph.facebook.com/' + encodeURIComponent(version);
  const headers = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' };
  const query = new URLSearchParams({ name: tpl.meta_template_name, fields: 'name,status,category,language' });
  if (await getWhatsAppMessagingMode() !== 'automatic') {
    return { ok: false, status: 'skipped', error: 'Automatic WhatsApp delivery is disabled by the messaging mode.' };
  }
  const meta = await fetch(root + '/' + encodeURIComponent(waba) + '/message_templates?' + query, { headers, signal: AbortSignal.timeout(10000) });
  if (!meta.ok) return { ok: false, status: 'failed', error: 'Meta template lookup returned ' + meta.status,
    retryAfter: meta.status >= 500 || meta.status === 429 ? retryDelay(meta.headers.get('retry-after')) : undefined,
    cooldownUntil: meta.status === 429 ? new Date(Date.now() + 1000 * retryDelay(meta.headers.get('retry-after'))) : undefined };
  const { data: templates } = await meta.json() as { data: Array<{ name: string; status: string; category: string; language: string }> };
  const allowedCategories = ['expired_1d', 'expired_renewal'].includes(job.type)
    ? ['UTILITY', 'MARKETING']
    : ['UTILITY'];
  if (!templates?.some(t => t.name === tpl.meta_template_name && allowedCategories.includes(t.category) &&
      t.status === 'APPROVED' && t.language === language)) {
    return { ok: false, status: 'failed', error: 'The selected language requires an approved Meta template in an allowed category.' };
  }
  if (await getWhatsAppMessagingMode() !== 'automatic') {
    return { ok: false, status: 'skipped', error: 'Automatic WhatsApp delivery is disabled by the messaging mode.' };
  }
  await recordWhatsAppAttempt();
  try {
    const response = await fetch(root + '/' + encodeURIComponent(phone) + '/messages', {
      method: 'POST', headers, signal: AbortSignal.timeout(15000),
      body: JSON.stringify({ messaging_product: 'whatsapp', to: normalizeIndianPhone(job.mobile), type: 'template',
        biz_opaque_callback_data: callback, template: { name: tpl.meta_template_name, language: { code: language },
          components: [{ type: 'body', parameters: job.templateParams.map(text => ({ type: 'text', text })) }] } }),
    });
    const data = await response.json() as { messages?: Array<{ id: string }>; error?: { message?: string; code?: number } };
    if (response.ok && data.messages?.[0]?.id) return { ok: true, status: 'sent', messageId: data.messages[0].id };
    if (response.ok || response.status >= 500) return { ok: false, status: 'unconfirmed', ambiguous: true,
      error: 'Meta acceptance unknown. Awaiting a delivery receipt.' };
    const limited = response.status === 429 || [130429,131048].includes(data.error?.code ?? 0);
    const delay = retryDelay(response.headers.get('retry-after'));
    return { ok: false, status: 'failed', error: data.error?.message || 'Meta returned ' + response.status,
      retryAfter: limited || data.error?.code === 131056 ? delay : undefined,
      cooldownUntil: limited ? new Date(Date.now() + delay * 1000) : undefined };
  } catch {
    return { ok: false, status: 'unconfirmed', ambiguous: true, error: 'Awaiting Meta delivery confirmation after connection loss.' };
  }
}

async function drainChannel(channel: Channel) {
  if (channel === 'whatsapp' && await getWhatsAppMessagingMode() !== 'automatic') return;
  const now = new Date();
  const owner = randomUUID();
  await DispatchGateModel.updateOne({ _id: channel }, { $setOnInsert: { next_at: new Date(0) } }, { upsert: true });
  const gate = await DispatchGateModel.findOneAndUpdate({ _id: channel, next_at: { $lte: now },
    $or: [{ lease_until: null }, { lease_until: { $lte: now } }] },
    { $set: { owner, lease_until: new Date(now.getTime() + 300000) } });
  if (!gate) return;
  let nextAt = now;
  try {
    const config = channel === 'email' ? await getEmailConfigStatus() : undefined;
    const provider = config?.provider || 'whatsapp';
    const job = await NotificationModel.findOneAndUpdate({ channel, status: 'queued', due_at: { $lte: now } },
      { $set: { status: 'sending', attempted_at: now }, $inc: { retry_count: 1 } },
      { sort: { priority: -1, due_at: 1, _id: 1 }, returnDocument: 'after' }).select('+payload');
    if (!job) return;
    nextAt = new Date(now.getTime() + 55000);
    const identity = { _id: job._id, status: 'sending', retry_count: job.retry_count };
    const p = job.payload;
    let result: Delivery;
    let fallback: EmailJob | undefined;
    const replayUntil = job.replay_until || new Date((job.retry_count > 1 ? job.created_at : now).getTime() + 23 * 3600000);
    try {
      const member = await MemberModel.findOne({ _id: job.member_db_id, deleted_at: null }).select('email mobile whatsapp_opt_in').lean();
      const offset = /^expiry_(\d+)d$/.exec(job.type);
      const expiry = p.dedupeKey?.split(':').at(-1);
      const expiredReminder = ['expired_1d', 'expired_renewal'].includes(job.type);
      const reminderJob = Boolean(offset || expiredReminder);
      const resendOnlyJob = reminderJob || job.type === 'welcome';
      const staleExpiry = offset && (expiryReminderIsStale(expiry, Number(offset[1]), getTodayIST()) ||
        !await SubscriptionModel.exists({ _id: job.subscription_id, is_current: true, status_override: { $ne: 'suspended' }, expiry_date: expiry }));
      const stillExpired = job.type === 'expired_1d'
        ? expiry && Date.parse(expiry) < Date.parse(getTodayIST()) &&
          await SubscriptionModel.exists({ _id: job.subscription_id, is_current: true, status_override: { $ne: 'suspended' }, expiry_date: expiry })
        : job.type === 'expired_renewal'
          ? await SubscriptionModel.exists({ _id: job.subscription_id, is_current: true, status_override: { $ne: 'suspended' }, expiry_date: { $lt: getTodayIST() } })
          : true;
      // Older releases queued both channels independently. Prefer the existing email
      // unless its sibling WhatsApp job already crossed the provider boundary.
      const legacyPair = offset && p.dedupeKey?.startsWith(channel + ':expiry_') ?
        await NotificationModel.findOne({ dedupe_key: (channel === 'email' ? 'whatsapp' : 'email') +
          p.dedupeKey.slice(channel.length) }).select('status').lean() : null;
      if (!member || staleExpiry || (expiredReminder && !stillExpired) ||
          (job.type === 'emergency_closure' && p.templateParams[1] < getTodayIST())) {
        result = { ok: false, status: 'skipped', error: 'Recipient or membership eligibility changed.' };
      } else if (legacyPair && (['sent','delivered','read','unconfirmed'].includes(legacyPair.status) ||
          (channel === 'whatsapp' && ['queued','sending'].includes(legacyPair.status)))) {
        result = { ok: false, status: 'skipped', error: 'This reminder is already covered by its other channel.' };
      } else if (legacyPair?.status === 'sending') {
        result = { ok: false, status: 'deferred', deferUntil: new Date(Date.now() + 60000), error: 'Awaiting the earlier WhatsApp attempt.' };
      } else if (channel === 'whatsapp') {
        result = member.whatsapp_opt_in && member.mobile === p.mobile
          ? await deliverUtility(p, String(job._id) + ':' + job.retry_count)
          : { ok: false, status: 'skipped', error: 'WhatsApp consent or phone number changed.' };
        if (p.fallbackEmail && !result.ok && !result.ambiguous && (!result.retryAfter || job.retry_count >= 6)) {
          fallback = p.fallbackEmail;
        }
      } else if (resendOnlyJob && provider !== 'resend') {
        result = { ok: false, status: 'skipped', error: 'This notification requires Resend.' };
      } else if (member.email?.toLowerCase() !== p.toEmail.toLowerCase() ||
        (reminderJob && !await NotificationTemplateModel.exists({ channel, template_key: job.type, enabled: true }))) {
        result = { ok: false, status: 'skipped', error: 'Email address or reminder settings changed.' };
      } else if (job.delivery_provider && (job.delivery_provider !== provider || (provider === 'resend' && replayUntil <= now))) {
        result = { ok: false, status: 'unconfirmed', error: 'Previous provider attempt requires reconciliation.' };
      } else {
        // Persist transport and idempotency horizon before crossing the network boundary.
        await NotificationModel.updateOne(identity, { $set: { delivery_provider: provider, replay_until: replayUntil } });
        const email = { ...p, notificationId: String(job._id),
          attachments: p.attachments?.map((a: {filename: string; content: string}) => ({ ...a, content: Buffer.from(a.content, 'base64') })) };
        result = await deliverEmail(email, config);
      }
    } catch {
      result = { ok: false, status: 'failed', retryAfter: 60, error: 'Temporary delivery service failure.' };
    }
    if (result.cooldownUntil && result.cooldownUntil > nextAt) nextAt = result.cooldownUntil;
    const retry = result.retryAfter && job.retry_count < 6 && (!result.ambiguous || replayUntil > now);
    const dueAt = fallback ? undefined : result.deferUntil || (retry ? new Date(Date.now() +
      1000 * Math.max(result.retryAfter!, 30 * 2 ** job.retry_count)) : undefined);
    const status = fallback ? 'skipped' : dueAt ? 'queued' : result.ambiguous ? 'unconfirmed' : result.status;
    const update = {
      $set: { status, error_message: result.error || null, external_message_id: result.messageId || null,
        ...(result.ok ? { sent_at: new Date() } : {}), ...(dueAt ? { due_at: dueAt } : {}) },
      ...(result.deferUntil ? { $inc: { retry_count: -1 } } : {}),
      ...(!dueAt && (channel === 'email' || ['skipped','failed'].includes(status)) ? { $unset: { payload: 1 } } : {}),
    };
    if (fallback) {
      await mongoose.connection.transaction(async () => {
        const changed = await NotificationModel.updateOne(identity, update);
        if (changed.matchedCount) await sendEmailMessage(fallback!);
      });
    } else {
      // A definitive refusal or budget wait is safe to submit later with a fresh horizon.
      if (channel === 'email' && dueAt && !result.ambiguous && !job.delivery_provider) {
        Object.assign(update, { $unset: { delivery_provider: 1, replay_until: 1 } });
      }
      await NotificationModel.updateOne(identity, update);
    }
  } finally {
    await DispatchGateModel.updateOne({ _id: channel, owner }, { $unset: { lease_until: 1, owner: 1 }, $max: { next_at: nextAt } });
  }
}

export async function drainDeliveries() {
  const now = new Date();
  const interrupted = { status: 'sending', attempted_at: { $lt: new Date(now.getTime() - 300000) } };
  if (process.env.RESEND_API_KEY) {
    await NotificationModel.updateMany({ ...interrupted, delivery_provider: 'resend', replay_until: { $gt: now }, retry_count: { $lt: 6 } },
      { $set: { status: 'queued', due_at: now } });
  }
  await NotificationModel.updateMany(interrupted, { $set: { status: 'unconfirmed', error_message: 'Dispatch interrupted. Check the provider delivery log.' } });
  await NotificationModel.updateMany({ status: 'queued', valid_until: { $lte: now } },
    { $set: { status: 'skipped', error_message: 'Reminder expired before dispatch.' }, $unset: { payload: 1 } });
  // Release jobs deferred by the previous local cap. Provider retry times stay in effect.
  await NotificationModel.updateMany({ channel: 'whatsapp', status: 'queued', error_message: 'whatsapp daily sending budget reached.' },
    { $set: { due_at: now, error_message: null } });
  const whatsappMode = await getWhatsAppMessagingMode();
  await Promise.all([
    whatsappMode === 'automatic' ? drainChannel('whatsapp') : Promise.resolve(),
    drainChannel('email'),
  ]);
}
