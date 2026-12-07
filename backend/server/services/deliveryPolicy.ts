import { DispatchGateModel, MessagingUsageModel, ServiceWindowModel } from '../models/index.ts';

export type Channel = 'whatsapp' | 'email';
export type Delivery = {
  ok: boolean; status: string; messageId?: string; error?: string; retryAfter?: number;
  ambiguous?: boolean; deferUntil?: Date; cooldownUntil?: Date;
};

function limit(name: string, fallback: number) {
  const value = process.env[name]?.trim();
  if (!value) return fallback;
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) throw new Error('Invalid messaging limit: ' + name);
  return Number(value);
}

export function messagingLimits() {
  return {
    resendDaily: limit('RESEND_DAILY_LIMIT', 100),
    resendMonthly: limit('RESEND_MONTHLY_LIMIT', 3000),
    resendReserve: limit('RESEND_PRIORITY_RESERVE', 0),
    freeWhatsAppOnly: process.env.WHATSAPP_ALLOW_PAID_TEMPLATES !== 'true',
  };
}

export function deliveryPriority(type: string) {
  if (['password_reset', 'emergency_closure', 'payment_receipt', 'renewal_confirmation', 'welcome'].includes(type)) return 2;
  return type === 'expiry_0d' ? 1 : 0;
}

export function retryDelay(value: string | null | undefined, now = Date.now()) {
  if (!value?.trim()) return 60;
  const seconds = /^\d+$/.test(value) ? Number(value) : (Date.parse(value) - now) / 1000;
  return Number.isFinite(seconds) && seconds >= 0 ? Math.max(1, Math.ceil(seconds)) : 60;
}

export async function pauseChannel(channel: Channel, until: Date) {
  await DispatchGateModel.updateOne({ _id: channel }, { $max: { next_at: until } }, { upsert: true });
}

/** Share the Resend API request rate across contact sync, broadcasts and transactional email. */
export async function reserveResendRequest(): Promise<Date | undefined> {
  const now = new Date();
  const latest = new Date(now.getTime() + 3000);
  const prior = await DispatchGateModel.findOneAndUpdate({ _id: 'resend-api' }, [{ $set: {
    next_at: { $cond: [{ $gt: ['$next_at', latest] }, '$next_at', { $add: [{ $max: ['$next_at', now] }, 600] }] },
  } }], { updatePipeline: true, upsert: true, returnDocument: 'before' }).lean();
  if (!prior?.next_at) return;
  if (prior.next_at > latest) return prior.next_at;
  const wait = prior.next_at.getTime() - Date.now();
  if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
}

export async function pauseResendRequests(until: Date) {
  await DispatchGateModel.updateOne({ _id: 'resend-api' }, { $max: { next_at: until } }, { upsert: true });
}

function usagePeriod(now: Date) {
  const day = now.toISOString().slice(0, 10);
  const month = day.slice(0, 7);
  const nextMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  return { day, month, nextMonth, expires: new Date(nextMonth.getTime() + 86400000) };
}

export async function recordWhatsAppAttempt() {
  const { day, month, expires } = usagePeriod(new Date());
  await MessagingUsageModel.updateOne({ _id: 'whatsapp:' + month }, [{ $set: {
    day, expires, daily: { $cond: [{ $eq: ['$day', day] }, { $add: ['$daily', 1] }, 1] },
    monthly: { $add: [{ $ifNull: ['$monthly', 0] }, 1] },
  } }], { upsert: true, updatePipeline: true });
}

export async function reserveResendSubmission(type: string, now = new Date()): Promise<Delivery | undefined> {
  const policy = messagingLimits();
  const { day, month, nextMonth, expires } = usagePeriod(now);
  const nextDay = new Date(Date.parse(day) + 86400000);
  const reserve = deliveryPriority(type) < 2 ? policy.resendReserve : 0;
  const daily = Math.max(0, policy.resendDaily - reserve);
  const monthly = Math.max(0, policy.resendMonthly - reserve);
  const id = 'resend:' + month;
  await MessagingUsageModel.updateOne({ _id: id }, { $setOnInsert: { day, daily: 0, monthly: 0, expires } }, { upsert: true });
  const todayUsed = { $cond: [{ $eq: ['$day', day] }, '$daily', 0] };
  const reserved = await MessagingUsageModel.updateOne({
    _id: id, day: { $lte: day }, monthly: { $lt: monthly }, $expr: { $lt: [todayUsed, daily] },
  }, [{ $set: { day, daily: { $add: [todayUsed, 1] }, monthly: { $add: ['$monthly', 1] } } }], { updatePipeline: true });
  if (reserved.matchedCount) return;
  const usage = await MessagingUsageModel.findById(id).lean();
  const monthFull = (usage?.monthly ?? 0) >= monthly;
  return { ok: false, status: 'deferred', deferUntil: monthFull ? nextMonth : nextDay,
    error: 'resend' + (monthFull ? ' monthly' : ' daily') + ' sending budget reached.' };
}

export async function hasServiceWindow(phoneId: string, recipient: string) {
  // Leave time for network latency and clock skew before the 24-hour boundary.
  return Boolean(await ServiceWindowModel.exists({ _id: phoneId + ':' + recipient, expires: { $gt: new Date(Date.now() + 120000) } }));
}

export async function queueOverview() {
  const day = new Date().toISOString().slice(0, 10);
  const periods = await MessagingUsageModel.find({ _id: { $in: ['resend:', 'whatsapp:'].map(prefix => prefix + day.slice(0, 7)) } }).lean();
  const counts = (provider: string) => {
    const usage = periods.find(record => record._id === provider + ':' + day.slice(0, 7));
    return { daily: usage?.day === day ? usage.daily : 0, monthly: usage?.monthly ?? 0 };
  };
  return { limits: messagingLimits(), resend: counts('resend'), whatsapp: counts('whatsapp') };
}
