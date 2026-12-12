export interface GymSettings {
  id?: string;
  gym_name: string;
  tagline: string;
  contact_number: string;
  address: string;
  hours_mon_sat: string;
  hours_sun: string;
  maps_url: string;
  currency: string;
  timezone: string;
  reminder_hour_ist?: number;
  whatsapp_messaging_mode?: 'manual' | 'automatic' | 'disabled';
  whatsapp_api_version?: string;
  whatsapp_phone_number_id?: string | null;
  whatsapp_waba_id?: string | null;
  email_from_name?: string;
  email_from_address?: string | null;
  social_instagram?: string | null;
  social_facebook?: string | null;
  social_youtube?: string | null;
}

export interface MembershipPlan {
  id: string;
  name: string;
  duration: number;
  duration_unit: 'days' | 'months' | 'years';
  price: number;
  description: string | null;
  is_active: boolean;
}

export type ComputedSubStatus =
  | 'Active'
  | 'Expiring Soon'
  | 'Expired'
  | 'Pending Payment'
  | 'Suspended'
  | 'No Plan';

export interface MemberRecord {
  id: string;
  member_id: string;
  full_name: string;
  mobile: string;
  email: string | null;
  gender: string | null;
  dob: string | null;
  address: string | null;
  photo_url: string | null;
  emergency_contact: string | null;
  registration_date: string;
  whatsapp_opt_in: boolean;
  marketing_email_opt_in?: boolean;
  notes: string | null;
  subscription_id?: string | null;
  plan_id?: string | null;
  plan_name?: string | null;
  start_date?: string | null;
  expiry_date?: string | null;
  total_fee?: number | null;
  amount_paid?: number | null;
  pending_amount?: number | null;
  payment_method?: string | null;
  status_override?: string | null;
  computed_status?: ComputedSubStatus;
  days_remaining?: number;
  has_pending_payment?: boolean;
}

export interface SubscriptionRecord {
  id: string;
  member_db_id: string;
  member_id: string;
  full_name: string;
  mobile: string;
  email: string | null;
  registration_date: string;
  whatsapp_opt_in: boolean;
  marketing_email_opt_in?: boolean;
  plan_id: string | null;
  plan_name: string;
  start_date: string;
  expiry_date: string;
  total_fee: number;
  amount_paid: number;
  pending_amount: number;
  payment_method: string;
  status_override: string | null;
  is_current: number;
  notes: string | null;
  computed_status: ComputedSubStatus;
  days_remaining: number;
  has_pending_payment: boolean;
}

export interface PaymentRecord {
  id: string;
  member_db_id: string;
  subscription_id: string;
  receipt_number: string;
  amount: number;
  payment_method: 'Cash' | 'UPI' | 'Bank Transfer' | 'Other';
  payment_date: string;
  reference_id: string | null;
  notes: string | null;
  member_id: string;
  full_name: string;
  mobile: string;
  email?: string | null;
  plan_name: string;
  expiry_date?: string | null;
  whatsapp_opt_in?: boolean;
  total_fee?: number;
  pending_amount?: number;
}

export interface NotificationRecord {
  id: string;
  type: string;
  channel: 'in_app' | 'whatsapp' | 'email';
  member_db_id: string | null;
  subscription_id: string | null;
  member_id?: string | null;
  full_name?: string | null;
  mobile?: string | null;
  title: string;
  message: string;
  status: string;
  external_message_id: string | null;
  error_message: string | null;
  retry_count: number;
  due_at?: string;
  sent_at: string | null;
  created_at: string;
}

export interface NotificationTemplate {
  id: string;
  template_key: string;
  name: string;
  channel: 'whatsapp' | 'email';
  enabled: boolean;
  days_offset: number | null;
  meta_template_name: string | null;
  subject: string | null;
  body: string;
}

export interface DashboardPayload {
  kpis: {
    totalMembers: number;
    activeMembers: number;
    expiredMembers: number;
    expiringSoon: number;
    todaysRegistrations: number;
    totalRevenue: number;
    pendingPayments: number;
    unreadNotifications: number;
  };
  charts: {
    monthlyRevenue: Array<{ month: string; revenue: number }>;
    membershipDistribution: Array<{ name: string; value: number }>;
    registrationTrend: Array<{ month: string; registrations: number }>;
    expiredVsActive: Array<{ name: string; count: number }>;
  };
  recentPayments: Array<{
    id: string;
    receipt_number: string;
    amount: number;
    payment_method: string;
    payment_date: string;
    member_id: string;
    full_name: string;
    plan_name: string;
  }>;
  recentRegistrations: Array<{
    id: string;
    member_id: string;
    full_name: string;
    mobile: string;
    registration_date: string;
    plan_name: string;
    status: ComputedSubStatus;
  }>;
}

export interface BroadcastRecord {
  state?: string;
  error_message?: string;
  delivered_count?: number;
  opened_count?: number;
  clicked_count?: number;
  id: string;
  title: string;
  message: string;
  audience: 'all' | 'active' | 'expiring_soon' | 'expired' | 'pending_dues';
  channels: Array<'in_app' | 'whatsapp' | 'email'>;
  attachment_name?: string | null;
  target_count: number;
  sent_count: number;
  failed_count: number;
  skipped_count: number;
  created_by: string;
  created_at: string;
}

export interface BroadcastAudienceCounts {
  all: { total: number; email: number };
  active: { total: number; email: number };
  expiring_soon: { total: number; email: number };
  expired: { total: number; email: number };
  pending_dues: { total: number; email: number };
}

export interface AnalyticsReport {
  range: {
    preset: string;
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

export interface AdminUser {
  id: string;
  name: string;
  email: string;
  role: 'owner' | 'receptionist';
}
