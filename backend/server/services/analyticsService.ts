import {
  MemberModel,
  PaymentModel,
  SubscriptionModel,
} from '../models/index.ts';
import { computeSubscriptionState, getTodayIST } from '../utils/time.ts';

export type AnalyticsPreset =
  | 'last_7d'
  | 'last_30d'
  | 'this_month'
  | 'last_month'
  | 'last_90d'
  | 'all'
  | 'custom';

function shiftDateIST(dateStr: string, deltaDays: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

export function resolveDateRange(
  preset: AnalyticsPreset,
  customFrom?: string,
  customTo?: string,
): { preset: AnalyticsPreset; fromDate: string; toDate: string; label: string } {
  const today = getTodayIST();
  const [y, m] = today.split('-').map(Number);

  if (preset === 'custom' && customFrom && customTo) {
    const from = customFrom <= customTo ? customFrom : customTo;
    const to = customFrom <= customTo ? customTo : customFrom;
    return { preset: 'custom', fromDate: from, toDate: to, label: `${from} to ${to}` };
  }
  if (preset === 'last_7d') {
    const from = shiftDateIST(today, -6);
    return { preset, fromDate: from, toDate: today, label: 'Last 7 Days' };
  }
  if (preset === 'this_month') {
    const from = `${y}-${String(m).padStart(2, '0')}-01`;
    return { preset, fromDate: from, toDate: today, label: 'This Month' };
  }
  if (preset === 'last_month') {
    const prevEnd = new Date(Date.UTC(y, m - 1, 0));
    const py = prevEnd.getUTCFullYear();
    const pm = String(prevEnd.getUTCMonth() + 1).padStart(2, '0');
    const pd = String(prevEnd.getUTCDate()).padStart(2, '0');
    return {
      preset,
      fromDate: `${py}-${pm}-01`,
      toDate: `${py}-${pm}-${pd}`,
      label: 'Last Month',
    };
  }
  if (preset === 'last_90d') {
    const from = shiftDateIST(today, -89);
    return { preset, fromDate: from, toDate: today, label: 'Last 90 Days' };
  }
  if (preset === 'all') {
    return { preset, fromDate: '2000-01-01', toDate: today, label: 'All Time' };
  }
  // default: last_30d
  const from = shiftDateIST(today, -29);
  return { preset: 'last_30d', fromDate: from, toDate: today, label: 'Last 30 Days' };
}

export interface AnalyticsReport {
  range: {
    preset: AnalyticsPreset;
    fromDate: string;
    toDate: string;
    label: string;
  };
  kpis: {
    totalRevenue: number;
    paymentCount: number;
    avgPaymentValue: number;
    newMemberRevenue: number;
    renewalRevenue: number;
    newMembersCount: number;
    renewalsCount: number;
    totalPendingDues: number;
    periodPendingDues: number;
    totalMembers: number;
    activeMembers: number;
    expiringSoon: number;
    expiredMembers: number;
    pendingPaymentMembers: number;
    suspendedMembers: number;
  };
  dailySeries: Array<{
    date: string;
    revenue: number;
    transactions: number;
    newMembers: number;
    renewals: number;
  }>;
  paymentMethods: Array<{
    method: string;
    count: number;
    revenue: number;
    sharePct: number;
  }>;
  planPerformance: Array<{
    planName: string;
    subscriptionsCount: number;
    totalFee: number;
    collected: number;
    pending: number;
  }>;
  statusDistribution: Array<{
    status: string;
    count: number;
  }>;
  payments: Array<{
    id: string;
    receipt_number: string;
    payment_date: string;
    member_id: string;
    full_name: string;
    mobile: string;
    plan_name: string;
    payment_method: string;
    amount: number;
    reference_id: string;
    notes: string;
  }>;
  newMembers: Array<{
    id: string;
    member_id: string;
    full_name: string;
    mobile: string;
    email: string;
    registration_date: string;
    plan_name: string;
    status: string;
    total_fee: number;
    amount_paid: number;
    pending_amount: number;
  }>;
  pendingDues: Array<{
    id: string;
    member_id: string;
    full_name: string;
    mobile: string;
    plan_name: string;
    start_date: string;
    expiry_date: string;
    status: string;
    total_fee: number;
    amount_paid: number;
    pending_amount: number;
  }>;
}

export async function getAnalyticsReport(params: {
  preset?: string;
  fromDate?: string;
  toDate?: string;
}): Promise<AnalyticsReport> {
  const validPresets: AnalyticsPreset[] = [
    'last_7d',
    'last_30d',
    'this_month',
    'last_month',
    'last_90d',
    'all',
    'custom',
  ];
  const preset = validPresets.includes(params.preset as AnalyticsPreset)
    ? (params.preset as AnalyticsPreset)
    : params.fromDate && params.toDate
      ? 'custom'
      : 'last_30d';

  const range = resolveDateRange(preset, params.fromDate, params.toDate);
  const todayIST = getTodayIST();

  const [allMembers, allCurrentSubs, periodSubs, periodPayments] =
    await Promise.all([
      MemberModel.find({ deleted_at: null }).sort({ registration_date: -1, _id: -1 }).lean(),
      SubscriptionModel.find({ is_current: true }).lean(),
      SubscriptionModel.find({
        start_date: { $gte: range.fromDate, $lte: range.toDate },
      }).lean(),
      PaymentModel.find({
        payment_date: { $gte: range.fromDate, $lte: range.toDate },
      })
        .populate('member_db_id')
        .populate('subscription_id')
        .sort({ payment_date: -1, _id: -1 })
        .lean(),
    ]);

  const currentSubMap = new Map<string, Record<string, unknown>>();
  for (const s of allCurrentSubs as Array<Record<string, unknown>>) {
    currentSubMap.set(String(s.member_db_id), s);
  }

  let activeMembers = 0;
  let expiringSoon = 0;
  let expiredMembers = 0;
  let pendingPaymentMembers = 0;
  let suspendedMembers = 0;
  let totalPendingDues = 0;

  const statusCounts = new Map<string, number>();
  const pendingDues: AnalyticsReport['pendingDues'] = [];
  const newMembers: AnalyticsReport['newMembers'] = [];

  for (const m of allMembers as Array<Record<string, unknown>>) {
    const sub = currentSubMap.get(String(m._id));
    const pendingAmt = Number(sub?.pending_amount || 0);
    const state = sub
      ? computeSubscriptionState(
          {
            expiry_date: String(sub.expiry_date),
            pending_amount: pendingAmt,
            status_override: sub.status_override ? String(sub.status_override) : null,
          },
          todayIST,
        )
      : { status: 'No Plan', daysRemaining: 0, hasPendingPayment: false };

    statusCounts.set(state.status, (statusCounts.get(state.status) || 0) + 1);
    if (state.status === 'Active') activeMembers += 1;
    else if (state.status === 'Expiring Soon') expiringSoon += 1;
    else if (state.status === 'Expired') expiredMembers += 1;
    else if (state.status === 'Pending Payment') pendingPaymentMembers += 1;
    else if (state.status === 'Suspended') suspendedMembers += 1;

    if (pendingAmt > 0 && sub) {
      totalPendingDues += pendingAmt;
      pendingDues.push({
        id: String(m._id),
        member_id: String(m.member_id),
        full_name: String(m.full_name),
        mobile: String(m.mobile),
        plan_name: String(sub.plan_name),
        start_date: String(sub.start_date),
        expiry_date: String(sub.expiry_date),
        status: state.status,
        total_fee: Number(sub.total_fee || 0),
        amount_paid: Number(sub.amount_paid || 0),
        pending_amount: pendingAmt,
      });
    }

    const regDate = String(m.registration_date || '');
    if (regDate >= range.fromDate && regDate <= range.toDate) {
      newMembers.push({
        id: String(m._id),
        member_id: String(m.member_id),
        full_name: String(m.full_name),
        mobile: String(m.mobile),
        email: String(m.email || ''),
        registration_date: regDate,
        plan_name: String(sub?.plan_name || 'None'),
        status: state.status,
        total_fee: Number(sub?.total_fee || 0),
        amount_paid: Number(sub?.amount_paid || 0),
        pending_amount: pendingAmt,
      });
    }
  }

  pendingDues.sort((a, b) => b.pending_amount - a.pending_amount);

  // Payment breakdowns
  let totalRevenue = 0;
  let newMemberRevenue = 0;
  let renewalRevenue = 0;
  const methodAgg = new Map<string, { count: number; revenue: number }>();
  const dailyMap = new Map<
    string,
    { revenue: number; transactions: number; newMembers: number; renewals: number }
  >();

  const ensureDay = (date: string) => {
    let entry = dailyMap.get(date);
    if (!entry) {
      entry = { revenue: 0, transactions: 0, newMembers: 0, renewals: 0 };
      dailyMap.set(date, entry);
    }
    return entry;
  };

  for (const m of newMembers) {
    ensureDay(m.registration_date).newMembers += 1;
  }

  // Subscriptions started in period -> plan performance & renewal counts
  const planAgg = new Map<
    string,
    { subscriptionsCount: number; totalFee: number; collected: number; pending: number }
  >();
  let renewalsCount = 0;
  let periodPendingDues = 0;

  for (const s of periodSubs as Array<Record<string, unknown>>) {
    const planName = String(s.plan_name || 'Custom');
    const pEntry = planAgg.get(planName) || {
      subscriptionsCount: 0,
      totalFee: 0,
      collected: 0,
      pending: 0,
    };
    pEntry.subscriptionsCount += 1;
    pEntry.totalFee += Number(s.total_fee || 0);
    pEntry.collected += Number(s.amount_paid || 0);
    pEntry.pending += Number(s.pending_amount || 0);
    planAgg.set(planName, pEntry);
    periodPendingDues += Number(s.pending_amount || 0);

    const notes = String(s.notes || '').toLowerCase();
    // Count renewals by checking if subscription was not created on initial registration or has renewal notes
    const startDate = String(s.start_date || '');
    if (notes.includes('renewal') || !notes.includes('initial')) {
      // Only count as renewal if member registered earlier than this sub or has multiple subs
      renewalsCount += 1;
      if (startDate >= range.fromDate && startDate <= range.toDate) {
        ensureDay(startDate).renewals += 1;
      }
    }
  }

  // Adjust renewalsCount so it doesn't overcount initial registrations without notes
  const regMemberIdsInPeriod = new Set(newMembers.map((m) => m.id));
  let exactRenewalsCount = 0;
  for (const d of dailyMap.values()) d.renewals = 0;
  for (const s of periodSubs as Array<Record<string, unknown>>) {
    const memId = String(s.member_db_id);
    const startDate = String(s.start_date || '');
    if (!regMemberIdsInPeriod.has(memId)) {
      exactRenewalsCount += 1;
      if (startDate >= range.fromDate && startDate <= range.toDate) {
        ensureDay(startDate).renewals += 1;
      }
    }
  }
  renewalsCount = exactRenewalsCount;

  const payments: AnalyticsReport['payments'] = [];
  for (const p of periodPayments as Array<Record<string, unknown>>) {
    const mem = p.member_db_id as Record<string, unknown> | null;
    if (!mem || mem.deleted_at) continue;
    const sub = p.subscription_id as Record<string, unknown> | null;
    const amt = Number(p.amount || 0);
    const method = String(p.payment_method || 'Cash');
    const payDate = String(p.payment_date || '');
    const notes = String(p.notes || '');

    totalRevenue += amt;
    if (notes.toLowerCase().includes('renewal')) {
      renewalRevenue += amt;
    } else if (notes.toLowerCase().includes('initial')) {
      newMemberRevenue += amt;
    } else if (regMemberIdsInPeriod.has(String(mem._id))) {
      newMemberRevenue += amt;
    } else {
      renewalRevenue += amt;
    }

    const mEntry = methodAgg.get(method) || { count: 0, revenue: 0 };
    mEntry.count += 1;
    mEntry.revenue += amt;
    methodAgg.set(method, mEntry);

    if (payDate) {
      const dEntry = ensureDay(payDate);
      dEntry.revenue += amt;
      dEntry.transactions += 1;
    }

    payments.push({
      id: String(p._id),
      receipt_number: String(p.receipt_number),
      payment_date: payDate,
      member_id: String(mem.member_id),
      full_name: String(mem.full_name),
      mobile: String(mem.mobile),
      plan_name: String(sub?.plan_name || ''),
      payment_method: method,
      amount: amt,
      reference_id: String(p.reference_id || ''),
      notes,
    });
  }

  const dailySeries = Array.from(dailyMap.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, val]) => ({ date, ...val }));

  const paymentMethods = Array.from(methodAgg.entries())
    .map(([method, val]) => ({
      method,
      count: val.count,
      revenue: val.revenue,
      sharePct: totalRevenue > 0 ? Number(((val.revenue / totalRevenue) * 100).toFixed(1)) : 0,
    }))
    .sort((a, b) => b.revenue - a.revenue);

  const planPerformance = Array.from(planAgg.entries())
    .map(([planName, val]) => ({ planName, ...val }))
    .sort((a, b) => b.collected - a.collected);

  const statusDistribution = Array.from(statusCounts.entries()).map(([status, count]) => ({
    status,
    count,
  }));

  return {
    range,
    kpis: {
      totalRevenue,
      paymentCount: payments.length,
      avgPaymentValue: payments.length > 0 ? Math.round(totalRevenue / payments.length) : 0,
      newMemberRevenue,
      renewalRevenue,
      newMembersCount: newMembers.length,
      renewalsCount,
      totalPendingDues,
      periodPendingDues,
      totalMembers: allMembers.length,
      activeMembers,
      expiringSoon,
      expiredMembers,
      pendingPaymentMembers,
      suspendedMembers,
    },
    dailySeries,
    paymentMethods,
    planPerformance,
    statusDistribution,
    payments,
    newMembers,
    pendingDues,
  };
}
