import { GymSettingsModel, MemberModel, NotificationModel, NotificationTemplateModel, SubscriptionModel } from '../models/index.ts';
import { getTodayIST } from '../utils/time.ts';
import { deliverEmail, normalizeIndianPhone, utilityEvents, type EmailJob, type WhatsAppJob } from './messagingService.ts';

type Delivery = { ok: boolean; status: string; messageId?: string; error?: string; retryAfter?: number; ambiguous?: boolean };

async function deliverUtility(job: WhatsAppJob, callback: string): Promise<Delivery> {
  if (!utilityEvents.has(job.type)) return { ok: false, status: 'skipped' };
  const tpl = await NotificationTemplateModel.findOne({ template_key: job.type, channel: 'whatsapp', enabled: true }).lean();
  if (!tpl?.meta_template_name) return { ok: false, status: 'skipped', error: 'Utility template disabled or missing.' };
  const settings = await GymSettingsModel.findOne({ singleton_key: 'default' }).lean();
  const phone = process.env.WHATSAPP_PHONE_NUMBER_ID || settings?.whatsapp_phone_number_id;
  const waba = process.env.WHATSAPP_WABA_ID || settings?.whatsapp_waba_id;
  const version = process.env.WHATSAPP_API_VERSION || settings?.whatsapp_api_version || 'v21.0';
  const token = process.env.WHATSAPP_ACCESS_TOKEN;
  if (!phone || !waba || !token) return { ok: false, status: 'failed', error: 'Configure the WhatsApp phone, WABA and access token.' };
  const language = process.env.WHATSAPP_TEMPLATE_LANGUAGE || 'en';
  const root = 'https://graph.facebook.com/' + encodeURIComponent(version);
  const headers = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' };
  const query = new URLSearchParams({ name: tpl.meta_template_name, fields: 'name,status,category,language' });
  const meta = await fetch(root + '/' + encodeURIComponent(waba) + '/message_templates?' + query, { headers, signal: AbortSignal.timeout(10000) });
  if (!meta.ok) return { ok: false, status: 'failed', error: 'Meta template lookup returned ' + meta.status,
    retryAfter: meta.status >= 500 || meta.status === 429 ? 60 : undefined };
  const { data: templates } = await meta.json() as { data: Array<{ name: string; status: string; category: string; language: string }> };
  if (!templates?.some(t => t.name === tpl.meta_template_name && t.category === 'UTILITY' && t.status === 'APPROVED' && t.language === language)) {
    return { ok: false, status: 'failed', error: 'The selected language requires an approved Meta Utility template.' };
  }
  try {
    const response = await fetch(root + '/' + encodeURIComponent(phone) + '/messages', {
      method: 'POST', headers, signal: AbortSignal.timeout(15000),
      body: JSON.stringify({ messaging_product: 'whatsapp', to: normalizeIndianPhone(job.mobile), type: 'template',
        biz_opaque_callback_data: callback, template: { name: tpl.meta_template_name, language: { code: language },
          components: [{ type: 'body', parameters: job.templateParams.map(text => ({ type: 'text', text })) }] } }),
    });
    const data = await response.json() as { messages?: Array<{ id: string }>; error?: { message?: string } };
    if (response.ok && data.messages?.[0]?.id) return { ok: true, status: 'sent', messageId: data.messages[0].id };
    return { ok: false, status: 'failed', error: data.error?.message || 'Meta returned ' + response.status,
      retryAfter: response.status === 429 || response.status >= 500 ? Number(response.headers.get('retry-after')) || 60 : undefined };
  } catch {
    return { ok: false, status: 'unconfirmed', ambiguous: true, error: 'Awaiting Meta delivery confirmation after connection loss.' };
  }
}

let active = false;
export async function drainDeliveries(limit = 50) {
  if (active) return;
  active = true;
  try {
    if (process.env.RESEND_API_KEY) {
      await NotificationModel.updateMany({ channel: 'email', status: 'sending', retry_count: { $lt: 6 },
        created_at: { $gt: new Date(Date.now() - 23 * 3600000) }, attempted_at: { $lt: new Date(Date.now() - 300000) } },
        { $set: { status: 'queued', due_at: new Date() } });
    }
    await NotificationModel.updateMany({ status: 'sending', attempted_at: { $lt: new Date(Date.now() - 300000) } },
      { $set: { status: 'unconfirmed', error_message: 'Dispatch interrupted. Check the provider delivery log.' } });
    for (let i = 0; i < limit; i++) {
      const job = await NotificationModel.findOneAndUpdate({ status: 'queued', due_at: { $lte: new Date() } },
        { $set: { status: 'sending', attempted_at: new Date() }, $inc: { retry_count: 1 } },
        { sort: { due_at: 1 }, returnDocument: 'after' }).select('+payload');
      if (!job) break;
      const p = job.payload;
      let result: Delivery;
      try {
        const member = await MemberModel.findOne({ _id: job.member_db_id, deleted_at: null }).select('email mobile whatsapp_opt_in').lean();
        const offset = /^expiry_(\d+)d$/.exec(job.type);
        const expiry = p.dedupeKey?.split(':').at(-1);
        const staleExpiry = offset && (Date.parse(expiry) - Date.parse(getTodayIST()) !== Number(offset[1]) * 86400000 || !await SubscriptionModel.exists({
          _id: job.subscription_id, is_current: true, status_override: { $ne: 'suspended' }, expiry_date: expiry,
        }));
        if (!member || staleExpiry || (job.type === 'emergency_closure' && p.templateParams[1] < getTodayIST()) ||
            (job.channel === 'whatsapp' ? !member.whatsapp_opt_in || member.mobile !== p.mobile : member.email?.toLowerCase() !== p.toEmail.toLowerCase())) {
          result = { ok: false, status: 'skipped', error: 'Recipient or membership eligibility changed.' };
        } else if (job.channel === 'whatsapp') {
          result = await deliverUtility(p, String(job._id) + ':' + job.retry_count);
        } else {
          const email: EmailJob = { ...p, notificationId: String(job._id), attachments: p.attachments?.map((a: {filename: string; content: string}) => ({ ...a, content: Buffer.from(a.content, 'base64') })) };
          result = await deliverEmail(email);
        }
      } catch {
        result = { ok: false, status: 'failed', retryAfter: 60, error: 'Temporary delivery service failure.' };
      }
      const retry = result.retryAfter && job.retry_count < 6 && (!result.ambiguous || Date.now() - job.created_at.getTime() < 23 * 3600000);
      await NotificationModel.updateOne({ _id: job._id, status: 'sending', retry_count: job.retry_count }, {
        $set: { status: retry ? 'queued' : result.ambiguous ? 'unconfirmed' : result.status,
          error_message: result.error || null, external_message_id: result.messageId || null,
          ...(result.ok ? { sent_at: new Date() } : {}),
          ...(retry ? { due_at: new Date(Date.now() + 1000 * Math.max(result.retryAfter!, 30 * 2 ** job.retry_count)) } : {}) },
        ...(job.channel === 'email' && !retry ? { $unset: { payload: 1 } } : {}),
      });
    }
  } finally {
    active = false;
  }
}
