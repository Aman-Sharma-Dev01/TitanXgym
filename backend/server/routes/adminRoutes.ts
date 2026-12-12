import { route, mutation } from '../services/http.ts';
import { randomBytes } from 'node:crypto';
import { getAudienceMembers } from '../services/audience.ts';
import mongoose from 'mongoose';
import { Router } from 'express';
import {
  connectMongo,
  escapeRegex,
  generateNextMemberId,
  generateReceiptNumber,
  isMongoConnected,
} from '../db/mongo.ts';
import {
  BroadcastModel,
  ContactInquiryModel,
  DeviceIntegrationModel,
  GymSettingsModel,
  ManualWhatsAppActivityModel,
  ManualWhatsAppTemplateModel,
  MemberModel,
  MembershipPlanModel,
  NotificationModel,
  NotificationTemplateModel,
  PaymentModel,
  SchedulerRunModel,
  SubscriptionModel,
} from '../models/index.ts';
import { requireAuth, requireRole, type AuthenticatedRequest } from '../services/authService.ts';
import {
  buildExportDataset,
  generateAnalyticsWorkbookBuffer,
  generateCsvString,
  generateCustomExcelBuffer,
  generateXlsxBuffer,
  type AnalyticsSheetKey,
  type ExportType,
} from '../services/exportService.ts';
import { getAnalyticsReport } from '../services/analyticsService.ts';
import {
  generateBulkImportTemplateBuffer,
  parseAndImportMembersExcel,
} from '../services/importService.ts';
import {
  createInAppAlert,
  getEmailConfigStatus,
  getWhatsAppConfigStatus,
  interpolateTemplate,
  sendEmailMessage,
  sendWhatsAppMessage,
} from '../services/messagingService.ts';
import { runDailyExpiryAndReminderJob } from '../services/schedulerService.ts';
import { queueOverview } from '../services/deliveryPolicy.ts';
import { generatePaymentReceiptPdf } from '../services/receiptService.ts';
import { addDuration, computeSubscriptionState, getTodayIST } from '../utils/time.ts';
import { manualWhatsAppTemplateDefaults } from '../services/manualWhatsAppDefaults.ts';
import {
  normalizeWhatsAppMessagingMode,
  normalizeWhatsAppPhone,
  type WhatsAppMessagingMode,
} from '../services/whatsappMode.ts';

const manualWhatsAppMessageTypes = [
  'welcome',
  'expiry_soon',
  'expired',
  'expired_renewal',
  'renewal_confirmation',
  'payment_confirmation',
  'pending_payment',
  'custom',
] as const;

function isManualWhatsAppMessageType(value: unknown): value is (typeof manualWhatsAppMessageTypes)[number] {
  return typeof value === 'string' && manualWhatsAppMessageTypes.includes(value as (typeof manualWhatsAppMessageTypes)[number]);
}

export const adminRouter = Router();
adminRouter.use(requireAuth);
adminRouter.use(route(async (_req, res, next) => {
  if (!isMongoConnected() && process.env.MONGODB_URI?.trim()) {
    await connectMongo();
  }
  if (!isMongoConnected()) {
    res.status(503).json({
      error: 'MongoDB is not connected. Configure MONGODB_URI in Secrets or .env.',
    });
    return;
  }
  next();
}));

function validDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
}

function isValidObjectId(id: string): boolean {
  return mongoose.Types.ObjectId.isValid(id);
}

function getLast6MonthKeys(todayIST: string): string[] {
  const [yStr, mStr] = todayIST.split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  const keys: string[] = [];
  for (let i = 5; i >= 0; i--) {
    let tm = m - i;
    let ty = y;
    while (tm <= 0) {
      tm += 12;
      ty -= 1;
    }
    keys.push(`${ty}-${String(tm).padStart(2, '0')}`);
  }
  return keys;
}

function formatMonthLabel(monthKey: string): string {
  const [y, m] = monthKey.split('-');
  const d = new Date(Date.UTC(Number(y), Number(m) - 1, 1));
  return d.toLocaleDateString('en-IN', { month: 'short', year: '2-digit', timeZone: 'UTC' });
}

// 1. DASHBOARD ANALYTICS & GLOBAL SEARCH
adminRouter.get('/dashboard', route(async (_req, res) => {
  const todayIST = getTodayIST();
  const members = (await MemberModel.find({ deleted_at: null }).select('member_id full_name mobile registration_date').sort({ _id: -1 }).lean()) as Array<
    Record<string, unknown>
  >;
  const currentSubs = (await SubscriptionModel.find({ is_current: true }).select('member_db_id expiry_date pending_amount status_override plan_name').lean()) as Array<
    Record<string, unknown>
  >;
  const subMap = new Map(currentSubs.map((s) => [String(s.member_db_id), s]));

  let activeMembers = 0;
  let expiredMembers = 0;
  let expiringSoon = 0;
  let todaysRegistrations = 0;
  const planCounts: Record<string, number> = {};

  for (const m of members) {
    if (String(m.registration_date) === todayIST) todaysRegistrations++;
    const sub = subMap.get(String(m._id));
    if (!sub?.expiry_date) continue;

    const state = computeSubscriptionState(
      {
        expiry_date: String(sub.expiry_date),
        pending_amount: Number(sub.pending_amount || 0),
        status_override: sub.status_override ? String(sub.status_override) : null,
      },
      todayIST,
    );

    if (state.status === 'Active' || state.status === 'Pending Payment') {
      activeMembers++;
    } else if (state.status === 'Expiring Soon') {
      activeMembers++;
      expiringSoon++;
    } else if (state.status === 'Expired') {
      expiredMembers++;
    }

    const pName = String(sub.plan_name || 'Custom');
    planCounts[pName] = (planCounts[pName] || 0) + 1;
  }

  const revAgg = await PaymentModel.aggregate([
    { $group: { _id: null, total: { $sum: '$amount' } } },
  ]);
  const totalRevenue = Number(revAgg[0]?.total || 0);

  const activeMemberIds = new Set(members.map((m) => String(m._id)));
  const pendingSubs = (await SubscriptionModel.find({ pending_amount: { $gt: 0 } }).select('pending_amount member_db_id').lean()) as Array<
    Record<string, unknown>
  >;
  let pendingPayments = 0;
  for (const s of pendingSubs) {
    if (activeMemberIds.has(String(s.member_db_id))) {
      pendingPayments += Number(s.pending_amount || 0);
    }
  }

  const unreadNotifications = await NotificationModel.countDocuments({
    channel: 'in_app',
    status: 'unread',
  });

  const monthKeys = getLast6MonthKeys(todayIST);
  const revByMonthAgg = await PaymentModel.aggregate([
    { $match: { payment_date: { $gte: monthKeys[0] + '-01' } } },
    {
      $group: {
        _id: { $substr: ['$payment_date', 0, 7] },
        total: { $sum: '$amount' },
      },
    },
  ]);
  const revMap = new Map(revByMonthAgg.map((r) => [String(r._id), Number(r.total || 0)]));

  const regByMonthAgg = await MemberModel.aggregate([
    { $match: { deleted_at: null, registration_date: { $gte: monthKeys[0] + '-01' } } },
    {
      $group: {
        _id: { $substr: ['$registration_date', 0, 7] },
        cnt: { $sum: 1 },
      },
    },
  ]);
  const regMap = new Map(regByMonthAgg.map((r) => [String(r._id), Number(r.cnt || 0)]));

  const monthlyRevenue = monthKeys.map((k) => ({
    month: formatMonthLabel(k),
    revenue: revMap.get(k) || 0,
  }));

  const registrationTrend = monthKeys.map((k) => ({
    month: formatMonthLabel(k),
    registrations: regMap.get(k) || 0,
  }));

  const membershipDistribution = Object.entries(planCounts).map(([name, value]) => ({
    name,
    value,
  }));

  const expiredVsActive = [
    { name: 'Active', count: activeMembers },
    { name: 'Expired', count: expiredMembers },
  ];

  const recentPaymentsRaw = (await PaymentModel.find()
    .populate('member_db_id', 'member_id full_name')
    .populate('subscription_id', 'plan_name')
    .sort({ payment_date: -1, _id: -1 })
    .limit(6)
    .lean()) as Array<Record<string, unknown>>;

  const recentPayments = recentPaymentsRaw
    .filter((p) => p.member_db_id)
    .map((p) => {
      const mem = p.member_db_id as Record<string, unknown>;
      const sub = p.subscription_id as Record<string, unknown> | null;
      return {
        id: String(p._id),
        receipt_number: String(p.receipt_number),
        amount: Number(p.amount),
        payment_method: String(p.payment_method),
        payment_date: String(p.payment_date),
        member_id: String(mem.member_id),
        full_name: String(mem.full_name),
        plan_name: String(sub?.plan_name || '—'),
      };
    });

  const recentRegistrations = members.slice(0, 6).map((m) => {
    const sub = subMap.get(String(m._id));
    return {
      id: String(m._id),
      member_id: String(m.member_id),
      full_name: String(m.full_name),
      mobile: String(m.mobile),
      registration_date: String(m.registration_date),
      plan_name: String(sub?.plan_name || 'No Plan'),
      status: sub?.expiry_date
        ? computeSubscriptionState(
            {
              expiry_date: String(sub.expiry_date),
              pending_amount: Number(sub.pending_amount || 0),
              status_override: sub.status_override ? String(sub.status_override) : null,
            },
            todayIST,
          ).status
        : 'No Plan',
    };
  });

  res.json({
    kpis: {
      totalMembers: members.length,
      activeMembers,
      expiredMembers,
      expiringSoon,
      todaysRegistrations,
      totalRevenue,
      pendingPayments,
      unreadNotifications,
    },
    charts: {
      monthlyRevenue,
      membershipDistribution,
      registrationTrend,
      expiredVsActive,
    },
    recentPayments,
    recentRegistrations,
  });
}));

adminRouter.get('/search', route(async (req, res) => {
  const q = String(req.query.q || '').trim();
  if (!q) {
    res.json({ members: [], payments: [] });
    return;
  }
  const regex = new RegExp(escapeRegex(q), 'i');

  const membersRaw = (await MemberModel.find({
    deleted_at: null,
    $or: [{ full_name: regex }, { mobile: regex }, { member_id: regex }],
  })
    .sort({ _id: -1 })
    .limit(8)
    .lean()) as Array<Record<string, unknown>>;

  const members = membersRaw.map((m) => ({
    id: String(m._id),
    member_id: m.member_id,
    full_name: m.full_name,
    mobile: m.mobile,
    email: m.email,
  }));

  const paymentsRaw = (await PaymentModel.find()
    .populate('member_db_id')
    .sort({ _id: -1 })
    .limit(50)
    .lean()) as Array<Record<string, unknown>>;

  const payments = paymentsRaw
    .filter((p) => {
      const mem = p.member_db_id as Record<string, unknown> | null;
      if (!mem) return false;
      return (
        regex.test(String(p.receipt_number)) ||
        regex.test(String(mem.full_name)) ||
        regex.test(String(mem.member_id))
      );
    })
    .slice(0, 5)
    .map((p) => {
      const mem = p.member_db_id as Record<string, unknown>;
      return {
        id: String(p._id),
        receipt_number: p.receipt_number,
        amount: p.amount,
        payment_date: p.payment_date,
        member_id: mem.member_id,
        full_name: mem.full_name,
      };
    });

  res.json({ members, payments });
}));

// 2. MEMBERS MANAGEMENT
adminRouter.get('/members', route(async (req, res) => {
  const search = String(req.query.search || '').trim().toLowerCase();
  const statusFilter = String(req.query.status || 'all');
  const todayIST = getTodayIST();

  const members = (await MemberModel.find({ deleted_at: null }).sort({ _id: -1 }).lean()) as Array<
    Record<string, unknown>
  >;
  const currentSubs = (await SubscriptionModel.find({ is_current: true }).lean()) as Array<
    Record<string, unknown>
  >;
  const subMap = new Map(currentSubs.map((s) => [String(s.member_db_id), s]));

  const enriched = members
    .map((m) => {
      const sub = subMap.get(String(m._id));
      const hasSub = Boolean(sub?.expiry_date);
      const state = hasSub
        ? computeSubscriptionState(
            {
              expiry_date: String(sub!.expiry_date),
              pending_amount: Number(sub!.pending_amount || 0),
              status_override: sub!.status_override ? String(sub!.status_override) : null,
            },
            todayIST,
          )
        : { status: 'No Plan' as const, daysRemaining: 0, hasPendingPayment: false };

      return {
        id: String(m._id),
        member_id: String(m.member_id),
        full_name: String(m.full_name),
        mobile: String(m.mobile),
        email: m.email ? String(m.email) : null,
        gender: m.gender ? String(m.gender) : null,
        dob: m.dob ? String(m.dob) : null,
        address: m.address ? String(m.address) : null,
        photo_url: m.photo_url ? String(m.photo_url) : null,
        emergency_contact: m.emergency_contact ? String(m.emergency_contact) : null,
        registration_date: String(m.registration_date),
        whatsapp_opt_in: Boolean(m.whatsapp_opt_in),
        notes: m.notes ? String(m.notes) : null,
        subscription_id: sub ? String(sub._id) : null,
        plan_id: sub?.plan_id ? String(sub.plan_id) : null,
        plan_name: sub?.plan_name ? String(sub.plan_name) : null,
        start_date: sub?.start_date ? String(sub.start_date) : null,
        expiry_date: sub?.expiry_date ? String(sub.expiry_date) : null,
        total_fee: sub?.total_fee !== undefined ? Number(sub.total_fee) : null,
        amount_paid: sub?.amount_paid !== undefined ? Number(sub.amount_paid) : null,
        pending_amount: sub?.pending_amount !== undefined ? Number(sub.pending_amount) : null,
        payment_method: sub?.payment_method ? String(sub.payment_method) : null,
        status_override: sub?.status_override ? String(sub.status_override) : null,
        computed_status: state.status,
        days_remaining: state.daysRemaining,
        has_pending_payment: state.hasPendingPayment,
      };
    })
    .filter((m) => {
      if (search) {
        const hay = `${m.member_id} ${m.full_name} ${m.mobile} ${m.email || ''}`.toLowerCase();
        if (!hay.includes(search)) return false;
      }
      if (statusFilter !== 'all') {
        if (statusFilter === 'Pending Payment') return m.has_pending_payment;
        if (m.computed_status !== statusFilter) return false;
      }
      return true;
    });

  res.json({ members: enriched });
}));

adminRouter.get('/members/:id', route(async (req, res) => {
  const { id } = req.params;
  if (!isValidObjectId(id)) {
    res.status(404).json({ error: 'Member not found' });
    return;
  }

  const member = (await MemberModel.findOne({ _id: id, deleted_at: null }).lean()) as Record<
    string,
    unknown
  > | null;
  if (!member) {
    res.status(404).json({ error: 'Member not found' });
    return;
  }

  const todayIST = getTodayIST();
  const subsRaw = (await SubscriptionModel.find({ member_db_id: id }).sort({ _id: -1 }).lean()) as Array<
    Record<string, unknown>
  >;
  const subscriptions = subsRaw.map((s) => ({
    id: String(s._id),
    member_db_id: String(s.member_db_id),
    plan_id: s.plan_id ? String(s.plan_id) : null,
    plan_name: s.plan_name,
    start_date: s.start_date,
    expiry_date: s.expiry_date,
    total_fee: s.total_fee,
    amount_paid: s.amount_paid,
    pending_amount: s.pending_amount,
    payment_method: s.payment_method,
    status_override: s.status_override,
    is_current: s.is_current ? 1 : 0,
    notes: s.notes,
    ...computeSubscriptionState(
      {
        expiry_date: String(s.expiry_date),
        pending_amount: Number(s.pending_amount || 0),
        status_override: s.status_override ? String(s.status_override) : null,
      },
      todayIST,
    ),
  }));

  const paymentsRaw = (await PaymentModel.find({ member_db_id: id })
    .populate('subscription_id')
    .sort({ payment_date: -1, _id: -1 })
    .lean()) as Array<Record<string, unknown>>;

  const payments = paymentsRaw.map((p) => {
    const sub = p.subscription_id as Record<string, unknown> | null;
    return {
      id: String(p._id),
      member_db_id: String(p.member_db_id),
      subscription_id: sub ? String(sub._id) : '',
      receipt_number: p.receipt_number,
      amount: p.amount,
      payment_method: p.payment_method,
      payment_date: p.payment_date,
      reference_id: p.reference_id,
      notes: p.notes,
      plan_name: sub?.plan_name || '—',
      expiry_date: sub?.expiry_date ? String(sub.expiry_date) : null,
    };
  });

  const notificationsRaw = (await NotificationModel.find({ member_db_id: id })
    .sort({ created_at: -1 })
    .limit(30)
    .lean()) as Array<Record<string, unknown>>;

  const notifications = notificationsRaw.map((n) => ({
    id: String(n._id),
    type: n.type,
    channel: n.channel,
    title: n.title,
    message: n.message,
    status: n.status,
    external_message_id: n.external_message_id,
    error_message: n.error_message,
    created_at: n.created_at,
  }));

  res.json({
    member: {
      id: String(member._id),
      member_id: member.member_id,
      full_name: member.full_name,
      mobile: member.mobile,
      email: member.email,
      gender: member.gender,
      dob: member.dob,
      address: member.address,
      photo_url: member.photo_url,
      emergency_contact: member.emergency_contact,
      registration_date: member.registration_date,
      whatsapp_opt_in: Boolean(member.whatsapp_opt_in),
      marketing_email_opt_in: Boolean(member.marketing_email_opt_in),
      notes: member.notes,
    },
    subscriptions,
    payments,
    notifications,
  });
}));

adminRouter.post('/members', mutation(async (req: AuthenticatedRequest, res) => {
  const body = req.body as Record<string, unknown>;
  const fullName = String(body.full_name || '').trim();
  if (body.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(body.email).trim())) {
    res.status(400).json({ error: 'Enter a valid member email address.' }); return;
  }
  const rawMobile = String(body.mobile || '').replace(/\D/g, '');
  const cleanMobile = rawMobile.length > 10 ? rawMobile.slice(-10) : rawMobile;

  if (fullName.length < 2) {
    res.status(400).json({ error: 'Full name is required.' });
    return;
  }
  if (cleanMobile.length !== 10) {
    res.status(400).json({ error: 'Valid 10-digit mobile number is required.' });
    return;
  }

  const dup = (await MemberModel.findOne({ mobile: cleanMobile, deleted_at: null }).lean()) as {
    member_id: string;
    full_name: string;
  } | null;

  if (dup) {
    res.status(409).json({
      error: `A member with mobile ${cleanMobile} already exists (${dup.member_id} – ${dup.full_name}).`,
    });
    return;
  }

  const todayIST = getTodayIST();
  const registrationDate = String(body.registration_date || todayIST);
  const startDate = String(body.start_date || registrationDate);
  const planIdStr = body.plan_id ? String(body.plan_id) : null;

  let planName = String(body.plan_name || '').trim();
  let expiryDate = String(body.expiry_date || '').trim();
  let totalFee = Number(body.total_fee ?? 0);

  if (planIdStr && isValidObjectId(planIdStr)) {
    const plan = (await MembershipPlanModel.findOne({ _id: planIdStr, deleted_at: null }).lean()) as {
      name: string;
      duration: number;
      duration_unit: 'days' | 'months' | 'years';
      price: number;
    } | null;

    if (!plan) {
      res.status(400).json({ error: 'Selected membership plan not found.' });
      return;
    }
    planName = plan.name;
    if (!expiryDate) {
      expiryDate = addDuration(startDate, plan.duration, plan.duration_unit);
    }
    if (body.total_fee === undefined || body.total_fee === '') {
      totalFee = Number(plan.price);
    }
  }

  if (!planName || !validDate(startDate) || !validDate(expiryDate) || expiryDate < startDate) {
    res.status(400).json({ error: 'Please select a membership plan and valid expiry date.' });
    return;
  }

  const amountPaid = Math.max(0, Number(body.amount_paid ?? 0));
  if (!Number.isFinite(totalFee) || totalFee < 0 || !Number.isFinite(amountPaid) || amountPaid > totalFee) {
    res.status(400).json({ error: 'Amount paid cannot exceed total fee.' });
    return;
  }

  const pendingAmount = Math.max(0, Number((totalFee - amountPaid).toFixed(2)));
  const paymentMethod = ['Cash', 'UPI', 'Bank Transfer', 'Other'].includes(String(body.payment_method))
    ? String(body.payment_method)
    : 'Cash';

  const memberId = await generateNextMemberId();
  const whatsappOptIn = body.whatsapp_opt_in === true;

  const createdMember = await MemberModel.create({
    member_id: memberId,
    full_name: fullName,
    mobile: cleanMobile,
    email: body.email ? String(body.email).trim() : null,
    gender: body.gender ? String(body.gender).trim() : null,
    dob: body.dob ? String(body.dob).trim() : null,
    address: body.address ? String(body.address).trim() : null,
    photo_url: body.photo_url ? String(body.photo_url).trim() : null,
    emergency_contact: body.emergency_contact ? String(body.emergency_contact).trim() : null,
    registration_date: registrationDate,
    whatsapp_opt_in: whatsappOptIn,
    marketing_email_opt_in: body.marketing_email_opt_in === true,
    notes: body.notes ? String(body.notes).trim() : null,
  });

  const createdSub = await SubscriptionModel.create({
    member_db_id: createdMember._id,
    plan_id: planIdStr && isValidObjectId(planIdStr) ? planIdStr : null,
    plan_name: planName,
    start_date: startDate,
    expiry_date: expiryDate,
    total_fee: totalFee,
    amount_paid: amountPaid,
    pending_amount: pendingAmount,
    payment_method: paymentMethod,
    is_current: true,
    notes: body.notes ? String(body.notes).trim() : null,
  });

  let initialReceiptNo: string | null = null;
  if (amountPaid > 0) {
    initialReceiptNo = await generateReceiptNumber();
    await PaymentModel.create({
      member_db_id: createdMember._id,
      subscription_id: createdSub._id,
      receipt_number: initialReceiptNo,
      amount: amountPaid,
      payment_method: paymentMethod,
      payment_date: todayIST,
      reference_id: body.reference_id ? String(body.reference_id).trim() : null,
      notes: 'Initial membership payment',
      created_by: req.admin?.email || 'admin',
    });
  }

  const initialReceiptPdf =
    initialReceiptNo && amountPaid > 0
      ? generatePaymentReceiptPdf({
          receiptNumber: initialReceiptNo,
          paymentDate: todayIST,
          memberId,
          memberName: fullName,
          mobile: cleanMobile,
          planName,
          paymentMethod,
          referenceId: body.reference_id ? String(body.reference_id).trim() : null,
          totalFee,
          amountPaid,
          pendingAmount,
          notes: 'Initial membership payment',
        })
      : null;

  await createInAppAlert(
    'new_member',
    'New Member Registered',
    `${fullName} (${memberId}) joined on ${planName}.`,
    String(createdMember._id),
    String(createdSub._id),
  );

  const memberEmail = createdMember.email ? String(createdMember.email).trim() : null;
  if (memberEmail) {
    const welcomeBody = [
      `Hello ${fullName}!`,
      '',
      `Welcome to TITAN X – Faridabad's Home of Strength!`,
      `Your membership (${memberId}) has been registered.`,
      '',
      `Plan: ${planName}`,
      `Start Date: ${startDate}`,
      `Expiry Date: ${expiryDate}`,
      `Total Fee: INR ${totalFee}`,
      `Amount Paid: INR ${amountPaid}`,
      initialReceiptNo ? `Receipt #: ${initialReceiptNo}` : null,
      pendingAmount > 0 ? `Pending Balance: INR ${pendingAmount}` : null,
      '',
      `Gym Hours: Mon–Sat 5:00 AM – 11:00 PM · Sun 2:00 PM – 11:00 PM`,
      `Thank you for training with us!`,
    ]
      .filter((line): line is string => line !== null)
      .join('\n');

    await sendEmailMessage({
      memberDbId: String(createdMember._id),
      subscriptionId: String(createdSub._id),
      toEmail: memberEmail,
      subject: `Welcome to TITAN X – Membership Confirmed (${memberId})`,
      bodyText: welcomeBody,
      attachments: initialReceiptPdf
        ? [{ filename: `${initialReceiptNo}.pdf`, content: initialReceiptPdf, contentType: 'application/pdf' }]
        : undefined,
      type: 'welcome',
      title: `Welcome Email (${memberId})`,
      dedupeKey: `email:welcome:${String(createdSub._id)}`,
    });
  }

  if (whatsappOptIn && initialReceiptNo) {
    await sendWhatsAppMessage({
      memberDbId: String(createdMember._id), subscriptionId: String(createdSub._id),
      mobile: cleanMobile, optIn: true, type: 'payment_receipt',
      title: 'Payment confirmation', messageBody: 'Receipt ' + initialReceiptNo,
      templateParams: [fullName, String(amountPaid), initialReceiptNo],
      dedupeKey: 'whatsapp:receipt:' + initialReceiptNo,
    });
  }

  res.status(201).json({
    id: String(createdMember._id),
    member_id: memberId,
    subscription_id: String(createdSub._id),
  });
}));

adminRouter.put('/members/:id', mutation(async (req, res) => {
  const { id } = req.params;
  if (!isValidObjectId(id)) {
    res.status(404).json({ error: 'Member not found' });
    return;
  }

  const body = req.body as Record<string, unknown>;
  const fullName = String(body.full_name || '').trim();
  if (body.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(body.email).trim())) {
    res.status(400).json({ error: 'Enter a valid member email address.' }); return;
  }
  const rawMobile = String(body.mobile || '').replace(/\D/g, '');
  const cleanMobile = rawMobile.length > 10 ? rawMobile.slice(-10) : rawMobile;

  if (fullName.length < 2 || cleanMobile.length !== 10) {
    res.status(400).json({ error: 'Valid full name and 10-digit mobile number are required.' });
    return;
  }

  const dup = await MemberModel.findOne({
    mobile: cleanMobile,
    _id: { $ne: id },
    deleted_at: null,
  }).lean();
  if (dup) {
    res.status(409).json({ error: 'Another member already uses this mobile number.' });
    return;
  }

  const updated = await MemberModel.findOneAndUpdate(
    { _id: id, deleted_at: null },
    {
      $set: {
        full_name: fullName,
        mobile: cleanMobile,
        email: body.email ? String(body.email).trim() : null,
        gender: body.gender ? String(body.gender).trim() : null,
        dob: body.dob ? String(body.dob).trim() : null,
        address: body.address ? String(body.address).trim() : null,
        photo_url: body.photo_url ? String(body.photo_url).trim() : null,
        emergency_contact: body.emergency_contact ? String(body.emergency_contact).trim() : null,
        whatsapp_opt_in: body.whatsapp_opt_in === true,
        ...(typeof body.marketing_email_opt_in === "boolean" ? { marketing_email_opt_in: body.marketing_email_opt_in } : {}),
        notes: body.notes ? String(body.notes).trim() : null,
      },
    },
  );

  if (!updated) {
    res.status(404).json({ error: 'Member not found' });
    return;
  }
  res.json({ ok: true });
}));

adminRouter.delete('/members/:id', mutation(async (req, res) => {
  const { id } = req.params;
  if (!isValidObjectId(id)) {
    res.status(404).json({ error: 'Member not found' });
    return;
  }
  const updated = await MemberModel.findOneAndUpdate(
    { _id: id, deleted_at: null },
    { $set: { deleted_at: new Date() } },
  );
  if (!updated) {
    res.status(404).json({ error: 'Member not found' });
    return;
  }
  res.json({ ok: true });
}));

// 3. MEMBERSHIP PLANS CRUD
adminRouter.get('/plans', route(async (_req, res) => {
  const plans = (
    await MembershipPlanModel.find({ deleted_at: null }).sort({ duration: 1, _id: -1 }).lean()
  ).map((p: Record<string, unknown>) => ({
    id: String(p._id),
    name: p.name,
    duration: p.duration,
    duration_unit: p.duration_unit,
    price: p.price,
    description: p.description,
    is_active: Boolean(p.is_active),
  }));
  res.json({ plans });
}));

adminRouter.post('/plans', mutation(async (req, res) => {
  const { name, duration, duration_unit, price, description, is_active } = req.body as {
    name?: string;
    duration?: number;
    duration_unit?: string;
    price?: number;
    description?: string;
    is_active?: boolean;
  };

  if (!name || !String(name).trim()) {
    res.status(400).json({ error: 'Plan name is required.' });
    return;
  }
  const dur = Number(duration);
  const prc = Number(price);
  if (!Number.isFinite(dur) || dur <= 0) {
    res.status(400).json({ error: 'Duration must be greater than zero.' });
    return;
  }
  if (!['days', 'months', 'years'].includes(String(duration_unit))) {
    res.status(400).json({ error: 'Duration unit must be days, months, or years.' });
    return;
  }
  if (!Number.isFinite(prc) || prc < 0) {
    res.status(400).json({ error: 'Valid plan price is required.' });
    return;
  }

  const created = await MembershipPlanModel.create({
    name: String(name).trim(),
    duration: dur,
    duration_unit: String(duration_unit),
    price: prc,
    description: description ? String(description).trim() : null,
    is_active: is_active !== false,
  });

  res.status(201).json({ id: String(created._id) });
}));

adminRouter.put('/plans/:id', mutation(async (req, res) => {
  const { id } = req.params;
  if (!isValidObjectId(id)) {
    res.status(404).json({ error: 'Plan not found' });
    return;
  }

  const { name, duration, duration_unit, price, description, is_active } = req.body as {
    name?: string;
    duration?: number;
    duration_unit?: string;
    price?: number;
    description?: string;
    is_active?: boolean;
  };

  if (!name || !String(name).trim() || Number(duration) <= 0 || Number(price) < 0) {
    res.status(400).json({ error: 'Valid plan name, duration, and price are required.' });
    return;
  }

  const updated = await MembershipPlanModel.findOneAndUpdate(
    { _id: id, deleted_at: null },
    {
      $set: {
        name: String(name).trim(),
        duration: Number(duration),
        duration_unit: ['days', 'months', 'years'].includes(String(duration_unit))
          ? String(duration_unit)
          : 'months',
        price: Number(price),
        description: description ? String(description).trim() : null,
        is_active: is_active !== false,
      },
    },
  );

  if (!updated) {
    res.status(404).json({ error: 'Plan not found' });
    return;
  }
  res.json({ ok: true });
}));

adminRouter.delete('/plans/:id', mutation(async (req, res) => {
  const { id } = req.params;
  if (!isValidObjectId(id)) {
    res.status(404).json({ error: 'Plan not found' });
    return;
  }
  const updated = await MembershipPlanModel.findOneAndUpdate(
    { _id: id, deleted_at: null },
    { $set: { deleted_at: new Date() } },
  );
  if (!updated) {
    res.status(404).json({ error: 'Plan not found' });
    return;
  }
  res.json({ ok: true });
}));

// 4. SUBSCRIPTIONS & RENEWAL WORKFLOW
adminRouter.get('/subscriptions', route(async (req, res) => {
  const todayIST = getTodayIST();
  const statusFilter = String(req.query.status || 'all');
  const planId = req.query.planId ? String(req.query.planId) : '';
  const paymentStatus = String(req.query.paymentStatus || 'all');
  const search = String(req.query.search || '').trim().toLowerCase();
  const expFrom = String(req.query.expFrom || '');
  const expTo = String(req.query.expTo || '');
  const regFrom = String(req.query.regFrom || '');
  const regTo = String(req.query.regTo || '');
  const includeHistory = req.query.history === 'true';

  const query = includeHistory ? {} : { is_current: true };
  const rows = (await SubscriptionModel.find(query)
    .populate('member_db_id')
    .sort({ expiry_date: 1, _id: -1 })
    .lean()) as Array<Record<string, unknown>>;

  const enriched = rows
    .filter((s) => {
      const mem = s.member_db_id as Record<string, unknown> | null;
      return Boolean(mem && !mem.deleted_at);
    })
    .map((s) => {
      const mem = s.member_db_id as Record<string, unknown>;
      const state = computeSubscriptionState(
        {
          expiry_date: String(s.expiry_date),
          pending_amount: Number(s.pending_amount || 0),
          status_override: s.status_override ? String(s.status_override) : null,
        },
        todayIST,
      );
      return {
        id: String(s._id),
        member_db_id: String(mem._id),
        member_id: String(mem.member_id),
        full_name: String(mem.full_name),
        mobile: String(mem.mobile),
        email: mem.email ? String(mem.email) : null,
        registration_date: String(mem.registration_date),
        whatsapp_opt_in: Boolean(mem.whatsapp_opt_in),
        plan_id: s.plan_id ? String(s.plan_id) : null,
        plan_name: String(s.plan_name),
        start_date: String(s.start_date),
        expiry_date: String(s.expiry_date),
        total_fee: Number(s.total_fee || 0),
        amount_paid: Number(s.amount_paid || 0),
        pending_amount: Number(s.pending_amount || 0),
        payment_method: String(s.payment_method),
        status_override: s.status_override ? String(s.status_override) : 'none',
        is_current: s.is_current ? 1 : 0,
        notes: s.notes ? String(s.notes) : null,
        computed_status: state.status,
        days_remaining: state.daysRemaining,
        has_pending_payment: state.hasPendingPayment,
      };
    })
    .filter((s) => {
      if (search) {
        const hay = `${s.member_id} ${s.full_name} ${s.mobile} ${s.plan_name}`.toLowerCase();
        if (!hay.includes(search)) return false;
      }
      if (planId && s.plan_id !== planId) return false;
      if (paymentStatus === 'paid' && s.pending_amount > 0) return false;
      if (paymentStatus === 'pending' && s.pending_amount <= 0) return false;
      if (expFrom && s.expiry_date < expFrom) return false;
      if (expTo && s.expiry_date > expTo) return false;
      if (regFrom && s.registration_date < regFrom) return false;
      if (regTo && s.registration_date > regTo) return false;

      if (statusFilter === 'all') return true;
      if (statusFilter === 'Active')
        return s.computed_status === 'Active' || s.computed_status === 'Pending Payment';
      if (statusFilter === 'Expiring Soon') return s.computed_status === 'Expiring Soon';
      if (statusFilter === 'Expiring in 7 Days')
        return s.days_remaining >= 0 && s.days_remaining <= 7 && s.computed_status !== 'Suspended';
      if (statusFilter === 'Expiring in 3 Days')
        return s.days_remaining >= 0 && s.days_remaining <= 3 && s.computed_status !== 'Suspended';
      if (statusFilter === 'Expiring Tomorrow')
        return s.days_remaining === 1 && s.computed_status !== 'Suspended';
      if (statusFilter === 'Expired') return s.computed_status === 'Expired';
      if (statusFilter === 'Pending Payment') return s.has_pending_payment;
      if (statusFilter === 'Suspended') return s.computed_status === 'Suspended';
      return true;
    });

  res.json({ subscriptions: enriched });
}));

adminRouter.post('/subscriptions/renew', mutation(async (req: AuthenticatedRequest, res) => {
  const body = req.body as Record<string, unknown>;
  const memberDbId = String(body.member_db_id || '');
  const planIdStr = body.plan_id ? String(body.plan_id) : null;

  if (!isValidObjectId(memberDbId)) {
    res.status(404).json({ error: 'Member not found' });
    return;
  }

  const member = (await MemberModel.findOne({ _id: memberDbId, deleted_at: null }).lean()) as {
    _id: unknown;
    member_id: string;
    full_name: string;
    mobile: string;
    email: string | null;
    whatsapp_opt_in: boolean;
  } | null;

  if (!member) {
    res.status(404).json({ error: 'Member not found' });
    return;
  }

  const todayIST = getTodayIST();
  const currentSub = (await SubscriptionModel.findOne({
    member_db_id: memberDbId,
    is_current: true,
  })
    .sort({ _id: -1 })
    .lean()) as { expiry_date: string } | null;

  let startDate = String(body.start_date || '').trim();
  if (!startDate) {
    if (currentSub && currentSub.expiry_date >= todayIST) {
      startDate = addDuration(currentSub.expiry_date, 1, 'days');
    } else {
      startDate = todayIST;
    }
  }

  let planName = String(body.plan_name || '').trim();
  let expiryDate = String(body.expiry_date || '').trim();
  let totalFee = Number(body.total_fee ?? 0);

  if (planIdStr && isValidObjectId(planIdStr)) {
    const plan = (await MembershipPlanModel.findOne({ _id: planIdStr, deleted_at: null }).lean()) as {
      name: string;
      duration: number;
      duration_unit: 'days' | 'months' | 'years';
      price: number;
    } | null;

    if (!plan) {
      res.status(400).json({ error: 'Membership plan not found' });
      return;
    }
    planName = plan.name;
    if (!expiryDate) {
      expiryDate = addDuration(startDate, plan.duration, plan.duration_unit);
    }
    if (body.total_fee === undefined || body.total_fee === '') {
      totalFee = Number(plan.price);
    }
  }

  if (!planName || !validDate(startDate) || !validDate(expiryDate) || expiryDate < startDate) {
    res.status(400).json({ error: 'Membership plan and expiry date are required.' });
    return;
  }

  const amountPaid = Math.max(0, Number(body.amount_paid ?? 0));
  if (!Number.isFinite(totalFee) || !Number.isFinite(amountPaid) || amountPaid > totalFee) {
    res.status(400).json({ error: 'Amount paid cannot exceed total fee.' });
    return;
  }
  const pendingAmount = Math.max(0, Number((totalFee - amountPaid).toFixed(2)));
  const paymentMethod = ['Cash', 'UPI', 'Bank Transfer', 'Other'].includes(String(body.payment_method))
    ? String(body.payment_method)
    : 'Cash';

  await SubscriptionModel.updateMany(
    { member_db_id: memberDbId, is_current: true },
    { $set: { is_current: false } },
  );

  const newSub = await SubscriptionModel.create({
    member_db_id: memberDbId,
    plan_id: planIdStr && isValidObjectId(planIdStr) ? planIdStr : null,
    plan_name: planName,
    start_date: startDate,
    expiry_date: expiryDate,
    total_fee: totalFee,
    amount_paid: amountPaid,
    pending_amount: pendingAmount,
    payment_method: paymentMethod,
    is_current: true,
    notes: body.notes ? String(body.notes).trim() : null,
  });

  const newSubId = String(newSub._id);
  let receiptNo: string | null = null;

  if (amountPaid > 0) {
    receiptNo = await generateReceiptNumber();
    await PaymentModel.create({
      member_db_id: memberDbId,
      subscription_id: newSub._id,
      receipt_number: receiptNo,
      amount: amountPaid,
      payment_method: paymentMethod,
      payment_date: todayIST,
      reference_id: body.reference_id ? String(body.reference_id).trim() : null,
      notes: `Renewal payment for ${planName}`,
      created_by: req.admin?.email || 'admin',
    });
  }

  const renewalReceiptPdf =
    receiptNo && amountPaid > 0
      ? generatePaymentReceiptPdf({
          receiptNumber: receiptNo,
          paymentDate: todayIST,
          memberId: member.member_id,
          memberName: member.full_name,
          mobile: member.mobile,
          planName,
          paymentMethod,
          referenceId: body.reference_id ? String(body.reference_id).trim() : null,
          totalFee,
          amountPaid,
          pendingAmount,
          notes: `Renewal payment for ${planName}`,
        })
      : null;

  await createInAppAlert(
    'subscription_renewed',
    'Subscription Renewed',
    `${member.full_name} (${member.member_id}) renewed ${planName} until ${expiryDate}.`,
    memberDbId,
    newSubId,
  );

  const waTpl = (await NotificationTemplateModel.findOne({
    template_key: 'renewal_confirmation',
    channel: 'whatsapp',
    enabled: true,
  }).lean()) as { meta_template_name: string | null; body: string } | null;

  if (waTpl && member.whatsapp_opt_in) {
    const msg = interpolateTemplate(waTpl.body, {
      member_name: member.full_name,
      member_id: member.member_id,
      plan_name: planName,
      expiry_date: expiryDate,
    });
    await sendWhatsAppMessage({
      memberDbId,
      subscriptionId: newSubId,
      mobile: member.mobile,
      optIn: true,
      messageBody: msg,
      metaTemplateName: waTpl.meta_template_name,
      templateParams: [member.full_name, planName, expiryDate],
      type: 'renewal_confirmation',
      title: `Renewal Confirmation (${member.member_id})`,
      dedupeKey: `whatsapp:renewal_confirmation:${newSubId}`,
    });
  }

  const emailTpl = (await NotificationTemplateModel.findOne({
    template_key: 'renewal_confirmation',
    channel: 'email',
    enabled: true,
  }).lean()) as { subject: string | null; body: string } | null;

  if (emailTpl && member.email) {
    const bodyText = interpolateTemplate(emailTpl.body, {
      member_name: member.full_name,
      member_id: member.member_id,
      plan_name: planName,
      expiry_date: expiryDate,
    });
    const subject = interpolateTemplate(emailTpl.subject || 'TITAN X Membership Renewed', {
      member_name: member.full_name,
      member_id: member.member_id,
      plan_name: planName,
      expiry_date: expiryDate,
    });
    await sendEmailMessage({
      memberDbId,
      subscriptionId: newSubId,
      toEmail: member.email,
      subject,
      bodyText,
      attachments: renewalReceiptPdf
        ? [{ filename: `${receiptNo}.pdf`, content: renewalReceiptPdf, contentType: 'application/pdf' }]
        : undefined,
      type: 'renewal_confirmation',
      title: `Renewal Email (${member.member_id})`,
      dedupeKey: `email:renewal_confirmation:${newSubId}`,
    });
  }

  res.status(201).json({ ok: true, subscription_id: newSubId, receipt_number: receiptNo });
}));

adminRouter.put('/subscriptions/:id', mutation(async (req, res) => {
  const { id } = req.params;
  if (!isValidObjectId(id)) {
    res.status(404).json({ error: 'Subscription not found' });
    return;
  }

  const existing = await SubscriptionModel.findById(id);
  if (!existing) {
    res.status(404).json({ error: 'Subscription not found' });
    return;
  }

  const { start_date, expiry_date, total_fee, status_override, notes } = req.body as {
    start_date?: string;
    expiry_date?: string;
    total_fee?: number;
    status_override?: string;
    notes?: string;
  };

  const fee = Number(total_fee);
  if (!validDate(String(start_date || '')) || !validDate(String(expiry_date || '')) || String(expiry_date) < String(start_date) || !Number.isFinite(fee) || fee < existing.amount_paid) {
    res.status(400).json({ error: 'Valid dates and total fee (>= amount already paid) are required.' });
    return;
  }

  existing.start_date = String(start_date);
  existing.expiry_date = String(expiry_date);
  existing.total_fee = fee;
  existing.pending_amount = Math.max(0, Number((fee - existing.amount_paid).toFixed(2)));
  existing.status_override = status_override === 'suspended' ? 'suspended' : 'none';
  existing.notes = notes ? String(notes) : null;
  await existing.save();

  res.json({ ok: true });
}));

// 5. PAYMENT MANAGEMENT
adminRouter.get('/payments', route(async (req, res) => {
  const search = String(req.query.search || '').trim().toLowerCase();
  const method = String(req.query.method || 'all');
  const fromDate = String(req.query.fromDate || '');
  const toDate = String(req.query.toDate || '');
  const minAmount = req.query.minAmount ? Number(req.query.minAmount) : null;
  const maxAmount = req.query.maxAmount ? Number(req.query.maxAmount) : null;

  const rows = (await PaymentModel.find()
    .populate('member_db_id')
    .populate('subscription_id')
    .sort({ payment_date: -1, _id: -1 })
    .lean()) as Array<Record<string, unknown>>;

  const mapped = rows
    .filter((p) => p.member_db_id)
    .map((p) => {
      const mem = p.member_db_id as Record<string, unknown>;
      const sub = p.subscription_id as Record<string, unknown> | null;
      return {
        id: String(p._id),
        member_db_id: String(mem._id),
        subscription_id: sub ? String(sub._id) : '',
        receipt_number: String(p.receipt_number),
        amount: Number(p.amount),
        payment_method: String(p.payment_method),
        payment_date: String(p.payment_date),
        reference_id: p.reference_id ? String(p.reference_id) : null,
        notes: p.notes ? String(p.notes) : null,
        member_id: String(mem.member_id),
        full_name: String(mem.full_name),
        mobile: String(mem.mobile),
        email: mem.email ? String(mem.email) : null,
        plan_name: String(sub?.plan_name || '—'),
        expiry_date: sub?.expiry_date ? String(sub.expiry_date) : null,
        whatsapp_opt_in: Boolean(mem.whatsapp_opt_in),
      };
    });

  const filtered = mapped.filter((p) => {
    if (search) {
      const hay = `${p.receipt_number} ${p.member_id} ${p.full_name} ${p.mobile} ${p.reference_id || ''}`.toLowerCase();
      if (!hay.includes(search)) return false;
    }
    if (method !== 'all' && p.payment_method !== method) return false;
    if (fromDate && p.payment_date < fromDate) return false;
    if (toDate && p.payment_date > toDate) return false;
    if (minAmount !== null && p.amount < minAmount) return false;
    if (maxAmount !== null && p.amount > maxAmount) return false;
    return true;
  });

  const todayIST = getTodayIST();
  const monthPrefix = todayIST.slice(0, 7);
  let todayCollection = 0;
  let monthCollection = 0;
  let filteredTotal = 0;

  for (const p of mapped) {
    if (p.payment_date === todayIST) todayCollection += p.amount;
    if (p.payment_date.startsWith(monthPrefix)) monthCollection += p.amount;
  }
  for (const p of filtered) {
    filteredTotal += p.amount;
  }

  res.json({
    payments: filtered,
    summary: { todayCollection, monthCollection, filteredTotal },
  });
}));

adminRouter.post('/payments', mutation(async (req: AuthenticatedRequest, res) => {
  const { subscription_id, amount, payment_method, payment_date, reference_id, notes, send_receipt } =
    req.body as {
      subscription_id?: string;
      amount?: number;
      payment_method?: string;
      payment_date?: string;
      reference_id?: string;
      notes?: string;
      send_receipt?: boolean;
    };

  if (!subscription_id || !isValidObjectId(String(subscription_id))) {
    res.status(404).json({ error: 'Subscription not found' });
    return;
  }

  const sub = await SubscriptionModel.findById(String(subscription_id)).populate('member_db_id');
  const mem = sub?.member_db_id as unknown as {
    _id: unknown;
    member_id: string;
    full_name: string;
    mobile: string;
    email: string | null;
    whatsapp_opt_in: boolean;
    deleted_at: Date | null;
  } | null;

  if (!sub || !mem || mem.deleted_at) {
    res.status(404).json({ error: 'Subscription not found' });
    return;
  }

  const amt = Number(amount);
  if (!Number.isFinite(amt) || amt <= 0) {
    res.status(400).json({ error: 'Payment amount must be greater than zero.' });
    return;
  }
  if (amt > sub.pending_amount) {
    res.status(400).json({ error: `Payment exceeds pending balance of INR ${sub.pending_amount}.` });
    return;
  }

  const safeMethod = ['Cash', 'UPI', 'Bank Transfer', 'Other'].includes(String(payment_method))
    ? String(payment_method)
    : 'Cash';
  const payDate = payment_date || getTodayIST();
  if (!validDate(payDate) || Math.abs(amt * 100 - Math.round(amt * 100)) > 0.000001) {
    res.status(400).json({ error: 'Enter a valid payment date and amount with at most two decimals.' }); return;
  }
  const receiptNumber = await generateReceiptNumber();

  const newPaid = Number((sub.amount_paid + amt).toFixed(2));
  const newPending = Math.max(0, Number((sub.total_fee - newPaid).toFixed(2)));

  const createdPayment = await PaymentModel.create({
    member_db_id: mem._id,
    subscription_id: sub._id,
    receipt_number: receiptNumber,
    amount: amt,
    payment_method: safeMethod,
    payment_date: payDate,
    reference_id: reference_id?.trim() || null,
    notes: notes?.trim() || null,
    created_by: req.admin?.email || 'admin',
  });

  sub.amount_paid = newPaid;
  sub.pending_amount = newPending;
  await sub.save();

  if (send_receipt !== false) {
    const paymentReceiptPdf = generatePaymentReceiptPdf({
      receiptNumber,
      paymentDate: payDate,
      memberId: mem.member_id,
      memberName: mem.full_name,
      mobile: mem.mobile,
      planName: sub.plan_name,
      paymentMethod: safeMethod,
      referenceId: reference_id?.trim() || null,
      totalFee: sub.total_fee,
      amountPaid: amt,
      pendingAmount: newPending,
      notes: notes?.trim() || null,
    });

    if (mem.email) {
      const tpl = (await NotificationTemplateModel.findOne({
        template_key: 'payment_receipt',
        channel: 'email',
      }).lean()) as { enabled: boolean; subject: string | null; body: string } | null;

      const bodyText = tpl
        ? interpolateTemplate(tpl.body, {
            member_name: mem.full_name,
            member_id: mem.member_id,
            plan_name: sub.plan_name,
            expiry_date: sub.expiry_date,
            amount_paid: amt,
            payment_date: payDate,
            receipt_number: receiptNumber,
          })
        : `Hello ${mem.full_name}!\n\nWe have received your payment of INR ${amt} on ${payDate}.\nReceipt #: ${receiptNumber}\nPlan: ${sub.plan_name}\nRemaining Balance: INR ${newPending}\n\nThank you,\nTITAN X – Faridabad's Home of Strength`;

      const subject = tpl
        ? interpolateTemplate(tpl.subject || 'TITAN X Payment Receipt', {
            member_name: mem.full_name,
            receipt_number: receiptNumber,
          })
        : `TITAN X Payment Receipt – ${receiptNumber}`;

      if (tpl?.enabled !== false) await sendEmailMessage({
        memberDbId: String(mem._id),
        subscriptionId: String(sub._id),
        toEmail: mem.email,
        subject,
        bodyText,
        attachments: [
          {
            filename: `${receiptNumber}.pdf`,
            content: paymentReceiptPdf,
            contentType: 'application/pdf',
          },
        ],
        type: 'payment_receipt',
        dedupeKey: 'email:receipt:' + receiptNumber,
        title: `Payment Receipt ${receiptNumber}`,
      });
    }

    if (mem.whatsapp_opt_in) {
      const waMsg = `Hello ${mem.full_name}!\n\nPayment received at TITAN X.\nReceipt #: ${receiptNumber}\nAmount Paid: INR ${amt}\nPlan: ${sub.plan_name}\nPending Balance: INR ${newPending}\n\nThank you!`;
      await sendWhatsAppMessage({
        memberDbId: String(mem._id),
        subscriptionId: String(sub._id),
        mobile: mem.mobile,
        optIn: true,
        messageBody: waMsg,
        templateParams: [mem.full_name, String(amt), receiptNumber],
        dedupeKey: 'whatsapp:receipt:' + receiptNumber,
        type: 'payment_receipt',
        title: `WhatsApp Receipt ${receiptNumber}`,
      });
    }
  }

  res.status(201).json({
    id: String(createdPayment._id),
    receipt_number: receiptNumber,
    pending_amount: newPending,
  });
}));

// 6. NOTIFICATIONS, REMINDERS & INTEGRATIONS
adminRouter.get('/notifications/summary', route(async (_req, res) => {
  const [count, notifications] = await Promise.all([
    NotificationModel.countDocuments({ channel: 'in_app', status: 'unread' }),
    NotificationModel.find({ channel: 'in_app' }).sort({ created_at: -1 }).limit(6).select('title message status created_at').lean(),
  ]);
  res.json({ count, notifications: notifications.map(n => ({ ...n, id: String(n._id) })) });
}));

adminRouter.get('/notifications', route(async (req, res) => {
  const channel = String(req.query.channel || 'all');
  const status = String(req.query.status || 'all');

  const query: Record<string, unknown> = {};
  if (channel === 'logs') {
    query.channel = { $in: ['whatsapp', 'email'] };
  } else if (channel !== 'all') {
    query.channel = channel;
  }
  if (status !== 'all') query.status = status;

  const rows = (await NotificationModel.find(query)
    .populate('member_db_id', 'member_id full_name mobile')
    .sort({ created_at: -1, _id: -1 })
    .limit(200)
    .lean()) as Array<Record<string, unknown>>;

  const notifications = rows.map((n) => {
    const mem = n.member_db_id as Record<string, unknown> | null;
    return {
      id: String(n._id),
      type: n.type,
      channel: n.channel,
      member_db_id: mem ? String(mem._id) : null,
      member_id: mem ? String(mem.member_id) : null,
      full_name: mem ? String(mem.full_name) : null,
      mobile: mem ? String(mem.mobile) : null,
      title: n.title,
      message: n.type === 'password_reset' ? 'Password reset requested' : n.message,
      status: n.status,
      external_message_id: n.external_message_id,
      error_message: n.error_message,
      retry_count: n.retry_count,
      due_at: n.due_at,
      sent_at: n.sent_at,
      created_at: n.created_at,
    };
  });

  res.json({
    notifications,
    ...(channel !== 'in_app' ? { dispatch: {
      ...await queueOverview(),
      whatsappQueued: await NotificationModel.countDocuments({ channel: 'whatsapp', status: 'queued' }),
      emailQueued: await NotificationModel.countDocuments({ channel: 'email', status: 'queued' }),
    } } : {}),
    whatsappStatus: await getWhatsAppConfigStatus(),
    emailStatus: await getEmailConfigStatus(),
  });
}));

adminRouter.post('/notifications/mark-read', mutation(async (req, res) => {
  const { id, all } = req.body as { id?: string; all?: boolean };
  if (all) {
    await NotificationModel.updateMany(
      { channel: 'in_app', status: 'unread' },
      { $set: { status: 'read' } },
    );
  } else if (id && isValidObjectId(String(id))) {
    await NotificationModel.updateOne(
      { _id: String(id), channel: 'in_app' },
      { $set: { status: 'read' } },
    );
  }
  res.json({ ok: true });
}));

adminRouter.delete('/notifications', mutation(async (req, res) => {
  const scope = String(req.query.scope || 'read');
  if (scope === 'all') {
    await NotificationModel.deleteMany({ channel: 'in_app' });
  } else {
    await NotificationModel.deleteMany({ channel: 'in_app', status: 'read' });
  }
  res.json({ ok: true });
}));

adminRouter.delete('/notifications/:id', mutation(async (req, res) => {
  const { id } = req.params;
  if (!isValidObjectId(id)) {
    res.status(404).json({ error: 'Notification not found' });
    return;
  }
  await NotificationModel.deleteOne({ _id: id, channel: 'in_app' });
  res.json({ ok: true });
}));

adminRouter.get('/notifications/broadcasts', route(async (_req, res) => {
  const [broadcastsRaw, allMembers] = await Promise.all([
    BroadcastModel.find().sort({ created_at: -1, _id: -1 }).limit(50).lean(),
    getAudienceMembers('all'),
  ]);

  const countGroup = (list: typeof allMembers) => ({
    total: list.length,
    email: list.filter((m) => m.marketing_email_opt_in && Boolean(m.email?.trim())).length,
  });

  res.json({
    broadcasts: (broadcastsRaw as Array<Record<string, unknown>>).map((b) => ({
      id: String(b._id),
      delivered_count: b.delivered_count, opened_count: b.opened_count, clicked_count: b.clicked_count,
      state: b.state, error_message: b.error_message, provider_id: b.provider_id,
      title: String(b.title),
      message: String(b.message),
      audience: String(b.audience),
      channels: (b.channels as string[]) || [],
      attachment_name: b.attachment_name ? String(b.attachment_name) : null,
      target_count: Number(b.target_count || 0),
      sent_count: Number(b.sent_count || 0),
      failed_count: Number(b.failed_count || 0),
      skipped_count: Number(b.skipped_count || 0),
      created_by: String(b.created_by || 'admin'),
      created_at: b.created_at,
    })),
    marketing: await GymSettingsModel.findOne({ singleton_key: 'default' }).select('resend_usage contacts_synced_at contact_sync_error').lean(),
    configured: Boolean(process.env.RESEND_API_KEY && process.env.RESEND_SEGMENT_ID && (await getEmailConfigStatus()).fromAddress),
    audienceCounts: {
      all: countGroup(allMembers),
      active: countGroup(
        allMembers.filter(
          (m) =>
            m.computed_status === 'Active' ||
            m.computed_status === 'Expiring Soon' ||
            m.computed_status === 'Pending Payment',
        ),
      ),
      expiring_soon: countGroup(allMembers.filter((m) => m.computed_status === 'Expiring Soon')),
      expired: countGroup(allMembers.filter((m) => m.computed_status === 'Expired')),
      pending_dues: countGroup(allMembers.filter((m) => m.pending_amount > 0)),
    },
  });
}));

adminRouter.post('/notifications/broadcast', requireRole('owner'), mutation(async (req: AuthenticatedRequest, res) => {
  const { title, message, audience = 'all', channels = ['email'], attachment } = req.body;
  if (typeof title !== 'string' || !title.trim() || title.length > 200 || typeof message !== 'string' ||
      !message.trim() || message.length > 20000 || !['all','active','expired','expiring_soon','pending_dues'].includes(audience) ||
      !Array.isArray(channels) || !channels.length || channels.some(c => !['in_app','email'].includes(c))) {
    res.status(400).json({ error: 'Choose an email or in-app channel, a valid audience, title and message.' }); return;
  }
  const email = channels.includes('email');
  if (email && (!process.env.RESEND_API_KEY || !process.env.RESEND_SEGMENT_ID || !(await getEmailConfigStatus()).fromAddress)) {
    res.status(400).json({ error: 'Configure the Resend sender and dedicated segment before sending.' }); return;
  }
  if (attachment && (!email || !process.env.PUBLIC_API_URL || typeof attachment.contentBase64 !== 'string' ||
      typeof attachment.filename !== 'string' || !attachment.filename.trim() || attachment.contentBase64.length > 6990508)) {
    res.status(400).json({ error: 'Email attachments require a public API URL and a file up to 5 MB.' }); return;
  }
  const members = await getAudienceMembers(audience);
  const eligible = new Set(members.filter(m => m.marketing_email_opt_in && m.email).map(m => m.email!.trim().toLowerCase()));
  if (email && !eligible.size) { res.status(400).json({ error: 'No selected members have opted in to marketing email.' }); return; }
  const created = await BroadcastModel.create({
    title: title.trim(), message: message.trim(), audience, channels, state: email ? 'queued' : 'completed',
    target_count: members.length, skipped_count: email ? members.length - eligible.size : 0,
    created_by: req.admin?.name, attachment_name: attachment?.filename,
    ...(attachment ? { attachment_token: randomBytes(32).toString('hex'), attachment_data: Buffer.from(attachment.contentBase64, 'base64') } : {}),
  });
  if (channels.includes('in_app')) await createInAppAlert('broadcast', title.trim(), message.trim());
  res.status(202).json({ ok: true, broadcast: { id: String(created._id), title: created.title, state: created.state } });
}));

adminRouter.get('/templates', route(async (_req, res) => {
  const rows = (await NotificationTemplateModel.find()
    .sort({ channel: 1, _id: 1 })
    .lean()) as Array<Record<string, unknown>>;
  res.json({
    templates: rows.map((t) => ({
      id: String(t._id),
      template_key: t.template_key,
      name: t.name,
      channel: t.channel,
      enabled: Boolean(t.enabled),
      days_offset: t.days_offset,
      meta_template_name: t.meta_template_name,
      subject: t.subject,
      body: t.body,
    })),
  });
}));

adminRouter.put('/templates/:id', requireRole('owner'), mutation(async (req, res) => {
  const { id } = req.params;
  if (!isValidObjectId(id)) {
    res.status(404).json({ error: 'Template not found' });
    return;
  }

  const { enabled, meta_template_name, subject, body } = req.body as {
    enabled?: boolean;
    meta_template_name?: string;
    subject?: string;
    body?: string;
  };
  if (!body || !String(body).trim()) {
    res.status(400).json({ error: 'Template message body is required.' });
    return;
  }

  await NotificationTemplateModel.updateOne(
    { _id: id },
    {
      $set: {
        enabled: enabled !== false,
        meta_template_name: meta_template_name?.trim() || null,
        subject: subject?.trim() || null,
        body: String(body).trim(),
      },
    },
  );
  res.json({ ok: true });
}));

adminRouter.post('/reminders/manual', mutation(async (req, res) => {
  const { member_db_id, channel, custom_message, reminder_type } = req.body as {
    member_db_id?: string;
    channel?: 'whatsapp' | 'email';
    custom_message?: string;
    reminder_type?: 'general' | 'due';
  };

  if (!member_db_id || !isValidObjectId(String(member_db_id))) {
    res.status(404).json({ error: 'Member not found' });
    return;
  }

  const member = (await MemberModel.findOne({ _id: String(member_db_id), deleted_at: null }).lean()) as {
    _id: unknown;
    member_id: string;
    full_name: string;
    mobile: string;
    email: string | null;
    whatsapp_opt_in: boolean;
  } | null;

  if (!member) {
    res.status(404).json({ error: 'Member not found' });
    return;
  }

  const currentSub = (await SubscriptionModel.findOne({
    member_db_id: member._id,
    is_current: true,
  }).lean()) as {
    _id: unknown;
    plan_name: string;
    expiry_date: string;
    pending_amount?: number;
  } | null;

  const pendingAmt = Number(currentSub?.pending_amount || 0);

  const isDueReminder = reminder_type === 'due';
  const defaultMsg =
    custom_message?.trim() ||
    (isDueReminder
      ? `Hello ${member.full_name}!\n\nThis is a friendly reminder from TITAN X to clear your pending membership due of INR ${pendingAmt.toLocaleString('en-IN')} for ${
          currentSub?.plan_name || 'your gym plan'
        } (${member.member_id}).\n\nPlease clear the balance at the front desk or call 9217258251.\n\nTITAN X – Faridabad's Home of Strength`
      : `Hello ${member.full_name}!\n\nThis is a reminder from TITAN X regarding your ${
          currentSub?.plan_name || 'gym'
        } membership${
          currentSub?.expiry_date ? ` (valid until ${currentSub.expiry_date})` : ''
        }.\n\nPlease contact us at 9217258251 for assistance.\n\nTITAN X – Faridabad's Home of Strength`);

  if (channel === 'email') {
    const result = await sendEmailMessage({
      memberDbId: String(member._id),
      subscriptionId: currentSub ? String(currentSub._id) : null,
      toEmail: member.email,
      dedupeKey: 'manual-email:' + (req.get('Idempotency-Key') || randomBytes(16).toString('hex')) + ':' + member._id,
      subject: isDueReminder
        ? `TITAN X Pending Fee Reminder (${member.member_id}) – INR ${pendingAmt.toLocaleString('en-IN')}`
        : `TITAN X Membership Update – ${member.member_id}`,
      bodyText: defaultMsg,
      type: isDueReminder ? 'due_reminder' : 'manual_reminder',
      title: isDueReminder
        ? `Due Reminder Email (${member.member_id})`
        : `Manual Email (${member.member_id})`,
    });
    res.status(result.ok ? 200 : 400).json(result);
    return;
  }

  res.status(400).json({ error: 'Manual reminders are available by email.' });
}));

adminRouter.post('/reminders/expired', requireRole('owner'), mutation(async (_req, res) => {
  const today = getTodayIST();
  const month = today.slice(0, 7);
  const [subscriptions, templates, emailConfig, whatsappConfig] = await Promise.all([
    SubscriptionModel.find({
      is_current: true,
      expiry_date: { $lt: today },
      status_override: { $ne: 'suspended' },
    })
      .select('member_db_id plan_name expiry_date')
      .populate('member_db_id', 'member_id full_name mobile email whatsapp_opt_in deleted_at')
      .lean(),
    NotificationTemplateModel.find({ template_key: 'expired_renewal', enabled: true }).lean(),
    getEmailConfigStatus(),
    getWhatsAppConfigStatus(),
  ]);
  const emailTemplate = templates.find(template => template.channel === 'email');
  const whatsappTemplate = templates.find(template => template.channel === 'whatsapp');
  let scanned = 0;
  let emailQueued = 0;
  let whatsappQueued = 0;
  let whatsappSkipped = 0;

  for (const raw of subscriptions) {
    const subscription = raw as Record<string, unknown>;
    const member = subscription.member_db_id as Record<string, unknown> | null;
    if (!member || member.deleted_at) continue;
    scanned++;

    const subscriptionId = String(subscription._id);
    const memberDbId = String(member._id);
    const memberId = String(member.member_id);
    const fullName = String(member.full_name);
    const expiryDate = String(subscription.expiry_date);
    const planName = String(subscription.plan_name);
    const context = { member_name: fullName, member_id: memberId, expiry_date: expiryDate, plan_name: planName };

    const emailKey = `expired_renewal:email:${month}:${subscriptionId}`;
    if (member.email && emailTemplate && emailConfig.configured && emailConfig.provider === 'resend' &&
        !await NotificationModel.exists({ dedupe_key: emailKey })) {
      const result = await sendEmailMessage({
        memberDbId,
        subscriptionId,
        toEmail: String(member.email),
        subject: interpolateTemplate(emailTemplate.subject || 'Renew Your TITAN X Membership', context),
        bodyText: interpolateTemplate(emailTemplate.body, context),
        type: 'expired_renewal',
        title: `Expired Membership Renewal (${memberId})`,
        dedupeKey: emailKey,
      });
      if ('inserted' in result && result.inserted) emailQueued++;
    }

    if (!member.whatsapp_opt_in) continue;
    const whatsappKey = `expired_renewal:whatsapp:${month}:${subscriptionId}`;
    if (await NotificationModel.exists({ dedupe_key: whatsappKey })) continue;
    if (whatsappTemplate?.meta_template_name && whatsappConfig.configured) {
      const result = await sendWhatsAppMessage({
        memberDbId,
        subscriptionId,
        mobile: String(member.mobile),
        optIn: true,
        messageBody: interpolateTemplate(whatsappTemplate.body, context),
        metaTemplateName: whatsappTemplate.meta_template_name,
        templateParams: [fullName, expiryDate],
        type: 'expired_renewal',
        title: `Expired Membership Renewal (${memberId})`,
        dedupeKey: whatsappKey,
        allowPaidTemplate: true,
      });
      if ('inserted' in result && result.inserted) whatsappQueued++;
    } else {
      const reason = !whatsappConfig.configured
        ? 'WhatsApp integration is not configured.'
        : 'Configure an approved Meta template for expired membership renewals.';
      const skipped = await NotificationModel.updateOne({ dedupe_key: whatsappKey }, { $setOnInsert: {
        type: 'expired_renewal',
        channel: 'whatsapp',
        member_db_id: memberDbId,
        subscription_id: subscriptionId,
        title: `Expired Membership Renewal (${memberId})`,
        message: whatsappTemplate?.body || 'Expired membership renewal reminder.',
        status: 'skipped',
        error_message: reason,
      } }, { upsert: true });
      if (skipped.upsertedCount) whatsappSkipped++;
    }
  }

  res.status(202).json({ ok: true, scanned, emailQueued, whatsappQueued, whatsappSkipped, monthlyLimit: true });
}));

adminRouter.post('/reminders/run-daily', route(async (_req, res) => {
  const result = await runDailyExpiryAndReminderJob(true);
  res.json(result);
}));

adminRouter.post('/emergency-closure', requireRole('owner'), mutation(async (req, res) => {
  const date = String(req.body?.date || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < getTodayIST() || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date) {
    res.status(400).json({ error: 'Choose today or a future closure date.' }); return;
  }
  const members = await MemberModel.find({ deleted_at: null, whatsapp_opt_in: true }).select('full_name mobile').lean();
  for (const member of members) {
    await sendWhatsAppMessage({ memberDbId: String(member._id), mobile: member.mobile, optIn: true,
      type: 'emergency_closure', title: 'Emergency gym closure', messageBody: 'Gym closed on ' + date,
      templateParams: [member.full_name, date], dedupeKey: 'whatsapp:closure:' + date + ':' + member._id });
  }
  res.status(202).json({ ok: true, eligible: members.length });
}));

adminRouter.post('/integrations/email/test', requireRole('owner'), route(async (req, res) => {
  const { email } = req.body as { email?: string };
  if (!email || !String(email).includes('@')) {
    res.status(400).json({ error: 'Enter a valid recipient email address.' });
    return;
  }
  const result = await sendEmailMessage({
    toEmail: String(email),
    subject: 'TITAN X Email Integration Test',
    bodyText: "This is a live test message from TITAN X – Faridabad's Home of Strength.",
    type: 'integration_test',
    title: 'Email Integration Test',
  });
  res.status(result.ok ? 200 : 400).json(result);
}));

// 8. DETAILED ANALYTICS & REPORTS / EXPORTS
adminRouter.get('/analytics', route(async (req, res) => {
  const report = await getAnalyticsReport({
    preset: req.query.preset ? String(req.query.preset) : undefined,
    fromDate: req.query.fromDate ? String(req.query.fromDate) : undefined,
    toDate: req.query.toDate ? String(req.query.toDate) : undefined,
  });
  res.json(report);
}));

adminRouter.get('/analytics/export', route(async (req, res) => {
  const report = await getAnalyticsReport({
    preset: req.query.preset ? String(req.query.preset) : undefined,
    fromDate: req.query.fromDate ? String(req.query.fromDate) : undefined,
    toDate: req.query.toDate ? String(req.query.toDate) : undefined,
  });
  const sheetsParam = req.query.sheets ? String(req.query.sheets) : '';
  const validSheets: AnalyticsSheetKey[] = [
    'summary',
    'daily',
    'plans',
    'payments',
    'new_members',
    'pending_dues',
  ];
  const selectedSheets = sheetsParam
    ? sheetsParam
        .split(',')
        .map((s) => s.trim() as AnalyticsSheetKey)
        .filter((s) => validSheets.includes(s))
    : undefined;

  const buffer = await generateAnalyticsWorkbookBuffer(report, selectedSheets);
  const filename = `titanx_analytics_${report.range.fromDate}_to_${report.range.toDate}.xlsx`;
  res.setHeader(
    'Content-Type',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  );
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(buffer);
}));

adminRouter.post('/exports/custom', route(async (req, res) => {
  const { datasetType, fromDate, toDate, search, columns, sheetTitle } = req.body as {
    datasetType?: ExportType;
    fromDate?: string;
    toDate?: string;
    search?: string;
    columns?: string[];
    sheetTitle?: string;
  };

  const validTypes: ExportType[] = [
    'all_members',
    'active_members',
    'expired_members',
    'expiring_soon',
    'subscription_history',
    'payments',
    'pending_dues',
    'daily_revenue',
    'monthly_revenue',
  ];
  const safeType = validTypes.includes(datasetType as ExportType)
    ? (datasetType as ExportType)
    : 'payments';

  const { buffer, filename } = await generateCustomExcelBuffer({
    datasetType: safeType,
    fromDate: fromDate?.trim() || undefined,
    toDate: toDate?.trim() || undefined,
    search: search?.trim() || undefined,
    columns: Array.isArray(columns) ? columns : undefined,
    sheetTitle,
  });

  res.setHeader(
    'Content-Type',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  );
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(buffer);
}));

adminRouter.get('/exports/preview', route(async (req, res) => {
  const type = String(req.query.type || 'all_members') as ExportType;
  const dataset = await buildExportDataset(type, {
    startDate: req.query.startDate ? String(req.query.startDate) : undefined,
    endDate: req.query.endDate ? String(req.query.endDate) : undefined,
    search: req.query.search ? String(req.query.search) : undefined,
  });
  res.json({
    sheetName: dataset.sheetName,
    columns: dataset.columns,
    totalRows: dataset.rows.length,
    previewRows: dataset.rows.slice(0, 50),
  });
}));

adminRouter.get('/exports/download', route(async (req, res) => {
  const type = String(req.query.type || 'all_members') as ExportType;
  const format = String(req.query.format || 'xlsx');
  const dataset = await buildExportDataset(type, {
    startDate: req.query.startDate ? String(req.query.startDate) : undefined,
    endDate: req.query.endDate ? String(req.query.endDate) : undefined,
    search: req.query.search ? String(req.query.search) : undefined,
  });

  const dateTag = getTodayIST();

  if (format === 'csv') {
    const csv = generateCsvString(dataset);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${dataset.filenamePrefix}_${dateTag}.csv"`);
    res.send(csv);
    return;
  }

  const buffer = await generateXlsxBuffer(dataset);
  res.setHeader(
    'Content-Type',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  );
  res.setHeader('Content-Disposition', `attachment; filename="${dataset.filenamePrefix}_${dateTag}.xlsx"`);
  res.send(buffer);
}));

adminRouter.get('/manual-whatsapp/config', route(async (_req, res) => {
  const [settings, templates] = await Promise.all([
    GymSettingsModel.findOne({ singleton_key: 'default' }).lean(),
    ManualWhatsAppTemplateModel.find().sort({ key: 1 }).lean(),
  ]);
  const byKey = new Map(templates.map((template) => [template.key, template]));
  res.json({
    mode: normalizeWhatsAppMessagingMode(settings?.whatsapp_messaging_mode),
    branding: {
      gym_name: settings?.gym_name || 'TITAN X',
      tagline: settings?.tagline || '',
      contact_number: settings?.contact_number || '',
      address: settings?.address || '',
    },
    templates: manualWhatsAppTemplateDefaults.map((fallback) => {
      const saved = byKey.get(fallback.key);
      return {
        key: fallback.key,
        name: saved?.name || fallback.name,
        body: saved?.body || fallback.body,
      };
    }),
  });
}));

adminRouter.put('/manual-whatsapp/mode', requireRole('owner'), mutation(async (req, res) => {
  const requestedMode = (req.body as Record<string, unknown>).mode;
  if (!['manual', 'automatic', 'disabled'].includes(String(requestedMode))) {
    res.status(400).json({ error: 'Choose manual, automatic, or disabled WhatsApp messaging.' });
    return;
  }
  const mode = requestedMode as WhatsAppMessagingMode;
  await GymSettingsModel.updateOne(
    { singleton_key: 'default' },
    { $set: { whatsapp_messaging_mode: mode } },
    { upsert: true },
  );
  if (mode !== 'automatic') {
    await NotificationModel.updateMany(
      { channel: 'whatsapp', status: 'queued' },
      {
        $set: { status: 'skipped', error_message: 'Automatic WhatsApp dispatch paused by the messaging mode.' },
        $unset: { payload: 1 },
      },
    );
  }
  res.json({ ok: true, mode });
}));

adminRouter.put('/manual-whatsapp/templates/:key', requireRole('owner'), mutation(async (req, res) => {
  const key = String(req.params.key);
  const fallback = manualWhatsAppTemplateDefaults.find((template) => template.key === key);
  const body = (req.body as Record<string, unknown>).body;
  if (!fallback || typeof body !== 'string' || !body.trim() || body.length > 4096) {
    res.status(400).json({ error: 'Enter a message template of 1–4096 characters.' });
    return;
  }
  const template = await ManualWhatsAppTemplateModel.findOneAndUpdate(
    { key },
    { $set: { name: fallback.name, body: body.trim() } },
    { upsert: true, new: true, setDefaultsOnInsert: true },
  ).lean();
  res.json({ template: { key, name: template?.name || fallback.name, body: template?.body || body.trim() } });
}));

adminRouter.get('/manual-whatsapp/history', route(async (req, res) => {
  const memberDbId = String(req.query.memberDbId || '');
  if (memberDbId && !isValidObjectId(memberDbId)) {
    res.status(400).json({ error: 'Invalid member reference.' });
    return;
  }
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
  const filter = memberDbId ? { member_db_id: memberDbId } : {};
  const activities = await ManualWhatsAppActivityModel.find(filter)
    .populate('admin_id', 'name email')
    .sort({ created_at: -1 })
    .limit(limit)
    .lean();
  res.json({
    activities: activities.map((activity) => {
      const admin = activity.admin_id as unknown as { _id: unknown; name: string; email: string } | null;
      return {
        ...activity,
        id: String(activity._id),
        member_db_id: String(activity.member_db_id),
        admin_id: admin ? String(admin._id) : String(activity.admin_id || ''),
        admin_name: admin?.name || 'Admin account unavailable',
      };
    }),
  });
}));

adminRouter.post('/manual-whatsapp/history', mutation(async (req: AuthenticatedRequest, res) => {
  const body = req.body as Record<string, unknown>;
  const memberDbId = String(body.member_db_id || '');
  const messageBody = typeof body.message_body === 'string' ? body.message_body.trim() : '';
  if (!isValidObjectId(memberDbId) || !isManualWhatsAppMessageType(body.message_type) ||
      !messageBody || messageBody.length > 4096) {
    res.status(400).json({ error: 'A valid member, message type, and message (up to 4096 characters) are required.' });
    return;
  }
  if (!req.admin?.id || !isValidObjectId(req.admin.id)) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  const [member, settings] = await Promise.all([
    MemberModel.findOne({ _id: memberDbId, deleted_at: null })
      .select('member_id full_name mobile whatsapp_opt_in')
      .lean(),
    GymSettingsModel.findOne({ singleton_key: 'default' }).select('whatsapp_messaging_mode').lean(),
  ]);
  if (!member) {
    res.status(404).json({ error: 'Member not found.' });
    return;
  }
  if (!member.whatsapp_opt_in) {
    res.status(403).json({ error: 'This member has not opted in to WhatsApp messages.' });
    return;
  }
  const phone = normalizeWhatsAppPhone(String(member.mobile || ''));
  if (!phone) {
    res.status(400).json({ error: 'This member does not have a valid WhatsApp phone number.' });
    return;
  }
  if (normalizeWhatsAppPhone(String(body.phone_number || '')) !== phone) {
    res.status(409).json({ error: 'The member phone number changed. Refresh the member details and try again.' });
    return;
  }
  const mode = normalizeWhatsAppMessagingMode(settings?.whatsapp_messaging_mode);
  if (mode === 'disabled') {
    res.status(409).json({ error: 'WhatsApp messaging is disabled in System Settings.' });
    return;
  }

  let subscriptionId: string | null = null;
  if (body.subscription_id) {
    const requestedId = String(body.subscription_id);
    if (!isValidObjectId(requestedId) ||
        !await SubscriptionModel.exists({ _id: requestedId, member_db_id: memberDbId })) {
      res.status(400).json({ error: 'The subscription does not belong to this member.' });
      return;
    }
    subscriptionId = requestedId;
  }
  if (body.message_type === 'expired_renewal') {
    if (!subscriptionId) {
      res.status(400).json({ error: 'An expired current membership is required for this message.' });
      return;
    }
    const expiredSubscription = await SubscriptionModel.findOne({
      _id: subscriptionId,
      member_db_id: memberDbId,
      is_current: true,
      expiry_date: { $lt: getTodayIST() },
      status_override: { $ne: 'suspended' },
    }).select('_id').lean();
    if (!expiredSubscription) {
      res.status(409).json({ error: 'This renewal reminder is only available for members with an expired current membership.' });
      return;
    }
  }
  let paymentId: string | null = null;
  if (body.payment_id) {
    const requestedId = String(body.payment_id);
    if (!isValidObjectId(requestedId) ||
        !await PaymentModel.exists({ _id: requestedId, member_db_id: memberDbId })) {
      res.status(400).json({ error: 'The payment does not belong to this member.' });
      return;
    }
    paymentId = requestedId;
  }

  const activity = await ManualWhatsAppActivityModel.create({
    member_db_id: memberDbId,
    member_id: member.member_id,
    member_name: member.full_name,
    subscription_id: subscriptionId,
    payment_id: paymentId,
    message_type: body.message_type,
    message_body: messageBody,
    phone_number: phone,
    admin_id: req.admin.id,
    messaging_mode: mode,
    status: 'whatsapp_opened',
  });
  res.status(201).json({
    activity: {
      id: String(activity._id),
      member_db_id: memberDbId,
      member_id: member.member_id,
      member_name: member.full_name,
      message_type: activity.message_type,
      message_body: activity.message_body,
      phone_number: phone,
      admin_id: req.admin.id,
      messaging_mode: mode,
      status: activity.status,
      created_at: activity.created_at,
    },
  });
}));

adminRouter.post('/manual-whatsapp/history/:id/confirm', mutation(async (req: AuthenticatedRequest, res) => {
  const { id } = req.params;
  if (!isValidObjectId(id)) {
    res.status(404).json({ error: 'Manual WhatsApp activity not found.' });
    return;
  }
  if (!req.admin?.id || !isValidObjectId(req.admin.id)) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  const activity = await ManualWhatsAppActivityModel.findOneAndUpdate(
    { _id: id, status: 'whatsapp_opened' },
    { $set: { status: 'manually_confirmed_sent', confirmed_by: req.admin.id, confirmed_at: new Date() } },
    { new: true },
  ).lean();
  if (!activity) {
    const existing = await ManualWhatsAppActivityModel.findById(id).select('status').lean();
    if (!existing) {
      res.status(404).json({ error: 'Manual WhatsApp activity not found.' });
      return;
    }
    if (existing.status !== 'manually_confirmed_sent') {
      res.status(409).json({ error: 'This activity cannot be marked as sent.' });
      return;
    }
  }
  res.json({ ok: true, status: 'manually_confirmed_sent' });
}));

// 9. SETTINGS & WEBSITE INQUIRIES
adminRouter.get('/settings', route(async (_req, res) => {
  const settings = await GymSettingsModel.findOne({ singleton_key: 'default' }).lean();
  const devices = await DeviceIntegrationModel.find().lean();
  const inquiries = (await ContactInquiryModel.find().sort({ created_at: -1 }).limit(50).lean()).map(
    (i: Record<string, unknown>) => ({ ...i, id: String(i._id) }),
  );
  const schedulerRuns = await SchedulerRunModel.find().sort({ run_date_ist: -1 }).limit(10).lean();

  res.json({
    settings: settings ? {
      ...settings,
      whatsapp_messaging_mode: normalizeWhatsAppMessagingMode(settings.whatsapp_messaging_mode),
    } : settings,
    devices,
    inquiries,
    schedulerRuns,
    whatsappStatus: await getWhatsAppConfigStatus(),
    emailStatus: await getEmailConfigStatus(),
  });
}));

adminRouter.put('/settings', requireRole('owner'), mutation(async (req, res) => {
  const b = req.body as Record<string, unknown>;
  const update: Record<string, unknown> = {};
  if (b.gym_name) update.gym_name = String(b.gym_name).trim();
  if (b.tagline) update.tagline = String(b.tagline).trim();
  if (b.contact_number) update.contact_number = String(b.contact_number).trim();
  if (b.address) update.address = String(b.address).trim();
  if (b.hours_mon_sat) update.hours_mon_sat = String(b.hours_mon_sat).trim();
  if (b.hours_sun) update.hours_sun = String(b.hours_sun).trim();
  if (b.maps_url) {
    try {
      const url = new URL(String(b.maps_url));
      if (!['https:', 'http:'].includes(url.protocol)) throw new Error();
      update.maps_url = url.href;
    } catch { res.status(400).json({ error: 'Enter a valid map URL.' }); return; }
  }
  if (b.reminder_hour_ist !== undefined) {
    update.reminder_hour_ist = Math.min(23, Math.max(0, Number(b.reminder_hour_ist)));
  }
  if (b.whatsapp_api_version) update.whatsapp_api_version = String(b.whatsapp_api_version).trim();
  update.whatsapp_phone_number_id = b.whatsapp_phone_number_id
    ? String(b.whatsapp_phone_number_id).trim()
    : null;
  update.whatsapp_waba_id = b.whatsapp_waba_id ? String(b.whatsapp_waba_id).trim() : null;
  if (b.email_from_name) update.email_from_name = String(b.email_from_name).trim();
  update.email_from_address = b.email_from_address ? String(b.email_from_address).trim() : null;
  update.social_instagram = b.social_instagram ? String(b.social_instagram).trim() : null;
  update.social_facebook = b.social_facebook ? String(b.social_facebook).trim() : null;
  update.social_youtube = b.social_youtube ? String(b.social_youtube).trim() : null;

  await GymSettingsModel.updateOne({ singleton_key: 'default' }, { $set: update }, { upsert: true });
  res.json({ ok: true });
}));

adminRouter.put('/inquiries/:id', mutation(async (req, res) => {
  const { id } = req.params;
  if (!isValidObjectId(id)) {
    res.status(404).json({ error: 'Inquiry not found' });
    return;
  }
  const status = req.body?.status === 'resolved' ? 'resolved' : 'new';
  await ContactInquiryModel.updateOne({ _id: id }, { $set: { status } });
  res.json({ ok: true });
}));

// 10. RECYCLE BIN (30-Day Soft Delete Recovery)
const RECYCLE_RETENTION_DAYS = 30;

export async function purgeExpiredRecycleBin(): Promise<void> {
  const cutoff = new Date(Date.now() - RECYCLE_RETENTION_DAYS * 86400000);
  const expiredMembers = (await MemberModel.find({
    deleted_at: { $type: 'date', $lt: cutoff },
  })
    .select('_id')
    .lean()) as Array<{ _id: unknown }>;

  if (expiredMembers.length > 0) {
    const ids = expiredMembers.map((m) => m._id);
    await Promise.all([
      SubscriptionModel.deleteMany({ member_db_id: { $in: ids } }),
      PaymentModel.deleteMany({ member_db_id: { $in: ids } }),
      NotificationModel.deleteMany({ member_db_id: { $in: ids } }),
      MemberModel.deleteMany({ _id: { $in: ids } }),
    ]);
  }

  await MembershipPlanModel.deleteMany({
    deleted_at: { $type: 'date', $lt: cutoff },
  });
}

adminRouter.get('/recycle-bin', route(async (_req, res) => {
  await purgeExpiredRecycleBin();
  const nowMs = Date.now();
  const calcDaysLeft = (deletedAt: Date | string) => {
    const elapsedDays = Math.floor((nowMs - new Date(deletedAt).getTime()) / 86400000);
    return Math.max(0, RECYCLE_RETENTION_DAYS - elapsedDays);
  };

  const [deletedMembers, deletedPlans] = await Promise.all([
    MemberModel.find({ deleted_at: { $type: 'date' } }).sort({ deleted_at: -1 }).lean(),
    MembershipPlanModel.find({ deleted_at: { $type: 'date' } }).sort({ deleted_at: -1 }).lean(),
  ]);

  res.json({
    retentionDays: RECYCLE_RETENTION_DAYS,
    members: (deletedMembers as Array<Record<string, unknown>>).map((m) => ({
      id: String(m._id),
      member_id: String(m.member_id),
      full_name: String(m.full_name),
      mobile: String(m.mobile),
      email: m.email ? String(m.email) : null,
      registration_date: String(m.registration_date),
      deleted_at: m.deleted_at,
      days_remaining: calcDaysLeft(m.deleted_at as Date),
    })),
    plans: (deletedPlans as Array<Record<string, unknown>>).map((p) => ({
      id: String(p._id),
      name: String(p.name),
      duration: Number(p.duration),
      duration_unit: String(p.duration_unit),
      price: Number(p.price),
      deleted_at: p.deleted_at,
      days_remaining: calcDaysLeft(p.deleted_at as Date),
    })),
  });
}));

adminRouter.post('/recycle-bin/restore', mutation(async (req, res) => {
  const { type, id } = req.body as { type?: 'member' | 'plan'; id?: string };
  if (!id || !isValidObjectId(id) || (type !== 'member' && type !== 'plan')) {
    res.status(400).json({ error: 'Invalid restore request.' });
    return;
  }

  if (type === 'member') {
    const target = (await MemberModel.findOne({ _id: id, deleted_at: { $ne: null } }).lean()) as {
      _id: unknown;
      mobile: string;
      full_name: string;
    } | null;
    if (!target) {
      res.status(404).json({ error: 'Deleted member not found.' });
      return;
    }
    const conflict = await MemberModel.findOne({
      mobile: target.mobile,
      deleted_at: null,
      _id: { $ne: id },
    }).lean();
    if (conflict) {
      res.status(409).json({
        error: `Cannot restore ${target.full_name}: an active member already uses mobile ${target.mobile}.`,
      });
      return;
    }
    await MemberModel.updateOne({ _id: id }, { $set: { deleted_at: null } });
    res.json({ ok: true });
    return;
  }

  const plan = await MembershipPlanModel.findOneAndUpdate(
    { _id: id, deleted_at: { $ne: null } },
    { $set: { deleted_at: null } },
    { returnDocument: 'after' },
  );
  if (!plan) {
    res.status(404).json({ error: 'Deleted plan not found.' });
    return;
  }
  res.json({ ok: true });
}));

adminRouter.delete('/recycle-bin/:type/:id', route(async (req, res) => {
  const { type, id } = req.params;
  if (!isValidObjectId(id) || (type !== 'member' && type !== 'plan')) {
    res.status(400).json({ error: 'Invalid delete request.' });
    return;
  }
  if (type === 'member') {
    if (!await MemberModel.exists({ _id: id, deleted_at: { $ne: null } })) {
      res.status(404).json({ error: 'Deleted member not found.' }); return;
    }
    await Promise.all([
      SubscriptionModel.deleteMany({ member_db_id: id }),
      PaymentModel.deleteMany({ member_db_id: id }),
      NotificationModel.deleteMany({ member_db_id: id }),
      MemberModel.deleteOne({ _id: id, deleted_at: { $ne: null } }),
    ]);
  } else {
    await MembershipPlanModel.deleteOne({ _id: id, deleted_at: { $ne: null } });
  }
  res.json({ ok: true });
}));

adminRouter.delete('/recycle-bin', route(async (_req, res) => {
  const deletedMembers = (await MemberModel.find({ deleted_at: { $ne: null } })
    .select('_id')
    .lean()) as Array<{ _id: unknown }>;
  if (deletedMembers.length > 0) {
    const ids = deletedMembers.map((m) => m._id);
    await Promise.all([
      SubscriptionModel.deleteMany({ member_db_id: { $in: ids } }),
      PaymentModel.deleteMany({ member_db_id: { $in: ids } }),
      NotificationModel.deleteMany({ member_db_id: { $in: ids } }),
      MemberModel.deleteMany({ _id: { $in: ids } }),
    ]);
  }
  await MembershipPlanModel.deleteMany({ deleted_at: { $ne: null } });
  res.json({ ok: true });
}));

// 11. BULK EXCEL IMPORT
adminRouter.get('/import/template', route(async (_req, res) => {
  const buffer = await generateBulkImportTemplateBuffer();
  res.setHeader(
    'Content-Type',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  );
  res.setHeader(
    'Content-Disposition',
    'attachment; filename="titanx_bulk_import_template.xlsx"',
  );
  res.send(buffer);
}));

adminRouter.post('/import/members', route(async (req: AuthenticatedRequest, res) => {
  const { fileBase64 } = req.body as { fileBase64?: string };
  if (!fileBase64 || typeof fileBase64 !== 'string') {
    res.status(400).json({ error: 'Excel file data (fileBase64) is required.' });
    return;
  }

  try {
    const buffer = Buffer.from(fileBase64, 'base64');
    const summary = await parseAndImportMembersExcel(buffer, req.admin?.email || 'admin');
    res.status(201).json(summary);
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Failed to parse Excel file.',
    });
  }
}));
