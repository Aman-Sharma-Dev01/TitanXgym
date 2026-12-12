import { drainDeliveries } from './deliveryWorker.ts';
import { runMarketing } from './marketingService.ts';
import cron from 'node-cron';
import { connectMongo, isMongoConnected } from '../db/mongo.ts';
import {
  GymSettingsModel,
  NotificationModel,
  NotificationTemplateModel,
  SchedulerRunModel,
  SubscriptionModel,
} from '../models/index.ts';
import { addDuration, computeSubscriptionState, getNowIST, getTodayIST } from '../utils/time.ts';
import {
  createInAppAlert,
  getEmailConfigStatus,
  interpolateTemplate,
  sendEmailMessage,
  sendWhatsAppMessage,
} from './messagingService.ts';
import { normalizeWhatsAppMessagingMode } from './whatsappMode.ts';

let cronTask: ReturnType<typeof cron.schedule> | null = null;
let isRunning = false;

export async function runDailyExpiryAndReminderJob(forceManual = false): Promise<{
  ran: boolean;
  dateIST: string;
  checkedSubscriptions: number;
  whatsappAttempted: number;
  emailAttempted: number;
  alertsCreated: number;
}> {
  const todayIST = getTodayIST();
  if (!isMongoConnected() || isRunning) {
    return {
      ran: false,
      dateIST: todayIST,
      checkedSubscriptions: 0,
      whatsappAttempted: 0,
      emailAttempted: 0,
      alertsCreated: 0,
    };
  }

  isRunning = true;
  let checkedSubscriptions = 0;
  let whatsappAttempted = 0;
  let emailAttempted = 0;
  let alertsCreated = 0;

  try {
    if (!forceManual) {
      const alreadyRan = await SchedulerRunModel.findOne({ run_date_ist: todayIST }).lean();
      if (alreadyRan) {
        return {
          ran: false,
          dateIST: todayIST,
          checkedSubscriptions: 0,
          whatsappAttempted: 0,
          emailAttempted: 0,
          alertsCreated: 0,
        };
      }
    }

    const subs = SubscriptionModel.find({ is_current: true })
      .select('member_db_id plan_name expiry_date pending_amount status_override')
      .populate('member_db_id', 'member_id full_name mobile email whatsapp_opt_in deleted_at')
      .lean().cursor({ batchSize: 100 });

    const templates = (await NotificationTemplateModel.find({ enabled: true }).lean()) as Array<{
      template_key: string;
      channel: 'whatsapp' | 'email';
      days_offset: number | null;
      meta_template_name: string | null;
      subject: string | null;
      body: string;
    }>;

    const emailConfig = await getEmailConfigStatus();
    const resendConfigured = emailConfig.configured && emailConfig.provider === 'resend';
    const settings = await GymSettingsModel.findOne({ singleton_key: 'default' })
      .select('whatsapp_phone_number_id whatsapp_waba_id whatsapp_messaging_mode')
      .lean();
    const phone = process.env.WHATSAPP_PHONE_NUMBER_ID || settings?.whatsapp_phone_number_id;
    const messagingMode = normalizeWhatsAppMessagingMode(settings?.whatsapp_messaging_mode);
    const waConfigured = messagingMode === 'automatic' && phone && process.env.WHATSAPP_ACCESS_TOKEN &&
      (process.env.WHATSAPP_WABA_ID || settings?.whatsapp_waba_id);
    const validUntil = new Date(addDuration(todayIST, 1, 'days') + 'T00:00:00+05:30');
    for await (const raw of subs) {
      const mem = raw.member_db_id as Record<string, unknown> | null;
      if (!mem || mem.deleted_at) continue;

      const subId = String(raw._id);
      const memberDbId = String(mem._id);
      const memberId = String(mem.member_id);
      const fullName = String(mem.full_name);
      const mobile = String(mem.mobile);
      const email = mem.email ? String(mem.email) : null;
      const optIn = Boolean(mem.whatsapp_opt_in);
      const planName = String(raw.plan_name);
      const expiryDate = String(raw.expiry_date);
      const pendingAmount = Number(raw.pending_amount || 0);
      const statusOverride = raw.status_override ? String(raw.status_override) : null;

      checkedSubscriptions++;
      const state = computeSubscriptionState(
        { expiry_date: expiryDate, pending_amount: pendingAmount, status_override: statusOverride },
        todayIST,
      );
      if (state.status === 'Suspended') continue;

      if (state.daysRemaining === 7 || state.daysRemaining === 3 || state.daysRemaining === 1) {
        const key = `in_app:expiring_${state.daysRemaining}d:${subId}:${expiryDate}`;
        const inserted = await createInAppAlert(
          'expiring_soon',
          `Expiring in ${state.daysRemaining} day${state.daysRemaining === 1 ? '' : 's'}`,
          `${fullName} (${memberId}) · ${planName} expires on ${expiryDate}.`,
          memberDbId,
          subId,
          key,
        );
        if (inserted) alertsCreated++;
      } else if (state.daysRemaining === 0 || state.daysRemaining === -1) {
        const key = `in_app:expired:${subId}:${expiryDate}`;
        const inserted = await createInAppAlert(
          'expired',
          state.daysRemaining === 0 ? 'Membership Expires Today' : 'Membership Expired',
          `${fullName} (${memberId}) · ${planName} ended on ${expiryDate}.`,
          memberDbId,
          subId,
          key,
        );
        if (inserted) alertsCreated++;
      }

      if (pendingAmount > 0) {
        const key = `in_app:pending:${subId}:${todayIST}`;
        const inserted = await createInAppAlert(
          'payment_pending',
          'Pending Payment Due',
          `${fullName} (${memberId}) has INR ${pendingAmount} pending.`,
          memberDbId,
          subId,
          key,
        );
        if (inserted) alertsCreated++;
      }

      const matching = templates.filter(t => t.days_offset === state.daysRemaining);
      if (!matching.length) continue;
      const type = state.daysRemaining === -1 ? 'expired_1d' : 'expiry_' + state.daysRemaining + 'd';
      const suffix = [type, subId, expiryDate].join(':');
      const dedupeKey = 'reminder:' + suffix;
      // Respect reminders already scheduled by a previous release.
      const emailDedupeKey = 'scheduled:email:' + suffix;
      const whatsappDedupeKey = 'scheduled:whatsapp:' + suffix;
      if (await NotificationModel.exists({ dedupe_key: { $in: [
        dedupeKey,
        'email:' + suffix,
        'whatsapp:' + suffix,
        emailDedupeKey,
        whatsappDedupeKey,
      ] } })) continue;
      const ctx = { member_name: fullName, member_id: memberId, expiry_date: expiryDate,
        days_remaining: state.daysRemaining, plan_name: planName };
      const mail = matching.find(t => t.channel === 'email');
      const emailValidUntil = new Date(addDuration(todayIST, 2, 'days') + 'T00:00:00+05:30');
      const emailJob = email && resendConfigured && mail ? {
        memberDbId, subscriptionId: subId, validUntil: emailValidUntil, type, dedupeKey: emailDedupeKey, toEmail: email,
        subject: interpolateTemplate(mail.subject || 'TITAN X Membership Reminder', ctx),
        bodyText: interpolateTemplate(mail.body, ctx), title: `Email Reminder (${memberId})` } : undefined;
      const wa = waConfigured ? matching.find(t => t.channel === 'whatsapp' && t.meta_template_name) : undefined;
      const canUseWhatsApp = wa && optIn && waConfigured;
      if (wa && optIn && waConfigured && !canUseWhatsApp) {
        await NotificationModel.updateOne({ dedupe_key: whatsappDedupeKey }, { $setOnInsert: {
          type, channel: 'whatsapp', member_db_id: memberDbId, subscription_id: subId, status: 'skipped',
          title: `WhatsApp Reminder (${memberId})`, message: interpolateTemplate(wa.body, ctx),
          error_message: 'No free WhatsApp service window.',
        } }, { upsert: true });
      } else if (canUseWhatsApp && wa) {
        const result = await sendWhatsAppMessage({ memberDbId, subscriptionId: subId, validUntil, type,
          dedupeKey: whatsappDedupeKey, mobile, optIn, messageBody: interpolateTemplate(wa.body, ctx),
          templateParams: type === 'expired_1d' ? [fullName, expiryDate] : [fullName, expiryDate, String(state.daysRemaining)],
          title: `WhatsApp Reminder (${memberId})`,
          allowPaidTemplate: true,
        });
        if ('inserted' in result && result.inserted) whatsappAttempted++;
      }
      if (emailJob) {
        const result = await sendEmailMessage(emailJob);
        if ('inserted' in result && result.inserted) emailAttempted++;
      }
    }

    const summary = JSON.stringify({
      checkedSubscriptions,
      whatsappAttempted,
      emailAttempted,
      alertsCreated,
    });

    await SchedulerRunModel.updateOne(
      { run_date_ist: todayIST },
      { $set: { status: 'completed', summary, ran_at: new Date() } },
      { upsert: true },
    );

    return {
      ran: true,
      dateIST: todayIST,
      checkedSubscriptions,
      whatsappAttempted,
      emailAttempted,
      alertsCreated,
    };
  } finally {
    isRunning = false;
  }
}

async function scheduleReminders() {
  const settings = await GymSettingsModel.findOne({ singleton_key: 'default' }).select('reminder_hour_ist').lean();
  if (getNowIST().hour >= (settings?.reminder_hour_ist ?? 9)) await runDailyExpiryAndReminderJob();
}

const runningTasks = new Map<() => Promise<void>, Promise<void>>();
let stopping = false;
export async function schedulerTick() {
  if (stopping) return;
  const connected = await connectMongo();
  if (!connected || stopping) return;
  const started = [];
  for (const work of [scheduleReminders, drainDeliveries, runMarketing]) {
    if (runningTasks.has(work)) continue;
    const task = work().finally(() => runningTasks.delete(work));
    runningTasks.set(work, task);
    started.push(task);
  }
  await Promise.all(started);
}

let startupTick: ReturnType<typeof setTimeout>;
export function startScheduler(): void {
  stopping = false;
  cronTask?.stop();
  const tick = () => schedulerTick().catch(() => console.error('Notification scheduler tick failed'));
  cronTask = cron.schedule('* * * * *', tick, { timezone: 'Asia/Kolkata' });
  startupTick = setTimeout(tick, 1000).unref();
}

export async function stopScheduler() {
  stopping = true;
  clearTimeout(startupTick);
  await cronTask?.stop();
  await Promise.allSettled(runningTasks.values());
}
