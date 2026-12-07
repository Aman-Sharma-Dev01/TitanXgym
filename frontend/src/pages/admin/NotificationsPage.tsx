import { AsyncForm, AsyncButton, SubmitButton } from '../../components/AsyncAction';
import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  CheckCheck,
  Megaphone,
  Paperclip,
  Play,
  Save,
  Send,
  Trash2,
  X,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { apiFetch } from '../../lib/api';
import type {
  BroadcastAudienceCounts,
  BroadcastRecord,
  NotificationRecord,
  NotificationTemplate,
} from '../../types/gym';

type BroadcastAudience = 'all' | 'active' | 'expiring_soon' | 'expired' | 'pending_dues';
interface DispatchSummary {
  whatsappQueued: number;
  emailQueued: number;
  whatsapp: { daily: number };
  resend: { daily: number; monthly: number };
  limits: { freeWhatsAppOnly: boolean; resendDaily: number; resendMonthly: number };
}

const EVENT_PRESETS: Array<{
  label: string;
  audience?: BroadcastAudience;
  title: string;
  message: string;
}> = [
  {
    label: 'Clear Your Due (Pending)',
    audience: 'pending_dues',
    title: 'TITAN X – Pending Membership Fee Reminder',
    message:
      "Hello {{member_name}}!\n\nThis is a friendly reminder from TITAN X to clear your pending membership due of INR {{pending_amount}} for {{plan_name}} ({{member_id}}).\n\nPlease clear the balance at the front desk or call +91 9217258251.\n\nTITAN X – Faridabad's Home of Strength",
  },
  {
    label: 'Gym Event / Meet',
    title: 'TITAN X Special Event – Join Us!',
    message:
      "Hello {{member_name}}!\n\nWe're hosting a special strength & community event at TITAN X this weekend. Bring your energy and train with the squad!\n\nStay strong,\nTITAN X – Faridabad's Home of Strength",
  },
  {
    label: 'Holiday / Timing Notice',
    title: 'TITAN X – Updated Gym Timings Notice',
    message:
      "Hello {{member_name}},\n\nPlease note our upcoming holiday / special schedule at TITAN X. Check with the front desk or call +91 9217258251 for any queries.\n\nTITAN X – Faridabad's Home of Strength",
  },
  {
    label: 'Renewal / Special Offer',
    title: 'TITAN X Exclusive Member Offer',
    message:
      "Hello {{member_name}}!\n\nAs a valued TITAN X member ({{member_id}}), enjoy our limited-time renewal & referral offer at the front desk this week.\n\nTITAN X – Faridabad's Home of Strength",
  },
];

export const NotificationsPage: React.FC = () => {
  const { user } = useAuth();
  const [tab, setTab] = useState<'alerts' | 'broadcast' | 'logs' | 'templates'>('alerts');
  const [inAppList, setInAppList] = useState<NotificationRecord[]>([]);
  const [deliveryLogs, setDeliveryLogs] = useState<NotificationRecord[]>([]);
  const [dispatch, setDispatch] = useState<DispatchSummary>();
  const [templates, setTemplates] = useState<NotificationTemplate[]>([]);
  const [broadcasts, setBroadcasts] = useState<BroadcastRecord[]>([]);
  const [audienceCounts, setAudienceCounts] = useState<BroadcastAudienceCounts | null>(null);

  const [waStatus, setWaStatus] = useState<{ configured: boolean }>({ configured: false });
  const [emailStatus, setEmailStatus] = useState<{ configured: boolean }>({ configured: false });

  const [alertStatusFilter, setAlertStatusFilter] = useState<'all' | 'unread'>('all');
  const [filterChannel, setFilterChannel] = useState('all');
  const [filterStatus, setFilterStatus] = useState('all');
  const [toast, setToast] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [runningJob, setRunningJob] = useState(false);
  const [runningExpiredReminder, setRunningExpiredReminder] = useState(false);

  // Broadcast form state
  const [broadcastTitle, setBroadcastTitle] = useState('');
  const [broadcastMessage, setBroadcastMessage] = useState('');
  const [broadcastAudience, setBroadcastAudience] = useState<BroadcastAudience>('all');
  const [broadcastChannels, setBroadcastChannels] = useState<{
    in_app: boolean;
    email: boolean;
  }>({
    in_app: false,
    email: true,
  });
  const [broadcastAttachment, setBroadcastAttachment] = useState<{
    filename: string;
    contentBase64: string;
    contentType: string;
    size: number;
  } | null>(null);
  const [sendingBroadcast, setSendingBroadcast] = useState(false);

  const [campaignReady, setCampaignReady] = useState(false);
  const [usage, setUsage] = useState('');
  const [loading, setLoading] = useState(true);
  const generation = React.useRef(0);
  const loadAll = useCallback(async () => {
    const current = ++generation.current;
    setLoading(true);
    try {
      if (tab === 'broadcast') {
        const data = await apiFetch<{ broadcasts: BroadcastRecord[]; audienceCounts: BroadcastAudienceCounts; configured: boolean;
          marketing?: { contact_sync_error?: string; resend_usage?: { contacts: { used: number; limit: number };
            emails: { daily: { used: number; limit: number }; monthly: { used: number; limit: number } } } } }>('/api/admin/notifications/broadcasts');
        if (current !== generation.current) return;
        setBroadcasts(data.broadcasts); setAudienceCounts(data.audienceCounts); setCampaignReady(data.configured);
        const limits = data.marketing?.resend_usage;
        setUsage(limits ? 'Contacts ' + limits.contacts.used + '/' + limits.contacts.limit + ' / Daily email ' +
          limits.emails.daily.used + '/' + (limits.emails.daily.limit ?? 'unlimited') + ' / Monthly email ' +
          limits.emails.monthly.used + '/' + limits.emails.monthly.limit : '');
        if (data.marketing?.contact_sync_error) setErrorMsg(data.marketing.contact_sync_error);
      } else if (tab === 'templates') {
        const data = await apiFetch<{ templates: NotificationTemplate[] }>('/api/admin/templates');
        if (current === generation.current) setTemplates(data.templates);
      } else {
        const channel = tab === 'alerts' ? 'in_app' : filterChannel === 'all' ? 'logs' : filterChannel;
        const status = tab === 'alerts' ? alertStatusFilter : filterStatus;
        const data = await apiFetch<{ notifications: NotificationRecord[]; dispatch?: DispatchSummary; whatsappStatus: { configured: boolean }; emailStatus: { configured: boolean } }>(
          '/api/admin/notifications?channel=' + channel + '&status=' + status);
        if (current !== generation.current) return;
        (tab === 'alerts' ? setInAppList : setDeliveryLogs)(data.notifications);
        setWaStatus(data.whatsappStatus); setEmailStatus(data.emailStatus);
        setDispatch(data.dispatch);
      }
    } catch (err) { if (current === generation.current) setErrorMsg(err instanceof Error ? err.message : 'Unable to load notifications.'); }
    finally { if (current === generation.current) setLoading(false); }
  }, [tab, alertStatusFilter, filterChannel, filterStatus]);

  useEffect(() => { void loadAll(); return () => { generation.current++; }; }, [loadAll]);

  const hasPendingCampaign = broadcasts.some(b => ['queued','preparing','dispatching','submitted'].includes(b.state || ''));
  useEffect(() => {
    if (tab !== 'logs' && (tab !== 'broadcast' || !hasPendingCampaign)) return;
    const timer = setInterval(() => { if (!document.hidden) void loadAll(); }, 15000);
    return () => clearInterval(timer);
  }, [tab, hasPendingCampaign, loadAll]);

  const markRead = async (id?: string) => {
    await apiFetch('/api/admin/notifications/mark-read', {
      method: 'POST',
      body: JSON.stringify(id ? { id } : { all: true }),
    });
    await loadAll();
  };

  const dismissAlert = async (id: string) => {
    await apiFetch(`/api/admin/notifications/${id}`, { method: 'DELETE' });
    await loadAll();
  };

  const clearAlerts = async (scope: 'read' | 'all') => {
    await apiFetch(`/api/admin/notifications?scope=${scope}`, { method: 'DELETE' });
    setToast(scope === 'all' ? 'Cleared all in-app notifications.' : 'Cleared read notifications.');
    await loadAll();
  };

  const handleRunDaily = async () => {
    setRunningJob(true);
    setToast(null);
    setErrorMsg(null);
    try {
      const res = await apiFetch<{
        dateIST: string;
        checkedSubscriptions: number;
        whatsappAttempted: number;
        emailAttempted: number;
        alertsCreated: number;
      }>('/api/admin/reminders/run-daily', { method: 'POST' });
      setToast(
        `Daily check (${res.dateIST}): ${res.checkedSubscriptions} subscriptions scanned · ${res.alertsCreated} in-app alerts · ${res.whatsappAttempted} WhatsApp · ${res.emailAttempted} Email.`,
      );
      await loadAll();
    } finally {
      setRunningJob(false);
    }
  };

  const handleExpiredReminder = async () => {
    if (!window.confirm(
      'Queue renewal reminders for all expired members? WhatsApp template messages may be charged. Resend stays within its configured free quota. Each member can receive this reminder once per calendar month.',
    )) return;
    setRunningExpiredReminder(true);
    setToast(null);
    setErrorMsg(null);
    try {
      const result = await apiFetch<{
        scanned: number;
        emailQueued: number;
        whatsappQueued: number;
        whatsappSkipped: number;
      }>('/api/admin/reminders/expired', { method: 'POST' });
      setToast(
        `Expired renewal reminders: ${result.scanned} members checked · ${result.whatsappQueued} WhatsApp queued · ${result.emailQueued} Resend emails queued · ${result.whatsappSkipped} WhatsApp skipped (template/configuration).`,
      );
      await loadAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to queue expired-member reminders.');
    } finally {
      setRunningExpiredReminder(false);
    }
  };

  const saveTemplate = async (tpl: NotificationTemplate) => {
    await apiFetch(`/api/admin/templates/${tpl.id}`, {
      method: 'PUT',
      body: JSON.stringify(tpl),
    });
    setToast(`Saved template: ${tpl.name} (${tpl.channel.toUpperCase()})`);
    await loadAll();
  };

  const handleAttachmentChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      setErrorMsg('Attachment must be 5 MB or smaller.');
      e.target.value = '';
      return;
    }
    setErrorMsg(null);
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const base64 = result.includes(',') ? result.split(',')[1] : result;
      setBroadcastAttachment({
        filename: file.name,
        contentBase64: base64,
        contentType: file.type || 'application/octet-stream',
        size: file.size,
      });
    };
    reader.readAsDataURL(file);
  };

  const handleSendBroadcast = async (e: React.FormEvent) => {
    e.preventDefault();
    setToast(null);
    setErrorMsg(null);

    const channels = (['in_app', 'email'] as const).filter(
      (c) => broadcastChannels[c],
    );
    if (!broadcastTitle.trim() || !broadcastMessage.trim()) {
      setErrorMsg('Please enter both an event title and a message.');
      return;
    }
    if (channels.length === 0) {
      setErrorMsg('Select at least one delivery channel.');
      return;
    }

    setSendingBroadcast(true);
    try {
      const res = await apiFetch<{
        ok: boolean;
        broadcast: BroadcastRecord;
      }>('/api/admin/notifications/broadcast', {
        method: 'POST',
        body: JSON.stringify({
          title: broadcastTitle.trim(),
          message: broadcastMessage.trim(),
          audience: broadcastAudience,
          channels,
          attachment: broadcastAttachment
            ? {
                filename: broadcastAttachment.filename,
                contentBase64: broadcastAttachment.contentBase64,
                contentType: broadcastAttachment.contentType,
              }
            : null,
        }),
      });
      const b = res.broadcast;
      setToast('Broadcast "' + b.title + '" ' + b.state + '.');
      setBroadcastTitle('');
      setBroadcastMessage('');
      setBroadcastAttachment(null);
      await loadAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to send broadcast.');
    } finally {
      setSendingBroadcast(false);
    }
  };

  const selectedAudienceStats = audienceCounts ? audienceCounts[broadcastAudience] : null;
  const unreadCount = inAppList.filter((n) => n.status === 'unread').length;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="font-display text-2xl font-bold uppercase tracking-wide text-white sm:text-3xl">
            Reminders & Notifications
          </h1>
          <p className="mt-1 text-sm text-[#A0A0A0]">
            In-app alert center, gym-wide event broadcasts, WhatsApp & Email logs, and templates.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {user?.role === 'owner' && (
            <AsyncButton
              type="button"
              action={handleExpiredReminder}
              disabled={runningExpiredReminder}
              className="inline-flex items-center gap-2 rounded-md border border-white/15 px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-white hover:bg-white/5 disabled:opacity-60 whitespace-nowrap"
            >
              <Send className="h-3.5 w-3.5" />
              {runningExpiredReminder ? 'Queueing...' : 'Remind Expired Members'}
            </AsyncButton>
          )}
          <AsyncButton
            type="button"
            action={() => handleRunDaily()}
            disabled={runningJob}
            className="inline-flex items-center gap-2 rounded-md bg-[#EF1717] px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-white hover:bg-[#d11313] disabled:opacity-60 whitespace-nowrap"
          >
            <Play className="h-3.5 w-3.5" />
            {runningJob ? 'Running Check...' : 'Run Daily Check Now'}
          </AsyncButton>
        </div>
      </div>

      {/* Integration Status Warnings */}
      {(!waStatus.configured || !emailStatus.configured) && (
        <div className="grid gap-4 sm:grid-cols-2">
          {!waStatus.configured && (
            <div className="flex items-start gap-3 rounded-lg border border-amber-500/35 bg-amber-500/10 p-4 text-xs text-amber-200">
              <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400 mt-0.5" />
              <div>
                <div className="font-semibold text-white">WhatsApp integration not configured</div>
                <p className="mt-1 text-amber-200/80">
                  Set Meta Cloud API credentials in backend environment variables to enable WhatsApp utility notifications.{' '}
                  <Link to="/admin/settings" className="underline text-white">
                    Configure in Settings
                  </Link>
                </p>
              </div>
            </div>
          )}
          {!emailStatus.configured && (
            <div className="flex items-start gap-3 rounded-lg border border-amber-500/35 bg-amber-500/10 p-4 text-xs text-amber-200">
              <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400 mt-0.5" />
              <div>
                <div className="font-semibold text-white">Email integration not configured</div>
                <p className="mt-1 text-amber-200/80">
                  Configure Resend (or the legacy Gmail OAuth/SMTP fallback) on the server to dispatch
                  transactional email.{' '}
                  <Link to="/admin/settings" className="underline text-white">
                    View Email Settings
                  </Link>
                </p>
              </div>
            </div>
          )}
        </div>
      )}

      {toast && (
        <div className="rounded-md border border-emerald-500/35 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-300">
          {toast}
        </div>
      )}

      {errorMsg && (
        <div className="rounded-md border border-[#EF1717]/40 bg-[#EF1717]/10 px-4 py-3 text-sm text-[#ff8a8a]">
          {errorMsg}
        </div>
      )}

      {/* Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10">
        <div className="flex flex-wrap gap-2">
          {[
            { key: 'alerts', label: `Notification Center (${inAppList.length})` },
            { key: 'broadcast', label: `Broadcast Events (${broadcasts.length})` },
            { key: 'logs', label: `WhatsApp & Email Logs (${deliveryLogs.length})` },
            { key: 'templates', label: `Message Templates (${templates.length})` },
          ].filter(t => t.key !== 'broadcast' || user?.role === 'owner').map((t) => (
            <button
              key={t.key}
              type="button"
              onClick={() => setTab(t.key as typeof tab)}
              className={`border-b-2 px-4 py-3 text-xs font-semibold uppercase tracking-wider transition-colors whitespace-nowrap ${
                tab === t.key ? 'border-[#EF1717] text-white' : 'border-transparent text-[#A0A0A0] hover:text-white'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {tab === 'alerts' && (
          <div className="flex flex-wrap items-center gap-3 pb-2 sm:pb-0">
            <select
              value={alertStatusFilter}
              onChange={(e) => setAlertStatusFilter(e.target.value as 'all' | 'unread')}
              className="rounded-md border border-white/10 bg-[#151515] px-2.5 py-1 text-xs text-white"
            >
              <option value="all">All Alerts</option>
              <option value="unread">Unread Only</option>
            </select>
            {unreadCount > 0 && (
              <AsyncButton
                type="button"
                action={() => markRead()}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-[#EF1717] hover:underline"
              >
                <CheckCheck className="h-3.5 w-3.5" />
                Mark All Read
              </AsyncButton>
            )}
            {inAppList.some((n) => n.status === 'read') && (
              <AsyncButton
                type="button"
                action={() => clearAlerts('read')}
                className="inline-flex items-center gap-1 text-xs font-medium text-[#A0A0A0] hover:text-white"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Clear Read
              </AsyncButton>
            )}
          </div>
        )}
      </div>

      {loading && <p role="status" className="text-sm text-neutral-400">Loading notifications...</p>}
      {tab === 'broadcast' && usage && <p className="text-xs text-neutral-400">{usage}</p>}
      {!loading && tab === 'alerts' && (
        <div className="space-y-3">
          {inAppList.length === 0 ? (
            <div className="rounded-lg border border-white/10 bg-[#151515] p-10 text-center text-sm text-[#A0A0A0]">
              No notifications in the inbox.
            </div>
          ) : (
            inAppList.map((n) => (
              <div
                key={n.id}
                className={`flex items-start justify-between gap-4 rounded-lg border p-4 ${
                  n.status === 'unread'
                    ? 'border-[#EF1717]/40 bg-[#151515]'
                    : 'border-white/10 bg-[#111111]'
                }`}
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2 text-sm font-semibold text-white">
                    <span>{n.title}</span>
                    {n.type === 'broadcast' && (
                      <span className="rounded bg-[#EF1717]/20 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-[#EF1717]">
                        Broadcast
                      </span>
                    )}
                    {n.status === 'unread' && (
                      <span className="text-[11px] font-semibold text-[#EF1717]">· Unread</span>
                    )}
                  </div>
                  <p className="mt-1 text-xs text-[#A0A0A0] leading-relaxed whitespace-pre-line">
                    {n.message}
                  </p>
                  <div className="mt-2 font-mono-tabular text-[11px] text-[#737373]">
                    {n.created_at}
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {n.status === 'unread' && (
                    <AsyncButton
                      type="button"
                      action={() => markRead(n.id)}
                      className="rounded border border-white/15 px-3 py-1 text-xs text-white hover:border-[#EF1717] whitespace-nowrap"
                    >
                      Mark Read
                    </AsyncButton>
                  )}
                  <AsyncButton
                    type="button"
                    action={() => dismissAlert(n.id)}
                    title="Dismiss notification"
                    className="rounded border border-white/10 p-1.5 text-[#A0A0A0] hover:border-[#EF1717]/50 hover:text-white"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </AsyncButton>
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {tab === 'broadcast' && (
        <div className="grid gap-6 lg:grid-cols-5">
          {/* Compose Broadcast */}
          <AsyncForm
            submit={handleSendBroadcast}
            className="lg:col-span-3 rounded-lg border border-white/10 bg-[#151515] p-5 space-y-4"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Megaphone className="h-5 w-5 text-[#EF1717]" />
                <h2 className="font-display text-lg font-semibold uppercase text-white">
                  Broadcast Event / Announcement
                </h2>
              </div>
            </div>

            {/* Quick Presets */}
            <div>
              <span className="block text-[11px] uppercase tracking-wider text-[#A0A0A0] mb-2">
                Quick Presets
              </span>
              <div className="flex flex-wrap gap-2">
                {EVENT_PRESETS.map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() => {
                      setBroadcastTitle(preset.title);
                      setBroadcastMessage(preset.message);
                      if (preset.audience) {
                        setBroadcastAudience(preset.audience);
                      }
                    }}
                    className="rounded border border-white/10 bg-[#080808] px-3 py-1.5 text-xs text-[#A0A0A0] hover:border-[#EF1717] hover:text-white"
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Audience */}
            <div>
              <label className="block text-xs font-medium text-[#A0A0A0] mb-1.5">
                Target Audience
              </label>
              <select
                value={broadcastAudience}
                onChange={(e) => setBroadcastAudience(e.target.value as BroadcastAudience)}
                className="w-full rounded-md border border-white/10 bg-[#080808] px-3 py-2 text-sm text-white"
              >
                <option value="all">
                  All Members ({audienceCounts?.all.total ?? '—'})
                </option>
                <option value="pending_dues">
                  Pending Dues Only ({audienceCounts?.pending_dues?.total ?? '—'})
                </option>
                <option value="active">
                  Active Members Only ({audienceCounts?.active.total ?? '—'})
                </option>
                <option value="expiring_soon">
                  Expiring Soon Members ({audienceCounts?.expiring_soon.total ?? '—'})
                </option>
                <option value="expired">
                  Expired Members ({audienceCounts?.expired.total ?? '—'})
                </option>
              </select>
              {selectedAudienceStats && (
                <p className="mt-1.5 text-[11px] text-[#A0A0A0]">
                  Reachable: <span className="text-white font-medium">{selectedAudienceStats.total}</span> members ·{' '}
                  <span className="text-white font-medium">{selectedAudienceStats.email}</span> opted in to email
                </p>
              )}
            </div>

            {/* Channels */}
            <div>
              <span className="block text-xs font-medium text-[#A0A0A0] mb-2">
                Delivery Channels
              </span>
              <div className="flex flex-wrap gap-4">
                <label className="flex items-center gap-2 text-xs text-white cursor-pointer">
                  <input
                    type="checkbox"
                    checked={broadcastChannels.in_app}
                    onChange={(e) =>
                      setBroadcastChannels((prev) => ({ ...prev, in_app: e.target.checked }))
                    }
                    className="accent-[#EF1717]"
                  />
                  In-App Announcement
                </label>
                <label className="flex items-center gap-2 text-xs text-white cursor-pointer">
                  <input
                    type="checkbox"
                    checked={broadcastChannels.email}
                    onChange={(e) =>
                      setBroadcastChannels((prev) => ({ ...prev, email: e.target.checked }))
                    }
                    className="accent-[#EF1717]"
                  />
                  Email {!campaignReady && <span className="text-amber-400">(Not configured)</span>}
                </label>
              </div>
            </div>

            {/* Title */}
            <div>
              <label className="block text-xs font-medium text-[#A0A0A0] mb-1.5">
                Event / Broadcast Title (also used as Email Subject)
              </label>
              <input
                type="text"
                value={broadcastTitle}
                onChange={(e) => setBroadcastTitle(e.target.value)}
                placeholder="e.g., TITAN X Deadlift Challenge – This Sunday 7 AM"
                className="w-full rounded-md border border-white/10 bg-[#080808] px-3 py-2 text-sm text-white placeholder-[#737373] focus:border-[#EF1717] focus:outline-none"
              />
            </div>

            {/* Message */}
            <div>
              <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
                <label className="text-xs font-medium text-[#A0A0A0]">Message Body</label>
                <div className="flex flex-wrap items-center gap-1.5">
                  {['{{member_name}}', '{{member_id}}', '{{plan_name}}', '{{pending_amount}}'].map((tag) => (
                    <button
                      key={tag}
                      type="button"
                      onClick={() => setBroadcastMessage((prev) => `${prev}${prev ? ' ' : ''}${tag}`)}
                      className="rounded border border-white/10 bg-[#080808] px-2 py-0.5 font-mono-tabular text-[10px] text-[#A0A0A0] hover:border-[#EF1717] hover:text-white"
                    >
                      +{tag}
                    </button>
                  ))}
                </div>
              </div>
              <textarea
                rows={6}
                value={broadcastMessage}
                onChange={(e) => setBroadcastMessage(e.target.value)}
                placeholder="Write your event announcement or gym notice..."
                className="w-full rounded-md border border-white/10 bg-[#080808] px-3 py-2 text-sm text-white placeholder-[#737373] leading-relaxed focus:border-[#EF1717] focus:outline-none"
              />
            </div>

            {/* Optional In-Memory Attachment */}
            <div>
              <label className="block text-xs font-medium text-[#A0A0A0] mb-1.5">
                Attachment (Optional – Image or PDF, max 5 MB, included as a download link)
              </label>
              <div className="flex flex-wrap items-center gap-3">
                <label className="inline-flex cursor-pointer items-center gap-2 rounded-md border border-white/15 bg-[#080808] px-3 py-2 text-xs text-white hover:border-[#EF1717]">
                  <Paperclip className="h-3.5 w-3.5 text-[#EF1717]" />
                  <span>{broadcastAttachment ? 'Change File' : 'Attach Image / File'}</span>
                  <input
                    type="file"
                    accept="image/*,application/pdf,.doc,.docx"
                    onChange={handleAttachmentChange}
                    className="hidden"
                  />
                </label>
                {broadcastAttachment && (
                  <div className="inline-flex items-center gap-2 rounded-md border border-white/10 bg-[#080808] px-3 py-1.5 text-xs text-emerald-300">
                    <span className="truncate max-w-[220px]">{broadcastAttachment.filename}</span>
                    <span className="text-[#737373]">
                      ({Math.max(1, Math.round(broadcastAttachment.size / 1024))} KB)
                    </span>
                    <button
                      type="button"
                      onClick={() => setBroadcastAttachment(null)}
                      className="text-[#A0A0A0] hover:text-white"
                      title="Remove attachment"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}
              </div>
            </div>

            <div className="flex justify-end">
              <SubmitButton
                type="submit"
                disabled={sendingBroadcast || (broadcastChannels.email && !campaignReady)}
                className="inline-flex items-center gap-2 rounded-md bg-[#EF1717] px-5 py-2.5 text-xs font-semibold uppercase tracking-wider text-white hover:bg-[#d11313] disabled:opacity-60"
              >
                <Send className="h-3.5 w-3.5" />
                {sendingBroadcast ? 'Sending Broadcast...' : 'Send Broadcast Now'}
              </SubmitButton>
            </div>
          </AsyncForm>

          {/* Broadcast History */}
          <div className="lg:col-span-2 rounded-lg border border-white/10 bg-[#151515] p-5 space-y-4">
            <h3 className="font-display text-base font-semibold uppercase text-white">
              Broadcast History
            </h3>
            {broadcasts.length === 0 ? (
              <p className="text-xs text-[#A0A0A0]">No broadcasts sent yet.</p>
            ) : (
              <div className="space-y-3 max-h-[540px] overflow-y-auto pr-1">
                {broadcasts.map((b) => (
                  <div
                    key={b.id}
                    className="rounded-md border border-white/10 bg-[#0F0F0F] p-3.5 space-y-1.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="text-sm font-semibold text-white">{b.title}</div>
                      <span className="rounded bg-white/10 px-2 py-0.5 text-[10px] uppercase text-[#A0A0A0] whitespace-nowrap">
                        {b.audience.replace('_', ' ')}
                      </span>
                    </div>
                    <p className="text-xs text-[#A0A0A0] line-clamp-3 whitespace-pre-line">
                      {b.message}
                    </p>
                    {b.attachment_name && (
                      <div className="inline-flex items-center gap-1 text-[11px] text-[#A0A0A0]">
                        <Paperclip className="h-3 w-3 text-[#EF1717]" />
                        <span>{b.attachment_name}</span>
                      </div>
                    )}
                    <div className="flex flex-wrap items-center gap-2 pt-1 text-[11px] text-[#737373]">
                      <span>{b.state} {b.error_message}</span>
                      {b.state && <span>{b.delivered_count || 0} delivered / {b.opened_count || 0} opened / {b.clicked_count || 0} clicked</span>}
                      <span className="uppercase text-white/80">{b.channels.join(', ')}</span>
                      <span>·</span>
                      <span className="text-emerald-400">{b.sent_count} sent</span>
                      {b.failed_count > 0 && (
                        <>
                          <span>·</span>
                          <span className="text-[#ff6b6b]">{b.failed_count} failed</span>
                        </>
                      )}
                      {b.skipped_count > 0 && (
                        <>
                          <span>·</span>
                          <span>{b.skipped_count} skipped</span>
                        </>
                      )}
                    </div>
                    <div className="font-mono-tabular text-[10px] text-[#737373]">
                      {b.created_at} · by {b.created_by}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {tab === 'logs' && (
        <div className="space-y-4">
          {dispatch && <div className="grid gap-3 text-sm text-neutral-300 md:grid-cols-2">
            <div className="rounded-md border border-white/10 p-3"><strong>WhatsApp · {dispatch.whatsappQueued} queued</strong>
              <p>{dispatch.whatsapp.daily} attempts today (UTC) · {dispatch.limits.freeWhatsAppOnly
                ? 'Outside-window sends enabled for welcome and expiry reminders'
                : 'Paid templates allowed for all utility events'}</p></div>
            <div className="rounded-md border border-white/10 p-3"><strong>Email · {dispatch.emailQueued} queued</strong>
              <p>Resend attempts (UTC) · {dispatch.resend.daily}/{dispatch.limits.resendDaily} today · {dispatch.resend.monthly}/{dispatch.limits.resendMonthly} this month</p></div>
          </div>}
          <div className="flex gap-3">
            <select
              value={filterChannel}
              onChange={(e) => setFilterChannel(e.target.value)}
              className="rounded-md border border-white/10 bg-[#151515] px-3 py-2 text-xs text-white"
            >
              <option value="all">All Channels</option>
              <option value="whatsapp">WhatsApp</option>
              <option value="email">Email</option>
            </select>
            <select
              value={filterStatus}
              onChange={(e) => setFilterStatus(e.target.value)}
              className="rounded-md border border-white/10 bg-[#151515] px-3 py-2 text-xs text-white"
            >
              <option value="all">All Statuses</option>
              <option value="queued">Queued</option>
              <option value="sending">Sending</option>
              <option value="deferred">Deferred</option>
              <option value="unconfirmed">Awaiting confirmation</option>
              <option value="read">Read</option>
              <option value="skipped">Skipped</option>
              <option value="sent">Sent</option>
              <option value="delivered">Delivered</option>
              <option value="failed">Failed</option>
            </select>
          </div>

          <div className="overflow-x-auto rounded-lg border border-white/10 bg-[#151515]">
            {deliveryLogs.length === 0 ? (
              <div className="p-8 text-center text-sm text-[#A0A0A0]">No delivery logs recorded yet.</div>
            ) : (
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-white/10 text-xs text-[#A0A0A0]">
                    <th className="px-4 py-3">Channel</th>
                    <th className="px-4 py-3">Title / Member</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3">Message ID / Error</th>
                    <th className="px-4 py-3">Timestamp</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/10">
                  {deliveryLogs.map((log) => (
                    <tr key={log.id}>
                      <td className="px-4 py-3 text-xs font-semibold uppercase text-white">
                        {log.channel}
                      </td>
                      <td className="px-4 py-3 text-xs">
                        <div className="text-white">{log.title}</div>
                        <div className="text-[#A0A0A0]">{log.full_name || '—'}</div>
                      </td>
                      <td className="px-4 py-3 text-xs capitalize">
                        <span
                          className={
                            log.status === 'failed'
                              ? 'text-[#ff6b6b]'
                              : log.status === 'delivered' || log.status === 'sent'
                                ? 'text-emerald-400'
                                : 'text-[#A0A0A0]'
                          }
                        >
                          {log.status}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-xs text-[#A0A0A0]">
                        {log.error_message || log.external_message_id || '—'}
                        {log.status === 'queued' && log.due_at && new Date(log.due_at) > new Date() &&
                          <div>Eligible after {new Date(log.due_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} IST</div>}
                      </td>
                      <td className="px-4 py-3 font-mono-tabular text-xs text-[#737373]">
                        {log.created_at}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}

      {tab === 'templates' && (
        <div className="grid gap-5 lg:grid-cols-2">
          {templates.map((tpl) => (
            <div key={tpl.id} className="rounded-lg border border-white/10 bg-[#151515] p-5 space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="font-display text-base font-semibold uppercase text-white">
                    {tpl.name}
                  </h3>
                  <span className="text-xs uppercase text-[#EF1717]">{tpl.channel}</span>
                </div>
                <label className="flex items-center gap-2 text-xs text-white">
                  <input
                    type="checkbox"
                    checked={tpl.enabled}
                    onChange={(e) =>
                      setTemplates((prev) =>
                        prev.map((x) => (x.id === tpl.id ? { ...x, enabled: e.target.checked } : x)),
                      )
                    }
                    className="accent-[#EF1717]"
                  />
                  Enabled
                </label>
              </div>

              {tpl.channel === 'whatsapp' && (
                <div>
                  <label className="block text-[11px] text-[#A0A0A0]">Meta Approved Template Name</label>
                  <input
                    type="text"
                    value={tpl.meta_template_name || ''}
                    onChange={(e) =>
                      setTemplates((prev) =>
                        prev.map((x) =>
                          x.id === tpl.id ? { ...x, meta_template_name: e.target.value } : x,
                        ),
                      )
                    }
                    className="mt-1 w-full rounded border border-white/10 bg-[#080808] px-3 py-1.5 text-xs text-white font-mono-tabular"
                  />
                </div>
              )}

              {tpl.channel === 'email' && (
                <div>
                  <label className="block text-[11px] text-[#A0A0A0]">Email Subject</label>
                  <input
                    type="text"
                    value={tpl.subject || ''}
                    onChange={(e) =>
                      setTemplates((prev) =>
                        prev.map((x) => (x.id === tpl.id ? { ...x, subject: e.target.value } : x)),
                      )
                    }
                    className="mt-1 w-full rounded border border-white/10 bg-[#080808] px-3 py-1.5 text-xs text-white"
                  />
                </div>
              )}

              <div>
                <label className="block text-[11px] text-[#A0A0A0]">
                  Message Body (Placeholders: {'{{member_name}}'}, {'{{expiry_date}}'}, {'{{days_remaining}}'}, {'{{plan_name}}'})
                </label>
                <textarea
                  rows={5}
                  value={tpl.body}
                  onChange={(e) =>
                    setTemplates((prev) =>
                      prev.map((x) => (x.id === tpl.id ? { ...x, body: e.target.value } : x)),
                    )
                  }
                  className="mt-1 w-full rounded border border-white/10 bg-[#080808] px-3 py-2 text-xs text-white leading-relaxed"
                />
              </div>

              <div className="flex justify-end">
                <AsyncButton
                  type="button"
                  action={() => saveTemplate(tpl)}
                  className="inline-flex items-center gap-1.5 rounded bg-[#EF1717] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#d11313]"
                >
                  <Save className="h-3.5 w-3.5" />
                  Save Template
                </AsyncButton>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
