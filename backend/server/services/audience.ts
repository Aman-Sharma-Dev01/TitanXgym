import { MemberModel, SubscriptionModel } from '../models/index.ts';
import { computeSubscriptionState, getTodayIST } from '../utils/time.ts';

export type BroadcastAudience = 'all' | 'active' | 'expiring_soon' | 'expired' | 'pending_dues';

export async function getAudienceMembers(audience: BroadcastAudience): Promise<
  Array<{
    _id: string;
    member_id: string;
    full_name: string;
    mobile: string;
    email: string | null;
    sync_fingerprint: string;
    marketing_email_opt_in: boolean;
    plan_name: string;
    expiry_date: string;
    pending_amount: number;
    computed_status: string;
  }>
> {
  const todayIST = getTodayIST();
  const members = (await MemberModel.find({ deleted_at: null })
    .select('member_id full_name email mobile marketing_email_opt_in sync_fingerprint')
    .sort({ _id: 1 })
    .lean()) as Array<Record<string, unknown>>;

  const subs = (await SubscriptionModel.find({ is_current: true }).select('member_db_id plan_name expiry_date pending_amount status_override').lean()) as Array<
    Record<string, unknown>
  >;
  const subByMember = new Map<string, Record<string, unknown>>();
  for (const s of subs) {
    subByMember.set(String(s.member_db_id), s);
  }

  const enriched = members.map((m) => {
    const sub = subByMember.get(String(m._id));
    const pendingAmt = sub ? Number(sub.pending_amount || 0) : 0;
    const computed = sub
      ? computeSubscriptionState(
          {
            expiry_date: String(sub.expiry_date),
            pending_amount: pendingAmt,
            status_override: sub.status_override ? String(sub.status_override) : null,
          },
          todayIST,
        )
      : { status: 'No Plan', daysRemaining: 0 };

    return {
      _id: String(m._id),
      member_id: String(m.member_id),
      full_name: String(m.full_name),
      mobile: String(m.mobile),
      email: m.email ? String(m.email) : null,
      sync_fingerprint: String(m.sync_fingerprint || ''),
      marketing_email_opt_in: Boolean(m.marketing_email_opt_in),
      plan_name: sub ? String(sub.plan_name) : '',
      expiry_date: sub ? String(sub.expiry_date) : '',
      pending_amount: pendingAmt,
      computed_status: computed.status,
    };
  });

  if (audience === 'all') return enriched;
  if (audience === 'active') {
    return enriched.filter(
      (m) =>
        m.computed_status === 'Active' ||
        m.computed_status === 'Expiring Soon' ||
        m.computed_status === 'Pending Payment',
    );
  }
  if (audience === 'expiring_soon') {
    return enriched.filter((m) => m.computed_status === 'Expiring Soon');
  }
  if (audience === 'pending_dues') {
    return enriched.filter((m) => m.pending_amount > 0);
  }
  return enriched.filter((m) => m.computed_status === 'Expired');
}

