import { AsyncButton } from '../../components/AsyncAction';
import React, { useCallback, useEffect, useState } from 'react';
import { RotateCcw, Trash2 } from 'lucide-react';
import { apiFetch, formatDateIN, formatINR } from '../../lib/api';

interface DeletedMember {
  id: string;
  member_id: string;
  full_name: string;
  mobile: string;
  email: string | null;
  registration_date: string;
  deleted_at: string;
  days_remaining: number;
}

interface DeletedPlan {
  id: string;
  name: string;
  duration: number;
  duration_unit: string;
  price: number;
  deleted_at: string;
  days_remaining: number;
}

export const RecycleBinPage: React.FC = () => {
  const [members, setMembers] = useState<DeletedMember[]>([]);
  const [plans, setPlans] = useState<DeletedPlan[]>([]);
  const [retentionDays, setRetentionDays] = useState(30);
  const [loading, setLoading] = useState(true);
  const [toast, setToast] = useState<{ ok: boolean; msg: string } | null>(null);

  const loadBin = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{
        retentionDays: number;
        members: DeletedMember[];
        plans: DeletedPlan[];
      }>('/api/admin/recycle-bin');
      setRetentionDays(res.retentionDays || 30);
      setMembers(res.members);
      setPlans(res.plans);
    } catch (err) {
      setToast({
        ok: false,
        msg: err instanceof Error ? err.message : 'Failed to load Recycle Bin (check if backend is restarted)',
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadBin();
  }, [loadBin]);

  const handleRestore = async (type: 'member' | 'plan', id: string, label: string) => {
    setToast(null);
    try {
      await apiFetch('/api/admin/recycle-bin/restore', {
        method: 'POST',
        body: JSON.stringify({ type, id }),
      });
      setToast({ ok: true, msg: `Restored ${label}.` });
      await loadBin();
    } catch (err) {
      setToast({ ok: false, msg: err instanceof Error ? err.message : 'Restore failed' });
    }
  };

  const handlePermanentDelete = async (type: 'member' | 'plan', id: string, label: string) => {
    if (!window.confirm(`Permanently delete "${label}"? This cannot be undone.`)) return;
    setToast(null);
    try {
      await apiFetch(`/api/admin/recycle-bin/${type}/${id}`, { method: 'DELETE' });
      setToast({ ok: true, msg: `Permanently deleted ${label}.` });
      await loadBin();
    } catch (err) {
      setToast({ ok: false, msg: err instanceof Error ? err.message : 'Delete failed' });
    }
  };

  const handleEmptyBin = async () => {
    if (!window.confirm('Permanently delete ALL items in the Recycle Bin? This cannot be undone.')) {
      return;
    }
    setToast(null);
    try {
      await apiFetch('/api/admin/recycle-bin', { method: 'DELETE' });
      setToast({ ok: true, msg: 'Recycle Bin emptied.' });
      await loadBin();
    } catch (err) {
      setToast({ ok: false, msg: err instanceof Error ? err.message : 'Failed to empty bin' });
    }
  };

  const totalItems = members.length + plans.length;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="font-display text-2xl font-bold uppercase tracking-wide text-white sm:text-3xl">
            Recycle Bin
          </h1>
          <p className="mt-1 text-sm text-[#A0A0A0]">
            Deleted members and plans are kept for {retentionDays} days so you can restore anything
            deleted by mistake.
          </p>
        </div>
        {totalItems > 0 && (
          <AsyncButton
            type="button"
            action={() => handleEmptyBin()}
            className="inline-flex items-center gap-2 rounded-md border border-[#EF1717]/50 bg-[#EF1717]/10 px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-[#ff8a8a] hover:bg-[#EF1717] hover:text-white whitespace-nowrap"
          >
            <Trash2 className="h-3.5 w-3.5" />
            Empty Recycle Bin
          </AsyncButton>
        )}
      </div>

      {toast && (
        <div
          className={`rounded-md border px-4 py-3 text-sm ${
            toast.ok
              ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300'
              : 'border-[#EF1717]/40 bg-[#EF1717]/10 text-[#ff8a8a]'
          }`}
        >
          {toast.msg}
        </div>
      )}

      {loading ? (
        <div className="h-48 animate-pulse rounded-lg border border-white/10 bg-[#151515]" />
      ) : totalItems === 0 ? (
        <div className="rounded-lg border border-white/10 bg-[#151515] p-12 text-center">
          <Trash2 className="mx-auto h-8 w-8 text-[#737373]" />
          <p className="mt-3 text-sm font-medium text-white">Recycle Bin is empty</p>
          <p className="mt-1 text-xs text-[#A0A0A0]">
            Deleted members or membership plans will appear here for {retentionDays} days.
          </p>
        </div>
      ) : (
        <div className="space-y-6">
          {/* Deleted Members */}
          <div className="rounded-lg border border-white/10 bg-[#151515] overflow-hidden">
            <div className="border-b border-white/10 px-5 py-3.5 flex items-center justify-between">
              <h2 className="font-display text-base font-semibold uppercase tracking-wide text-white">
                Deleted Members ({members.length})
              </h2>
            </div>
            {members.length === 0 ? (
              <div className="p-6 text-xs text-[#A0A0A0]">No deleted members.</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr className="border-b border-white/10 text-xs text-[#A0A0A0]">
                      <th className="px-4 py-3">Member</th>
                      <th className="px-4 py-3">Mobile / Email</th>
                      <th className="px-4 py-3">Deleted On</th>
                      <th className="px-4 py-3">Auto-Purge In</th>
                      <th className="px-4 py-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/10">
                    {members.map((m) => (
                      <tr key={m.id}>
                        <td className="px-4 py-3">
                          <div className="font-semibold text-white">{m.full_name}</div>
                          <div className="font-mono-tabular text-xs text-[#A0A0A0]">
                            {m.member_id}
                          </div>
                        </td>
                        <td className="px-4 py-3 text-xs">
                          <div className="font-mono-tabular text-white">{m.mobile}</div>
                          <div className="text-[#A0A0A0]">{m.email || '—'}</div>
                        </td>
                        <td className="px-4 py-3 font-mono-tabular text-xs text-[#A0A0A0]">
                          {formatDateIN(String(m.deleted_at).slice(0, 10))}
                        </td>
                        <td className="px-4 py-3">
                          <span className="rounded bg-amber-500/15 px-2 py-0.5 font-mono-tabular text-xs text-amber-300">
                            {m.days_remaining}d left
                          </span>
                        </td>
                        <td className="px-4 py-3 text-right">
                          <div className="inline-flex items-center gap-2">
                            <AsyncButton
                              type="button"
                              action={() => handleRestore('member', m.id, m.full_name)}
                              className="inline-flex items-center gap-1.5 rounded border border-emerald-500/40 bg-emerald-500/10 px-3 py-1.5 text-xs font-semibold text-emerald-300 hover:bg-emerald-500/20"
                            >
                              <RotateCcw className="h-3.5 w-3.5" />
                              Restore
                            </AsyncButton>
                            <AsyncButton
                              type="button"
                              action={() => handlePermanentDelete('member', m.id, m.full_name)}
                              className="inline-flex items-center gap-1.5 rounded border border-white/10 bg-[#080808] px-3 py-1.5 text-xs text-[#A0A0A0] hover:border-[#EF1717] hover:text-[#ff8a8a]"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              Delete Forever
                            </AsyncButton>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Deleted Plans */}
          <div className="rounded-lg border border-white/10 bg-[#151515] overflow-hidden">
            <div className="border-b border-white/10 px-5 py-3.5">
              <h2 className="font-display text-base font-semibold uppercase tracking-wide text-white">
                Deleted Membership Plans ({plans.length})
              </h2>
            </div>
            {plans.length === 0 ? (
              <div className="p-6 text-xs text-[#A0A0A0]">No deleted plans.</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr className="border-b border-white/10 text-xs text-[#A0A0A0]">
                      <th className="px-4 py-3">Plan Name</th>
                      <th className="px-4 py-3">Duration / Price</th>
                      <th className="px-4 py-3">Deleted On</th>
                      <th className="px-4 py-3">Auto-Purge In</th>
                      <th className="px-4 py-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/10">
                    {plans.map((p) => (
                      <tr key={p.id}>
                        <td className="px-4 py-3 font-semibold text-white">{p.name}</td>
                        <td className="px-4 py-3 font-mono-tabular text-xs text-[#A0A0A0]">
                          {p.duration} {p.duration_unit} · {formatINR(p.price)}
                        </td>
                        <td className="px-4 py-3 font-mono-tabular text-xs text-[#A0A0A0]">
                          {formatDateIN(String(p.deleted_at).slice(0, 10))}
                        </td>
                        <td className="px-4 py-3">
                          <span className="rounded bg-amber-500/15 px-2 py-0.5 font-mono-tabular text-xs text-amber-300">
                            {p.days_remaining}d left
                          </span>
                        </td>
                        <td className="px-4 py-3 text-right">
                          <div className="inline-flex items-center gap-2">
                            <AsyncButton
                              type="button"
                              action={() => handleRestore('plan', p.id, p.name)}
                              className="inline-flex items-center gap-1.5 rounded border border-emerald-500/40 bg-emerald-500/10 px-3 py-1.5 text-xs font-semibold text-emerald-300 hover:bg-emerald-500/20"
                            >
                              <RotateCcw className="h-3.5 w-3.5" />
                              Restore
                            </AsyncButton>
                            <AsyncButton
                              type="button"
                              action={() => handlePermanentDelete('plan', p.id, p.name)}
                              className="inline-flex items-center gap-1.5 rounded border border-white/10 bg-[#080808] px-3 py-1.5 text-xs text-[#A0A0A0] hover:border-[#EF1717] hover:text-[#ff8a8a]"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              Delete Forever
                            </AsyncButton>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
