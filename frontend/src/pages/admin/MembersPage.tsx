import { AsyncButton } from '../../components/AsyncAction';
import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Download, Eye, FileSpreadsheet, Plus, Search, Trash2, Upload, X } from 'lucide-react';
import { apiDownload, apiFetch, formatDateIN, formatINR } from '../../lib/api';
import { StatusLabel } from '../../components/StatusBadge';
import { ManualWhatsAppAction } from '../../components/ManualWhatsAppAction';
import type { MemberRecord } from '../../types/gym';

export const MembersPage: React.FC = () => {
  const [members, setMembers] = useState<MemberRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [deleteTarget, setDeleteTarget] = useState<MemberRecord | null>(null);

  // Bulk Import state
  const [importOpen, setImportOpen] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [importResult, setImportResult] = useState<{
    totalRows: number;
    importedCount: number;
    skippedCount: number;
    failedCount: number;
    issues: Array<{ row: number; name: string; mobile: string; status: 'skipped' | 'failed'; reason: string }>;
  } | null>(null);

  const [loadError, setLoadError] = useState('');
  const requestGeneration = React.useRef(0);
  const loadMembers = useCallback(async () => {
    const generation = ++requestGeneration.current;
    setLoadError('');
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (search.trim()) params.set('search', search.trim());
      if (statusFilter !== 'all') params.set('status', statusFilter);
      const data = await apiFetch<{ members: MemberRecord[] }>(`/api/admin/members?${params.toString()}`);
      if (generation !== requestGeneration.current) return;
      setMembers(data.members);
    } catch (err) {
      if (generation === requestGeneration.current) setLoadError(err instanceof Error ? err.message : 'Unable to load records.');
    } finally {
      if (generation === requestGeneration.current) setLoading(false);
    }
  }, [search, statusFilter]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadMembers();
    }, 180);
    return () => clearTimeout(timer);
  }, [loadMembers]);

  const handleDelete = async () => {
    if (!deleteTarget) return;
    await apiFetch(`/api/admin/members/${deleteTarget.id}`, { method: 'DELETE' });
    setDeleteTarget(null);
    await loadMembers();
  };

  const handleBulkFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImportError(null);
    setImportResult(null);
    setImporting(true);

    try {
      const base64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const res = String(reader.result || '');
          resolve(res.includes(',') ? res.split(',')[1] : res);
        };
        reader.onerror = () => reject(new Error('Failed to read Excel file.'));
        reader.readAsDataURL(file);
      });

      const summary = await apiFetch<{
        totalRows: number;
        importedCount: number;
        skippedCount: number;
        failedCount: number;
        issues: Array<{ row: number; name: string; mobile: string; status: 'skipped' | 'failed'; reason: string }>;
      }>('/api/admin/import/members', {
        method: 'POST',
        body: JSON.stringify({ fileBase64: base64 }),
      });

      setImportResult(summary);
      if (summary.importedCount > 0) {
        await loadMembers();
      }
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'Bulk import failed.');
    } finally {
      setImporting(false);
      e.target.value = '';
    }
  };

  if (loadError) return (
    <div role="alert" className="space-y-3 text-sm text-red-300">
      <p>{loadError}</p><AsyncButton action={loadMembers} className="rounded border px-3 py-2">Retry</AsyncButton>
    </div>
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="font-display text-2xl font-bold uppercase tracking-wide text-white sm:text-3xl">
            Members Directory
          </h1>
          <p className="mt-1 text-sm text-[#A0A0A0]">
            Manage gym members, view profiles, track dues, and initiate renewals.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => {
              setImportError(null);
              setImportResult(null);
              setImportOpen(true);
            }}
            className="inline-flex items-center gap-2 rounded-md border border-white/15 bg-[#151515] px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-white hover:border-[#EF1717] whitespace-nowrap"
          >
            <FileSpreadsheet className="h-4 w-4 text-[#EF1717]" />
            Bulk Import (Excel)
          </button>
          <Link
            to="/admin/members/new"
            className="inline-flex items-center gap-2 rounded-md bg-[#EF1717] px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-white hover:bg-[#d11313] whitespace-nowrap"
          >
            <Plus className="h-4 w-4" />
            Add New Member
          </Link>
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-col gap-3 rounded-lg border border-white/10 bg-[#151515] p-4 sm:flex-row sm:items-center">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#A0A0A0]" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by Name, Mobile, or TX ID..."
            className="w-full rounded-md border border-white/10 bg-[#080808] py-2 pl-9 pr-3 text-sm text-white placeholder-[#737373] focus:border-[#EF1717] focus:outline-none"
          />
        </div>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="rounded-md border border-white/10 bg-[#080808] px-3 py-2 text-sm text-white focus:border-[#EF1717] focus:outline-none"
        >
          <option value="all">All Statuses</option>
          <option value="Active">Active</option>
          <option value="Expiring Soon">Expiring Soon</option>
          <option value="Expired">Expired</option>
          <option value="Pending Payment">Pending Payment</option>
          <option value="Suspended">Suspended</option>
        </select>
      </div>

      {/* Table */}
      <div className="overflow-x-auto rounded-lg border border-white/10 bg-[#151515]">
        {loading ? (
          <div className="space-y-2 p-4">
            {[1, 2, 3, 4].map((i) => (
              <div key={i} className="h-12 animate-pulse rounded bg-white/5" />
            ))}
          </div>
        ) : members.length === 0 ? (
          <div className="p-10 text-center">
            <p className="text-sm text-[#A0A0A0]">No members match the selected search or filter.</p>
            <Link
              to="/admin/members/new"
              className="mt-4 inline-flex items-center gap-2 rounded-md bg-[#EF1717] px-4 py-2 text-xs font-semibold uppercase tracking-wider text-white"
            >
              <Plus className="h-3.5 w-3.5" />
              Register Member
            </Link>
          </div>
        ) : (
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-white/10 text-xs font-semibold uppercase tracking-wider text-[#A0A0A0]">
                <th className="px-4 py-3.5">ID</th>
                <th className="px-4 py-3.5">Member</th>
                <th className="px-4 py-3.5">Plan</th>
                <th className="px-4 py-3.5">Expiry</th>
                <th className="px-4 py-3.5 text-right">Pending</th>
                <th className="px-4 py-3.5">Status</th>
                <th className="px-4 py-3.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/10">
              {members.map((m) => (
                <tr key={m.id} className="hover:bg-white/[0.02]">
                  <td className="px-4 py-3 font-mono-tabular text-xs font-semibold text-white">
                    {m.member_id}
                  </td>
                  <td className="px-4 py-3">
                    <Link to={`/admin/members/${m.id}`} className="font-medium text-white hover:text-[#EF1717]">
                      {m.full_name}
                    </Link>
                    <div className="font-mono-tabular text-xs text-[#A0A0A0]">{m.mobile}</div>
                  </td>
                  <td className="px-4 py-3 text-[#D4D4D4]">{m.plan_name || '—'}</td>
                  <td className="px-4 py-3 font-mono-tabular text-xs text-[#D4D4D4]">
                    {formatDateIN(m.expiry_date)}
                  </td>
                  <td className="px-4 py-3 text-right font-mono-tabular text-xs font-semibold text-amber-300">
                    {Number(m.pending_amount || 0) > 0 ? formatINR(m.pending_amount) : '—'}
                  </td>
                  <td className="px-4 py-3">
                    <StatusLabel status={m.computed_status || 'No Plan'} />
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex items-center justify-end gap-2">
                      <ManualWhatsAppAction
                        recipient={{
                          member_db_id: m.id,
                          member_id: m.member_id,
                          full_name: m.full_name,
                          mobile: m.mobile,
                          whatsapp_opt_in: m.whatsapp_opt_in,
                        }}
                        context={{
                          plan_name: m.plan_name,
                          expiry_date: m.expiry_date,
                          days_remaining: m.days_remaining,
                          pending_amount: m.pending_amount,
                          subscription_id: m.subscription_id,
                        }}
                        isExpiredMember={m.computed_status === 'Expired'}
                        defaultTemplate={m.has_pending_payment ? 'pending_payment' :
                          m.computed_status === 'Expired' ? 'expired_renewal' :
                            m.computed_status === 'Expiring Soon' ? 'expiry_soon' : 'welcome'}
                      />
                      <Link
                        to={`/admin/members/${m.id}`}
                        className="rounded border border-white/15 p-1.5 text-[#A0A0A0] hover:border-white/35 hover:text-white"
                        title="View Profile"
                      >
                        <Eye className="h-3.5 w-3.5" />
                      </Link>
                      <button
                        type="button"
                        onClick={() => setDeleteTarget(m)}
                        className="rounded border border-white/15 p-1.5 text-[#A0A0A0] hover:border-[#EF1717] hover:text-[#EF1717]"
                        title="Delete Member"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {importOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4">
          <div className="w-full max-w-xl rounded-lg border border-white/15 bg-[#151515] p-6 space-y-5 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-white/10 pb-3">
              <div className="flex items-center gap-2">
                <FileSpreadsheet className="h-5 w-5 text-[#EF1717]" />
                <h3 className="font-display text-lg font-bold uppercase text-white">
                  Bulk Import Members from Excel
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setImportOpen(false)}
                className="text-[#A0A0A0] hover:text-white"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="space-y-3 text-xs text-[#A0A0A0]">
              <div className="rounded-md border border-white/10 bg-[#0F0F0F] p-4 space-y-2.5">
                <div className="font-semibold text-white">Step 1: Download the Excel Format (.xlsx)</div>
                <p>
                  The template includes exact column headers, a sample row, and a second sheet listing
                  your active Membership Plans. Required columns: <span className="text-white">full_name</span>,{' '}
                  <span className="text-white">mobile</span>, and <span className="text-white">plan_name</span>.
                </p>
                <AsyncButton
                  type="button"
                  action={() => apiDownload('/api/admin/import/template', 'titanx_bulk_import_template.xlsx')
                  }
                  className="inline-flex items-center gap-2 rounded-md border border-white/20 bg-[#151515] px-3.5 py-2 text-xs font-semibold text-white hover:border-[#EF1717]"
                >
                  <Download className="h-3.5 w-3.5 text-[#EF1717]" />
                  Download Excel Format (.xlsx)
                </AsyncButton>
              </div>

              <div className="rounded-md border border-white/10 bg-[#0F0F0F] p-4 space-y-2.5">
                <div className="font-semibold text-white">Step 2: Upload Filled Excel File</div>
                <p>
                  Duplicate active mobile numbers are automatically skipped. Expiry date and fee are
                  auto-filled from your plan if left blank.
                </p>
                <label className="inline-flex cursor-pointer items-center gap-2 rounded-md bg-[#EF1717] px-4 py-2 text-xs font-semibold uppercase tracking-wider text-white hover:bg-[#d11313]">
                  <Upload className="h-3.5 w-3.5" />
                  <span>{importing ? 'Importing Members...' : 'Choose & Upload .xlsx File'}</span>
                  <input
                    type="file"
                    accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                    onChange={(e) => void handleBulkFileUpload(e)}
                    disabled={importing}
                    className="hidden"
                  />
                </label>
              </div>
            </div>

            {importError && (
              <div className="rounded-md border border-[#EF1717]/40 bg-[#EF1717]/10 px-4 py-3 text-xs text-[#ff8a8a]">
                {importError}
              </div>
            )}

            {importResult && (
              <div className="rounded-md border border-white/10 bg-[#0F0F0F] p-4 space-y-3">
                <div className="grid grid-cols-3 gap-2 text-center">
                  <div className="rounded bg-emerald-500/10 p-2">
                    <div className="font-display text-xl font-bold text-emerald-400">
                      {importResult.importedCount}
                    </div>
                    <div className="text-[11px] text-[#A0A0A0]">Imported</div>
                  </div>
                  <div className="rounded bg-amber-500/10 p-2">
                    <div className="font-display text-xl font-bold text-amber-300">
                      {importResult.skippedCount}
                    </div>
                    <div className="text-[11px] text-[#A0A0A0]">Skipped (Dup)</div>
                  </div>
                  <div className="rounded bg-[#EF1717]/10 p-2">
                    <div className="font-display text-xl font-bold text-[#ff8a8a]">
                      {importResult.failedCount}
                    </div>
                    <div className="text-[11px] text-[#A0A0A0]">Failed</div>
                  </div>
                </div>

                {importResult.issues.length > 0 && (
                  <div className="max-h-44 overflow-y-auto border-t border-white/10 pt-2 space-y-1.5 text-xs">
                    {importResult.issues.map((issue, idx) => (
                      <div key={idx} className="flex items-start justify-between gap-2 text-[11px]">
                        <span className="text-white">
                          Row {issue.row} ({issue.name} · {issue.mobile})
                        </span>
                        <span className={issue.status === 'skipped' ? 'text-amber-300' : 'text-[#ff8a8a]'}>
                          {issue.reason}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {deleteTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4">
          <div className="w-full max-w-sm rounded-lg border border-white/15 bg-[#151515] p-6">
            <h3 className="font-display text-lg font-bold uppercase text-white">Delete Member?</h3>
            <p className="mt-2 text-sm text-[#A0A0A0]">
              Remove <strong className="text-white">{deleteTarget.full_name}</strong> ({deleteTarget.member_id})
              from the active directory? Historical payment and subscription records remain archived.
            </p>
            <div className="mt-5 flex justify-end gap-3">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="rounded-md border border-white/15 px-4 py-2 text-xs font-medium text-[#A0A0A0] hover:text-white"
              >
                Cancel
              </button>
              <AsyncButton
                type="button"
                action={() => handleDelete()}
                className="rounded-md bg-[#EF1717] px-4 py-2 text-xs font-semibold text-white hover:bg-[#d11313]"
              >
                Confirm Delete
              </AsyncButton>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
