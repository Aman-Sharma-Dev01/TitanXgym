import { AsyncButton } from '../../components/AsyncAction';
import React, { useCallback, useEffect, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  Calendar,
  Download,
  FileSpreadsheet,
  RefreshCw,
  SlidersHorizontal,
} from 'lucide-react';
import { apiDownload, apiFetch, formatDateIN, formatINR } from '../../lib/api';
import { StatusLabel } from '../../components/StatusBadge';
import type { AnalyticsReport } from '../../types/gym';

const CHART_COLORS = ['#EF1717', '#FFFFFF', '#38BDF8', '#F59E0B', '#10B981', '#A855F7'];

const PRESETS = [
  { key: 'last_7d', label: 'Last 7 Days (Week)' },
  { key: 'last_30d', label: 'Last 30 Days' },
  { key: 'this_month', label: 'This Month' },
  { key: 'last_month', label: 'Last Month' },
  { key: 'last_90d', label: 'Last 90 Days' },
  { key: 'all', label: 'All Time' },
  { key: 'custom', label: 'Custom Range' },
] as const;

const ANALYTICS_SHEETS = [
  { key: 'summary', label: 'Executive Summary' },
  { key: 'daily', label: 'Daily Breakdown' },
  { key: 'plans', label: 'Plan Performance' },
  { key: 'payments', label: 'Payments' },
  { key: 'new_members', label: 'New Members' },
  { key: 'pending_dues', label: 'Pending Dues' },
] as const;

const CUSTOM_DATASETS: Array<{
  key: string;
  label: string;
  columns: Array<{ key: string; label: string }>;
}> = [
  {
    key: 'payments',
    label: 'Payments',
    columns: [
      { key: 'receipt_number', label: 'Receipt #' },
      { key: 'payment_date', label: 'Payment Date' },
      { key: 'member_id', label: 'Member ID' },
      { key: 'full_name', label: 'Member Name' },
      { key: 'mobile', label: 'Mobile' },
      { key: 'plan_name', label: 'Plan' },
      { key: 'payment_method', label: 'Method' },
      { key: 'amount', label: 'Amount (INR)' },
      { key: 'reference_id', label: 'Reference ID' },
      { key: 'notes', label: 'Notes' },
    ],
  },
  {
    key: 'all_members',
    label: 'All Members',
    columns: [
      { key: 'member_id', label: 'Member ID' },
      { key: 'full_name', label: 'Full Name' },
      { key: 'mobile', label: 'Mobile' },
      { key: 'email', label: 'Email' },
      { key: 'registration_date', label: 'Registered On' },
      { key: 'plan_name', label: 'Current Plan' },
      { key: 'start_date', label: 'Start Date' },
      { key: 'expiry_date', label: 'Expiry Date' },
      { key: 'days_remaining', label: 'Days Remaining' },
      { key: 'status', label: 'Status' },
      { key: 'total_fee', label: 'Total Fee' },
      { key: 'amount_paid', label: 'Paid' },
      { key: 'pending_amount', label: 'Pending' },
    ],
  },
  {
    key: 'pending_dues',
    label: 'Pending Dues',
    columns: [
      { key: 'member_id', label: 'Member ID' },
      { key: 'full_name', label: 'Member Name' },
      { key: 'mobile', label: 'Mobile' },
      { key: 'plan_name', label: 'Plan' },
      { key: 'expiry_date', label: 'Expiry Date' },
      { key: 'total_fee', label: 'Total Fee' },
      { key: 'amount_paid', label: 'Paid' },
      { key: 'pending_amount', label: 'Pending Due' },
    ],
  },
  {
    key: 'subscription_history',
    label: 'Subscriptions',
    columns: [
      { key: 'member_id', label: 'Member ID' },
      { key: 'full_name', label: 'Member Name' },
      { key: 'plan_name', label: 'Plan' },
      { key: 'start_date', label: 'Start Date' },
      { key: 'expiry_date', label: 'Expiry Date' },
      { key: 'status', label: 'Status' },
      { key: 'total_fee', label: 'Total Fee' },
      { key: 'amount_paid', label: 'Paid' },
      { key: 'pending_amount', label: 'Pending' },
    ],
  },
];

export const AnalyticsPage: React.FC = () => {
  const [preset, setPreset] = useState<string>('last_30d');
  const [fromDate, setFromDate] = useState<string>('');
  const [toDate, setToDate] = useState<string>('');
  const [data, setData] = useState<AnalyticsReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);

  const [detailTab, setDetailTab] = useState<
    'plans' | 'daily' | 'payments' | 'new_members' | 'pending_dues'
  >('plans');

  // Custom Excel Export Panel
  const [customOpen, setCustomOpen] = useState(false);
  const [selectedSheets, setSelectedSheets] = useState<string[]>(
    ANALYTICS_SHEETS.map((s) => s.key),
  );
  const [customDataset, setCustomDataset] = useState<string>('payments');
  const [customCols, setCustomCols] = useState<string[]>(
    CUSTOM_DATASETS[0].columns.map((c) => c.key),
  );
  const [customFrom, setCustomFrom] = useState<string>('');
  const [customTo, setCustomTo] = useState<string>('');
  const [customSearch, setCustomSearch] = useState<string>('');
  const [customTitle, setCustomTitle] = useState<string>('');

  const loadAnalytics = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ preset });
      if (preset === 'custom' && fromDate && toDate) {
        params.set('fromDate', fromDate);
        params.set('toDate', toDate);
      }
      const res = await apiFetch<AnalyticsReport>(`/api/admin/analytics?${params.toString()}`);
      setData(res);
      if (preset !== 'custom') {
        setFromDate(res.range.fromDate);
        setToDate(res.range.toDate);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load analytics');
    } finally {
      setLoading(false);
    }
  }, [preset, fromDate, toDate]);

  useEffect(() => {
    if (preset === 'custom' && (!fromDate || !toDate)) return;
    void loadAnalytics();
  }, [loadAnalytics, preset, fromDate, toDate]);

  const handleDownloadFullWorkbook = async (sheetsOverride?: string[]) => {
    setDownloading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ preset });
      if (preset === 'custom' && fromDate && toDate) {
        params.set('fromDate', fromDate);
        params.set('toDate', toDate);
      }
      if (sheetsOverride && sheetsOverride.length > 0) {
        params.set('sheets', sheetsOverride.join(','));
      }
      await apiDownload(
        `/api/admin/analytics/export?${params.toString()}`,
        `titanx_analytics_${fromDate || 'report'}.xlsx`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to download Excel');
    } finally {
      setDownloading(false);
    }
  };

  const handleDownloadCustomDataset = async () => {
    setDownloading(true);
    setError(null);
    try {
      await apiDownload('/api/admin/exports/custom', `titanx_${customDataset}_custom.xlsx`, {
        method: 'POST',
        body: JSON.stringify({
          datasetType: customDataset,
          fromDate: customFrom || undefined,
          toDate: customTo || undefined,
          search: customSearch || undefined,
          columns: customCols,
          sheetTitle: customTitle || undefined,
        }),
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to export custom Excel');
    } finally {
      setDownloading(false);
    }
  };

  const activeCustomDatasetDef =
    CUSTOM_DATASETS.find((d) => d.key === customDataset) || CUSTOM_DATASETS[0];

  const handleSelectCustomDataset = (key: string) => {
    setCustomDataset(key);
    const def = CUSTOM_DATASETS.find((d) => d.key === key);
    if (def) {
      setCustomCols(def.columns.map((c) => c.key));
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <h1 className="font-display text-2xl font-bold uppercase tracking-wide text-white sm:text-3xl">
            Detailed Analytics & Excel Reports
          </h1>
          <p className="mt-1 text-sm text-[#A0A0A0]">
            Revenue, new members, renewals, plan performance, dues, and custom colored Excel exports.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => setCustomOpen((v) => !v)}
            className="inline-flex items-center gap-2 rounded-md border border-white/15 bg-[#151515] px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-white hover:border-[#EF1717]"
          >
            <SlidersHorizontal className="h-3.5 w-3.5 text-[#EF1717]" />
            Custom Excel Builder
          </button>
          <AsyncButton
            type="button"
            disabled={downloading || !data}
            action={() => handleDownloadFullWorkbook()}
            className="inline-flex items-center gap-2 rounded-md bg-[#EF1717] px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-white hover:bg-[#d11313] disabled:opacity-60"
          >
            <FileSpreadsheet className="h-4 w-4" />
            {downloading ? 'Generating Excel...' : 'Export Full Analytics (.xlsx)'}
          </AsyncButton>
        </div>
      </div>

      {/* Date Range Presets + Custom Picker */}
      <div className="rounded-lg border border-white/10 bg-[#151515] p-4 space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <Calendar className="h-4 w-4 text-[#EF1717] mr-1" />
          {PRESETS.map((p) => (
            <button
              key={p.key}
              type="button"
              onClick={() => setPreset(p.key)}
              className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                preset === p.key
                  ? 'bg-[#EF1717] text-white'
                  : 'border border-white/10 bg-[#080808] text-[#A0A0A0] hover:text-white'
              }`}
            >
              {p.label}
            </button>
          ))}
          <AsyncButton
            type="button"
            action={() => loadAnalytics()}
            className="ml-auto inline-flex items-center gap-1.5 rounded-md border border-white/10 bg-[#080808] px-3 py-1.5 text-xs text-[#A0A0A0] hover:text-white"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </AsyncButton>
        </div>

        <div className="flex flex-wrap items-center gap-3 pt-1">
          <div className="flex items-center gap-2">
            <label className="text-xs text-[#A0A0A0]">From</label>
            <input
              type="date"
              value={fromDate}
              onChange={(e) => {
                setPreset('custom');
                setFromDate(e.target.value);
              }}
              className="rounded border border-white/10 bg-[#080808] px-3 py-1.5 text-xs text-white"
            />
          </div>
          <div className="flex items-center gap-2">
            <label className="text-xs text-[#A0A0A0]">To</label>
            <input
              type="date"
              value={toDate}
              onChange={(e) => {
                setPreset('custom');
                setToDate(e.target.value);
              }}
              className="rounded border border-white/10 bg-[#080808] px-3 py-1.5 text-xs text-white"
            />
          </div>
          {data && (
            <span className="text-xs text-[#A0A0A0]">
              Showing: <span className="text-white font-medium">{data.range.label}</span> (
              {formatDateIN(data.range.fromDate)} – {formatDateIN(data.range.toDate)})
            </span>
          )}
        </div>
      </div>

      {/* Custom Excel Builder Panel */}
      {customOpen && (
        <div className="rounded-lg border border-[#EF1717]/40 bg-[#151515] p-5 space-y-5">
          <div className="flex items-center justify-between border-b border-white/10 pb-3">
            <div>
              <h2 className="font-display text-lg font-semibold uppercase text-white">
                Custom Colored Excel Export Builder
              </h2>
              <p className="text-xs text-[#A0A0A0]">
                Export selected analytics sheets or build a custom dataset export with chosen columns.
              </p>
            </div>
          </div>

          <div className="grid gap-6 lg:grid-cols-2">
            {/* Multi-sheet Analytics Picker */}
            <div className="rounded-md border border-white/10 bg-[#0F0F0F] p-4 space-y-3">
              <div className="text-xs font-semibold uppercase tracking-wider text-white">
                1. Multi-Sheet Analytics Workbook ({fromDate} to {toDate})
              </div>
              <div className="grid grid-cols-2 gap-2">
                {ANALYTICS_SHEETS.map((s) => (
                  <label key={s.key} className="flex items-center gap-2 text-xs text-[#EAEAEA] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={selectedSheets.includes(s.key)}
                      onChange={(e) =>
                        setSelectedSheets((prev) =>
                          e.target.checked
                            ? [...prev, s.key]
                            : prev.filter((k) => k !== s.key),
                        )
                      }
                      className="accent-[#EF1717]"
                    />
                    {s.label}
                  </label>
                ))}
              </div>
              <AsyncButton
                type="button"
                disabled={downloading || selectedSheets.length === 0}
                action={() => handleDownloadFullWorkbook(selectedSheets)}
                className="inline-flex items-center gap-2 rounded-md bg-[#EF1717] px-4 py-2 text-xs font-semibold text-white hover:bg-[#d11313] disabled:opacity-50"
              >
                <Download className="h-3.5 w-3.5" />
                Download Selected Sheets (.xlsx)
              </AsyncButton>
            </div>

            {/* Custom Dataset & Columns Picker */}
            <div className="rounded-md border border-white/10 bg-[#0F0F0F] p-4 space-y-3">
              <div className="text-xs font-semibold uppercase tracking-wider text-white">
                2. Custom Dataset & Column Export
              </div>
              <div className="grid gap-2.5 sm:grid-cols-2">
                <div>
                  <label className="block text-[11px] text-[#A0A0A0]">Dataset</label>
                  <select
                    value={customDataset}
                    onChange={(e) => handleSelectCustomDataset(e.target.value)}
                    className="mt-1 w-full rounded border border-white/10 bg-[#080808] px-2.5 py-1.5 text-xs text-white"
                  >
                    {CUSTOM_DATASETS.map((d) => (
                      <option key={d.key} value={d.key}>
                        {d.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] text-[#A0A0A0]">Custom Sheet Title (Optional)</label>
                  <input
                    type="text"
                    value={customTitle}
                    onChange={(e) => setCustomTitle(e.target.value)}
                    placeholder={activeCustomDatasetDef.label}
                    className="mt-1 w-full rounded border border-white/10 bg-[#080808] px-2.5 py-1.5 text-xs text-white"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-[#A0A0A0]">From Date</label>
                  <input
                    type="date"
                    value={customFrom}
                    onChange={(e) => setCustomFrom(e.target.value)}
                    className="mt-1 w-full rounded border border-white/10 bg-[#080808] px-2.5 py-1.5 text-xs text-white"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-[#A0A0A0]">To Date</label>
                  <input
                    type="date"
                    value={customTo}
                    onChange={(e) => setCustomTo(e.target.value)}
                    className="mt-1 w-full rounded border border-white/10 bg-[#080808] px-2.5 py-1.5 text-xs text-white"
                  />
                </div>
              </div>
              <div>
                <label className="block text-[11px] text-[#A0A0A0]">Search Filter (Name / ID / Mobile)</label>
                <input
                  type="text"
                  value={customSearch}
                  onChange={(e) => setCustomSearch(e.target.value)}
                  placeholder="Optional filter..."
                  className="mt-1 w-full rounded border border-white/10 bg-[#080808] px-2.5 py-1.5 text-xs text-white"
                />
              </div>
              <div>
                <span className="block text-[11px] text-[#A0A0A0] mb-1.5">Columns to Include</span>
                <div className="flex flex-wrap gap-2">
                  {activeCustomDatasetDef.columns.map((col) => (
                    <label
                      key={col.key}
                      className="flex items-center gap-1.5 rounded border border-white/10 bg-[#080808] px-2 py-1 text-[11px] text-white cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={customCols.includes(col.key)}
                        onChange={(e) =>
                          setCustomCols((prev) =>
                            e.target.checked
                              ? [...prev, col.key]
                              : prev.filter((c) => c !== col.key),
                          )
                        }
                        className="accent-[#EF1717]"
                      />
                      {col.label}
                    </label>
                  ))}
                </div>
              </div>
              <AsyncButton
                type="button"
                disabled={downloading || customCols.length === 0}
                action={() => handleDownloadCustomDataset()}
                className="inline-flex items-center gap-2 rounded-md border border-white/20 bg-white/10 px-4 py-2 text-xs font-semibold text-white hover:bg-[#EF1717] hover:border-[#EF1717] disabled:opacity-50"
              >
                <Download className="h-3.5 w-3.5" />
                Export Custom Excel (.xlsx)
              </AsyncButton>
            </div>
          </div>
        </div>
      )}

      {error && (
        <div className="rounded-md border border-[#EF1717]/40 bg-[#EF1717]/10 px-4 py-3 text-sm text-[#ff8a8a]">
          {error}
        </div>
      )}

      {loading || !data ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {Array.from({ length: 8 }).map((_, i) => (
            <div key={i} className="h-24 animate-pulse rounded-lg border border-white/10 bg-[#151515]" />
          ))}
        </div>
      ) : (
        <>
          {/* KPI Cards */}
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-lg border border-white/10 bg-[#151515] p-5">
              <div className="text-xs text-[#A0A0A0]">Total Revenue (Period)</div>
              <div className="mt-2 font-display text-2xl font-bold text-white">
                {formatINR(data.kpis.totalRevenue)}
              </div>
              <div className="mt-1 text-[11px] text-[#737373]">
                {data.kpis.paymentCount} payments · Avg {formatINR(data.kpis.avgPaymentValue)}
              </div>
            </div>

            <div className="rounded-lg border border-white/10 bg-[#151515] p-5">
              <div className="text-xs text-[#A0A0A0]">New vs Renewal Revenue</div>
              <div className="mt-2 font-display text-xl font-bold text-white">
                {formatINR(data.kpis.newMemberRevenue)}{' '}
                <span className="text-sm font-normal text-[#A0A0A0]">/</span>{' '}
                <span className="text-emerald-400">{formatINR(data.kpis.renewalRevenue)}</span>
              </div>
              <div className="mt-1 text-[11px] text-[#737373]">
                New registrations / Renewals & dues
              </div>
            </div>

            <div className="rounded-lg border border-white/10 bg-[#151515] p-5">
              <div className="text-xs text-[#A0A0A0]">New Members & Renewals</div>
              <div className="mt-2 font-display text-2xl font-bold text-white">
                +{data.kpis.newMembersCount}{' '}
                <span className="text-sm font-normal text-[#A0A0A0]">
                  / {data.kpis.renewalsCount} renewals
                </span>
              </div>
              <div className="mt-1 text-[11px] text-[#737373]">
                {data.kpis.paymentCount} payments in period
              </div>
            </div>

            <div className="rounded-lg border border-white/10 bg-[#151515] p-5">
              <div className="text-xs text-[#A0A0A0]">Total Pending Dues (Live)</div>
              <div
                className={`mt-2 font-display text-2xl font-bold ${
                  data.kpis.totalPendingDues > 0 ? 'text-amber-300' : 'text-emerald-400'
                }`}
              >
                {formatINR(data.kpis.totalPendingDues)}
              </div>
              <div className="mt-1 text-[11px] text-[#737373]">
                Across {data.pendingDues.length} member(s)
              </div>
            </div>

            <div className="rounded-lg border border-white/10 bg-[#151515] p-5">
              <div className="text-xs text-[#A0A0A0]">Total Members (Live)</div>
              <div className="mt-2 font-display text-2xl font-bold text-white">
                {data.kpis.totalMembers}
              </div>
              <div className="mt-1 text-[11px] text-emerald-400">
                {data.kpis.activeMembers} Active
              </div>
            </div>

            <div className="rounded-lg border border-white/10 bg-[#151515] p-5">
              <div className="text-xs text-[#A0A0A0]">Expiring Soon</div>
              <div className="mt-2 font-display text-2xl font-bold text-amber-300">
                {data.kpis.expiringSoon}
              </div>
              <div className="mt-1 text-[11px] text-[#737373]">Within next 7 days</div>
            </div>

            <div className="rounded-lg border border-white/10 bg-[#151515] p-5">
              <div className="text-xs text-[#A0A0A0]">Expired Members</div>
              <div className="mt-2 font-display text-2xl font-bold text-[#ff6b6b]">
                {data.kpis.expiredMembers}
              </div>
              <div className="mt-1 text-[11px] text-[#737373]">Win-back candidates</div>
            </div>

            <div className="rounded-lg border border-white/10 bg-[#151515] p-5">
              <div className="text-xs text-[#A0A0A0]">Pending Payment / Suspended</div>
              <div className="mt-2 font-display text-2xl font-bold text-white">
                {data.kpis.pendingPaymentMembers}{' '}
                <span className="text-sm font-normal text-[#A0A0A0]">
                  / {data.kpis.suspendedMembers}
                </span>
              </div>
              <div className="mt-1 text-[11px] text-[#737373]">Live subscription states</div>
            </div>
          </div>

          {/* Charts */}
          <div className="grid gap-6 lg:grid-cols-2">
            {/* Revenue Trend */}
            <div className="rounded-lg border border-white/10 bg-[#151515] p-5">
              <h2 className="font-display text-base font-semibold uppercase tracking-wide text-white mb-4">
                Daily Revenue Trend
              </h2>
              <div className="h-64">
                {data.dailySeries.length === 0 ? (
                  <div className="flex h-full items-center justify-center text-xs text-[#A0A0A0]">
                    No revenue data in selected date range.
                  </div>
                ) : (
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={data.dailySeries}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#262626" />
                      <XAxis dataKey="date" stroke="#A0A0A0" tick={{ fontSize: 11 }} />
                      <YAxis stroke="#A0A0A0" tick={{ fontSize: 11 }} />
                      <Tooltip
                        contentStyle={{ backgroundColor: '#0F0F0F', border: '1px solid #333', fontSize: 12 }}
                        formatter={(val: unknown) => formatINR(Number(val))}
                      />
                      <Bar dataKey="revenue" name="Revenue" fill="#EF1717" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                )}
              </div>
            </div>

            {/* New Members & Renewals */}
            <div className="rounded-lg border border-white/10 bg-[#151515] p-5">
              <h2 className="font-display text-base font-semibold uppercase tracking-wide text-white mb-4">
                New Members & Renewals
              </h2>
              <div className="h-64">
                {data.dailySeries.length === 0 ? (
                  <div className="flex h-full items-center justify-center text-xs text-[#A0A0A0]">
                    No activity recorded in selected date range.
                  </div>
                ) : (
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={data.dailySeries}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#262626" />
                      <XAxis dataKey="date" stroke="#A0A0A0" tick={{ fontSize: 11 }} />
                      <YAxis stroke="#A0A0A0" tick={{ fontSize: 11 }} allowDecimals={false} />
                      <Tooltip
                        contentStyle={{ backgroundColor: '#0F0F0F', border: '1px solid #333', fontSize: 12 }}
                      />
                      <Legend wrapperStyle={{ fontSize: 11 }} />
                      <Line type="monotone" dataKey="newMembers" name="New Members" stroke="#EF1717" strokeWidth={2} />
                      <Line type="monotone" dataKey="renewals" name="Renewals" stroke="#10B981" strokeWidth={2} />
                    </LineChart>
                  </ResponsiveContainer>
                )}
              </div>
            </div>

            {/* Payment Methods */}
            <div className="rounded-lg border border-white/10 bg-[#151515] p-5">
              <h2 className="font-display text-base font-semibold uppercase tracking-wide text-white mb-4">
                Revenue by Payment Method
              </h2>
              {data.paymentMethods.length === 0 ? (
                <div className="flex h-56 items-center justify-center text-xs text-[#A0A0A0]">
                  No payments in selected period.
                </div>
              ) : (
                <div className="grid items-center gap-4 sm:grid-cols-2">
                  <div className="h-56">
                    <ResponsiveContainer width="100%" height="100%">
                      <PieChart>
                        <Pie
                          data={data.paymentMethods}
                          dataKey="revenue"
                          nameKey="method"
                          cx="50%"
                          cy="50%"
                          innerRadius={45}
                          outerRadius={80}
                        >
                          {data.paymentMethods.map((_, idx) => (
                            <Cell key={idx} fill={CHART_COLORS[idx % CHART_COLORS.length]} />
                          ))}
                        </Pie>
                        <Tooltip
                          contentStyle={{ backgroundColor: '#0F0F0F', border: '1px solid #333', fontSize: 12 }}
                          formatter={(val: unknown) => formatINR(Number(val))}
                        />
                      </PieChart>
                    </ResponsiveContainer>
                  </div>
                  <div className="space-y-2.5">
                    {data.paymentMethods.map((pm, idx) => (
                      <div key={pm.method} className="flex items-center justify-between text-xs">
                        <div className="flex items-center gap-2">
                          <span
                            className="h-2.5 w-2.5 rounded-full"
                            style={{ backgroundColor: CHART_COLORS[idx % CHART_COLORS.length] }}
                          />
                          <span className="text-white font-medium">{pm.method}</span>
                          <span className="text-[#737373]">({pm.count})</span>
                        </div>
                        <div className="font-mono-tabular text-white">
                          {formatINR(pm.revenue)} <span className="text-[#737373]">({pm.sharePct}%)</span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Plan Performance */}
            <div className="rounded-lg border border-white/10 bg-[#151515] p-5">
              <h2 className="font-display text-base font-semibold uppercase tracking-wide text-white mb-4">
                Plan Revenue (Collected vs Pending)
              </h2>
              <div className="h-56">
                {data.planPerformance.length === 0 ? (
                  <div className="flex h-full items-center justify-center text-xs text-[#A0A0A0]">
                    No plan subscriptions started in selected period.
                  </div>
                ) : (
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={data.planPerformance}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#262626" />
                      <XAxis dataKey="planName" stroke="#A0A0A0" tick={{ fontSize: 11 }} />
                      <YAxis stroke="#A0A0A0" tick={{ fontSize: 11 }} />
                      <Tooltip
                        contentStyle={{ backgroundColor: '#0F0F0F', border: '1px solid #333', fontSize: 12 }}
                        formatter={(val: unknown) => formatINR(Number(val))}
                      />
                      <Legend wrapperStyle={{ fontSize: 11 }} />
                      <Bar dataKey="collected" name="Collected" fill="#10B981" radius={[4, 4, 0, 0]} />
                      <Bar dataKey="pending" name="Pending" fill="#F59E0B" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                )}
              </div>
            </div>
          </div>

          {/* Detailed Data Tables */}
          <div className="rounded-lg border border-white/10 bg-[#151515]">
            <div className="flex flex-wrap gap-2 border-b border-white/10 px-4">
              {[
                { key: 'plans', label: `Plan Performance (${data.planPerformance.length})` },
                { key: 'daily', label: `Daily Breakdown (${data.dailySeries.length})` },
                { key: 'payments', label: `Payments (${data.payments.length})` },
                { key: 'new_members', label: `New Members (${data.newMembers.length})` },
                { key: 'pending_dues', label: `Pending Dues (${data.pendingDues.length})` },
              ].map((t) => (
                <button
                  key={t.key}
                  type="button"
                  onClick={() => setDetailTab(t.key as typeof detailTab)}
                  className={`border-b-2 px-4 py-3 text-xs font-semibold uppercase tracking-wider transition-colors whitespace-nowrap ${
                    detailTab === t.key
                      ? 'border-[#EF1717] text-white'
                      : 'border-transparent text-[#A0A0A0] hover:text-white'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            <div className="overflow-x-auto p-4">
              {detailTab === 'plans' && (
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-white/10 text-[#A0A0A0]">
                      <th className="py-2.5 pr-4">Plan Name</th>
                      <th className="py-2.5 pr-4">Subscriptions</th>
                      <th className="py-2.5 pr-4">Total Billed</th>
                      <th className="py-2.5 pr-4">Collected</th>
                      <th className="py-2.5">Pending</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/10">
                    {data.planPerformance.map((p) => (
                      <tr key={p.planName}>
                        <td className="py-2.5 pr-4 font-semibold text-white">{p.planName}</td>
                        <td className="py-2.5 pr-4 font-mono-tabular text-white">{p.subscriptionsCount}</td>
                        <td className="py-2.5 pr-4 font-mono-tabular text-white">{formatINR(p.totalFee)}</td>
                        <td className="py-2.5 pr-4 font-mono-tabular text-emerald-400">{formatINR(p.collected)}</td>
                        <td className="py-2.5 font-mono-tabular text-amber-300">{formatINR(p.pending)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}

              {detailTab === 'daily' && (
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-white/10 text-[#A0A0A0]">
                      <th className="py-2.5 pr-4">Date</th>
                      <th className="py-2.5 pr-4">Revenue</th>
                      <th className="py-2.5 pr-4">Transactions</th>
                      <th className="py-2.5 pr-4">New Members</th>
                      <th className="py-2.5">Renewals</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/10">
                    {data.dailySeries.map((d) => (
                      <tr key={d.date}>
                        <td className="py-2.5 pr-4 font-mono-tabular text-white">{formatDateIN(d.date)}</td>
                        <td className="py-2.5 pr-4 font-mono-tabular text-emerald-400">{formatINR(d.revenue)}</td>
                        <td className="py-2.5 pr-4 font-mono-tabular text-white">{d.transactions}</td>
                        <td className="py-2.5 pr-4 font-mono-tabular text-white">{d.newMembers}</td>
                        <td className="py-2.5 font-mono-tabular text-white">{d.renewals}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}

              {detailTab === 'payments' && (
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-white/10 text-[#A0A0A0]">
                      <th className="py-2.5 pr-4">Receipt #</th>
                      <th className="py-2.5 pr-4">Date</th>
                      <th className="py-2.5 pr-4">Member</th>
                      <th className="py-2.5 pr-4">Plan</th>
                      <th className="py-2.5 pr-4">Method</th>
                      <th className="py-2.5">Amount</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/10">
                    {data.payments.map((p) => (
                      <tr key={p.id}>
                        <td className="py-2.5 pr-4 font-mono-tabular text-white">{p.receipt_number}</td>
                        <td className="py-2.5 pr-4 font-mono-tabular text-[#A0A0A0]">{formatDateIN(p.payment_date)}</td>
                        <td className="py-2.5 pr-4 text-white">
                          {p.full_name} <span className="text-[#737373]">({p.member_id})</span>
                        </td>
                        <td className="py-2.5 pr-4 text-[#A0A0A0]">{p.plan_name}</td>
                        <td className="py-2.5 pr-4 text-white">{p.payment_method}</td>
                        <td className="py-2.5 font-mono-tabular text-emerald-400">{formatINR(p.amount)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}

              {detailTab === 'new_members' && (
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-white/10 text-[#A0A0A0]">
                      <th className="py-2.5 pr-4">Member ID</th>
                      <th className="py-2.5 pr-4">Name</th>
                      <th className="py-2.5 pr-4">Mobile</th>
                      <th className="py-2.5 pr-4">Registered</th>
                      <th className="py-2.5 pr-4">Plan</th>
                      <th className="py-2.5 pr-4">Status</th>
                      <th className="py-2.5">Paid / Pending</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/10">
                    {data.newMembers.map((m) => (
                      <tr key={m.id}>
                        <td className="py-2.5 pr-4 font-mono-tabular text-white">{m.member_id}</td>
                        <td className="py-2.5 pr-4 font-medium text-white">{m.full_name}</td>
                        <td className="py-2.5 pr-4 font-mono-tabular text-[#A0A0A0]">{m.mobile}</td>
                        <td className="py-2.5 pr-4 font-mono-tabular text-[#A0A0A0]">{formatDateIN(m.registration_date)}</td>
                        <td className="py-2.5 pr-4 text-white">{m.plan_name}</td>
                        <td className="py-2.5 pr-4"><StatusLabel status={m.status} /></td>
                        <td className="py-2.5 font-mono-tabular text-white">
                          {formatINR(m.amount_paid)} /{' '}
                          <span className={m.pending_amount > 0 ? 'text-amber-300' : 'text-emerald-400'}>
                            {formatINR(m.pending_amount)}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}

              {detailTab === 'pending_dues' && (
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-white/10 text-[#A0A0A0]">
                      <th className="py-2.5 pr-4">Member ID</th>
                      <th className="py-2.5 pr-4">Name</th>
                      <th className="py-2.5 pr-4">Mobile</th>
                      <th className="py-2.5 pr-4">Plan</th>
                      <th className="py-2.5 pr-4">Expiry</th>
                      <th className="py-2.5 pr-4">Status</th>
                      <th className="py-2.5">Pending Due</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/10">
                    {data.pendingDues.map((d) => (
                      <tr key={d.id}>
                        <td className="py-2.5 pr-4 font-mono-tabular text-white">{d.member_id}</td>
                        <td className="py-2.5 pr-4 font-medium text-white">{d.full_name}</td>
                        <td className="py-2.5 pr-4 font-mono-tabular text-[#A0A0A0]">{d.mobile}</td>
                        <td className="py-2.5 pr-4 text-white">{d.plan_name}</td>
                        <td className="py-2.5 pr-4 font-mono-tabular text-[#A0A0A0]">{formatDateIN(d.expiry_date)}</td>
                        <td className="py-2.5 pr-4"><StatusLabel status={d.status} /></td>
                        <td className="py-2.5 font-mono-tabular font-semibold text-amber-300">
                          {formatINR(d.pending_amount)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
};
