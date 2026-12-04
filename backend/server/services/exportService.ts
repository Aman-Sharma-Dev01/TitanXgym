import ExcelJS from 'exceljs';
import {
  MemberModel,
  PaymentModel,
  SubscriptionModel,
} from '../models/index.ts';
import { computeSubscriptionState, getTodayIST } from '../utils/time.ts';
import type { AnalyticsReport } from './analyticsService.ts';

export type ExportType =
  | 'all_members'
  | 'active_members'
  | 'expired_members'
  | 'expiring_soon'
  | 'subscription_history'
  | 'payments'
  | 'pending_dues'
  | 'daily_revenue'
  | 'monthly_revenue';

interface ExportDataset {
  sheetName: string;
  filenamePrefix: string;
  columns: { header: string; key: string; width: number; isCurrency?: boolean }[];
  rows: Record<string, string | number>[];
}

export async function buildExportDataset(
  type: ExportType,
  filters: { startDate?: string; endDate?: string; search?: string } = {},
): Promise<ExportDataset> {
  const todayIST = getTodayIST();
  const search = (filters.search || '').trim().toLowerCase();

  if (
    type === 'all_members' ||
    type === 'active_members' ||
    type === 'expired_members' ||
    type === 'expiring_soon'
  ) {
    const members = (await MemberModel.find({ deleted_at: null }).sort({ _id: -1 }).lean()) as Array<
      Record<string, unknown>
    >;
    const currentSubs = (await SubscriptionModel.find({ is_current: true }).lean()) as Array<
      Record<string, unknown>
    >;
    const subMap = new Map(currentSubs.map((s) => [String(s.member_db_id), s]));

    const rows: Record<string, string | number>[] = [];
    for (const m of members) {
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
        : { status: 'No Plan', daysRemaining: 0 };

      if (type === 'active_members' && state.status !== 'Active' && state.status !== 'Pending Payment') continue;
      if (type === 'expired_members' && state.status !== 'Expired') continue;
      if (type === 'expiring_soon' && state.status !== 'Expiring Soon') continue;

      if (
        search &&
        !String(m.full_name).toLowerCase().includes(search) &&
        !String(m.mobile).toLowerCase().includes(search) &&
        !String(m.member_id).toLowerCase().includes(search)
      ) {
        continue;
      }

      if (filters.startDate && String(m.registration_date) < filters.startDate) continue;
      if (filters.endDate && String(m.registration_date) > filters.endDate) continue;

      rows.push({
        member_id: String(m.member_id),
        full_name: String(m.full_name),
        mobile: String(m.mobile),
        email: String(m.email || ''),
        registration_date: String(m.registration_date),
        plan_name: String(sub?.plan_name || 'None'),
        start_date: String(sub?.start_date || ''),
        expiry_date: String(sub?.expiry_date || ''),
        days_remaining: hasSub ? state.daysRemaining : 0,
        status: state.status,
        total_fee: Number(sub?.total_fee || 0),
        amount_paid: Number(sub?.amount_paid || 0),
        pending_amount: Number(sub?.pending_amount || 0),
      });
    }

    const titleMap: Record<string, string> = {
      all_members: 'All Members',
      active_members: 'Active Members',
      expired_members: 'Expired Members',
      expiring_soon: 'Expiring Soon',
    };

    return {
      sheetName: titleMap[type],
      filenamePrefix: `titanx_${type}`,
      columns: [
        { header: 'Member ID', key: 'member_id', width: 14 },
        { header: 'Full Name', key: 'full_name', width: 24 },
        { header: 'Mobile', key: 'mobile', width: 16 },
        { header: 'Email', key: 'email', width: 26 },
        { header: 'Registered On', key: 'registration_date', width: 14 },
        { header: 'Current Plan', key: 'plan_name', width: 20 },
        { header: 'Start Date', key: 'start_date', width: 14 },
        { header: 'Expiry Date', key: 'expiry_date', width: 14 },
        { header: 'Days Remaining', key: 'days_remaining', width: 15 },
        { header: 'Status', key: 'status', width: 16 },
        { header: 'Total Fee (INR)', key: 'total_fee', width: 16, isCurrency: true },
        { header: 'Paid (INR)', key: 'amount_paid', width: 15, isCurrency: true },
        { header: 'Pending (INR)', key: 'pending_amount', width: 16, isCurrency: true },
      ],
      rows,
    };
  }

  if (type === 'subscription_history') {
    const subs = (await SubscriptionModel.find()
      .populate('member_db_id')
      .sort({ _id: -1 })
      .lean()) as Array<Record<string, unknown>>;

    const rows = subs
      .filter((s) => {
        const mem = s.member_db_id as Record<string, unknown> | null;
        if (!mem || mem.deleted_at) return false;
        if (filters.startDate && String(s.start_date) < filters.startDate) return false;
        if (filters.endDate && String(s.start_date) > filters.endDate) return false;
        if (
          search &&
          !String(mem.full_name).toLowerCase().includes(search) &&
          !String(mem.member_id).toLowerCase().includes(search)
        ) {
          return false;
        }
        return true;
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
          member_id: String(mem.member_id),
          full_name: String(mem.full_name),
          mobile: String(mem.mobile),
          plan_name: String(s.plan_name),
          start_date: String(s.start_date),
          expiry_date: String(s.expiry_date),
          status: state.status,
          total_fee: Number(s.total_fee || 0),
          amount_paid: Number(s.amount_paid || 0),
          pending_amount: Number(s.pending_amount || 0),
          is_current: s.is_current ? 'Current' : 'Historical',
        };
      });

    return {
      sheetName: 'Subscription History',
      filenamePrefix: 'titanx_subscriptions',
      columns: [
        { header: 'Member ID', key: 'member_id', width: 14 },
        { header: 'Member Name', key: 'full_name', width: 24 },
        { header: 'Mobile', key: 'mobile', width: 15 },
        { header: 'Plan Name', key: 'plan_name', width: 20 },
        { header: 'Start Date', key: 'start_date', width: 14 },
        { header: 'Expiry Date', key: 'expiry_date', width: 14 },
        { header: 'Status', key: 'status', width: 16 },
        { header: 'Total Fee (INR)', key: 'total_fee', width: 16, isCurrency: true },
        { header: 'Paid (INR)', key: 'amount_paid', width: 15, isCurrency: true },
        { header: 'Pending (INR)', key: 'pending_amount', width: 15, isCurrency: true },
        { header: 'Record Type', key: 'is_current', width: 14 },
      ],
      rows,
    };
  }

  if (type === 'payments') {
    const raw = (await PaymentModel.find()
      .populate('member_db_id')
      .populate('subscription_id')
      .sort({ payment_date: -1, _id: -1 })
      .lean()) as Array<Record<string, unknown>>;

    const rows = raw
      .filter((p) => {
        const mem = p.member_db_id as Record<string, unknown> | null;
        if (!mem) return false;
        if (filters.startDate && String(p.payment_date) < filters.startDate) return false;
        if (filters.endDate && String(p.payment_date) > filters.endDate) return false;
        if (
          search &&
          !String(mem.full_name).toLowerCase().includes(search) &&
          !String(mem.member_id).toLowerCase().includes(search) &&
          !String(p.receipt_number).toLowerCase().includes(search)
        ) {
          return false;
        }
        return true;
      })
      .map((p) => {
        const mem = p.member_db_id as Record<string, unknown>;
        const sub = p.subscription_id as Record<string, unknown> | null;
        return {
          receipt_number: String(p.receipt_number),
          payment_date: String(p.payment_date),
          member_id: String(mem.member_id),
          full_name: String(mem.full_name),
          mobile: String(mem.mobile),
          plan_name: String(sub?.plan_name || '—'),
          amount: Number(p.amount || 0),
          payment_method: String(p.payment_method),
          reference_id: String(p.reference_id || ''),
          notes: String(p.notes || ''),
        };
      });

    return {
      sheetName: 'Payment Records',
      filenamePrefix: 'titanx_payments',
      columns: [
        { header: 'Receipt No', key: 'receipt_number', width: 20 },
        { header: 'Payment Date', key: 'payment_date', width: 14 },
        { header: 'Member ID', key: 'member_id', width: 14 },
        { header: 'Member Name', key: 'full_name', width: 24 },
        { header: 'Mobile', key: 'mobile', width: 15 },
        { header: 'Plan', key: 'plan_name', width: 20 },
        { header: 'Amount (INR)', key: 'amount', width: 16, isCurrency: true },
        { header: 'Method', key: 'payment_method', width: 15 },
        { header: 'Reference ID', key: 'reference_id', width: 20 },
        { header: 'Notes', key: 'notes', width: 28 },
      ],
      rows,
    };
  }

  if (type === 'pending_dues') {
    const raw = (await SubscriptionModel.find({ pending_amount: { $gt: 0 } })
      .populate('member_db_id')
      .sort({ pending_amount: -1 })
      .lean()) as Array<Record<string, unknown>>;

    const rows = raw
      .filter((s) => {
        const mem = s.member_db_id as Record<string, unknown> | null;
        return Boolean(mem && !mem.deleted_at);
      })
      .map((s) => {
        const mem = s.member_db_id as Record<string, unknown>;
        return {
          member_id: String(mem.member_id),
          full_name: String(mem.full_name),
          mobile: String(mem.mobile),
          plan_name: String(s.plan_name),
          expiry_date: String(s.expiry_date),
          total_fee: Number(s.total_fee || 0),
          amount_paid: Number(s.amount_paid || 0),
          pending_amount: Number(s.pending_amount || 0),
        };
      });

    return {
      sheetName: 'Pending Dues',
      filenamePrefix: 'titanx_pending_dues',
      columns: [
        { header: 'Member ID', key: 'member_id', width: 14 },
        { header: 'Member Name', key: 'full_name', width: 24 },
        { header: 'Mobile', key: 'mobile', width: 15 },
        { header: 'Plan', key: 'plan_name', width: 20 },
        { header: 'Expiry Date', key: 'expiry_date', width: 14 },
        { header: 'Total Fee (INR)', key: 'total_fee', width: 16, isCurrency: true },
        { header: 'Paid (INR)', key: 'amount_paid', width: 15, isCurrency: true },
        { header: 'Pending Due (INR)', key: 'pending_amount', width: 18, isCurrency: true },
      ],
      rows,
    };
  }

  if (type === 'daily_revenue') {
    const match: Record<string, unknown> = {};
    if (filters.startDate || filters.endDate) {
      const range: Record<string, string> = {};
      if (filters.startDate) range.$gte = filters.startDate;
      if (filters.endDate) range.$lte = filters.endDate;
      match.payment_date = range;
    }

    const agg = await PaymentModel.aggregate([
      ...(Object.keys(match).length ? [{ $match: match }] : []),
      {
        $group: {
          _id: '$payment_date',
          transactions: { $sum: 1 },
          total_amount: { $sum: '$amount' },
        },
      },
      { $sort: { _id: -1 } },
    ]);

    return {
      sheetName: 'Daily Revenue',
      filenamePrefix: 'titanx_daily_revenue',
      columns: [
        { header: 'Date', key: 'payment_date', width: 16 },
        { header: 'Transactions', key: 'transactions', width: 16 },
        { header: 'Total Revenue (INR)', key: 'total_amount', width: 20, isCurrency: true },
      ],
      rows: agg.map((r) => ({
        payment_date: String(r._id),
        transactions: Number(r.transactions || 0),
        total_amount: Number(r.total_amount || 0),
      })),
    };
  }

  // monthly_revenue
  const agg = await PaymentModel.aggregate([
    {
      $group: {
        _id: { $substr: ['$payment_date', 0, 7] },
        transactions: { $sum: 1 },
        total_amount: { $sum: '$amount' },
      },
    },
    { $sort: { _id: -1 } },
  ]);

  return {
    sheetName: 'Monthly Revenue',
    filenamePrefix: 'titanx_monthly_revenue',
    columns: [
      { header: 'Month (YYYY-MM)', key: 'month_key', width: 18 },
      { header: 'Transactions', key: 'transactions', width: 16 },
      { header: 'Total Revenue (INR)', key: 'total_amount', width: 20, isCurrency: true },
    ],
    rows: agg.map((r) => ({
      month_key: String(r._id),
      transactions: Number(r.transactions || 0),
      total_amount: Number(r.total_amount || 0),
    })),
  };
}

interface ColumnDef {
  header: string;
  key: string;
  width: number;
  isCurrency?: boolean;
  isNumber?: boolean;
}

const THIN_BORDER: Partial<ExcelJS.Borders> = {
  top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
  left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
  bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
  right: { style: 'thin', color: { argb: 'FFE2E8F0' } },
};

function applyStatusStyle(cell: ExcelJS.Cell, value: string): void {
  const v = value.trim().toLowerCase();
  if (v === 'active' || v === 'paid' || v === 'sent' || v === 'delivered') {
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFDCFCE7' } };
    cell.font = { bold: true, color: { argb: 'FF166534' }, size: 10 };
    cell.alignment = { vertical: 'middle', horizontal: 'center' };
  } else if (v === 'expiring soon' || v === 'pending payment') {
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEF3C7' } };
    cell.font = { bold: true, color: { argb: 'FF92400E' }, size: 10 };
    cell.alignment = { vertical: 'middle', horizontal: 'center' };
  } else if (v === 'expired' || v === 'suspended' || v === 'failed') {
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEE2E2' } };
    cell.font = { bold: true, color: { argb: 'FF991B1B' }, size: 10 };
    cell.alignment = { vertical: 'middle', horizontal: 'center' };
  }
}

function populateStyledSheet(
  workbook: ExcelJS.Workbook,
  sheetName: string,
  title: string,
  subtitle: string,
  columns: ColumnDef[],
  rows: Record<string, string | number>[],
  includeTotals = true,
): ExcelJS.Worksheet {
  const safeName = sheetName.slice(0, 31).replace(/[\\/*?:[\]]/g, '');
  const sheet = workbook.addWorksheet(safeName || 'Report');

  const colCount = Math.max(1, columns.length);
  const lastColLetter = sheet.getColumn(colCount).letter;

  // Row 1: Branded Title Banner
  sheet.mergeCells(`A1:${lastColLetter}1`);
  const titleCell = sheet.getCell('A1');
  titleCell.value = `TITAN X GYM — ${title.toUpperCase()}`;
  titleCell.font = { bold: true, size: 14, color: { argb: 'FFFFFFFF' } };
  titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F0F0F' } };
  titleCell.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  sheet.getRow(1).height = 30;

  // Row 2: Subtitle / Date range
  sheet.mergeCells(`A2:${lastColLetter}2`);
  const subCell = sheet.getCell('A2');
  subCell.value = subtitle;
  subCell.font = { italic: true, size: 10, color: { argb: 'FFE2E8F0' } };
  subCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E293B' } };
  subCell.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  sheet.getRow(2).height = 22;

  // Row 3: Column Headers
  const headerRow = sheet.getRow(3);
  columns.forEach((col, idx) => {
    const cell = headerRow.getCell(idx + 1);
    cell.value = col.header;
    cell.font = { bold: true, size: 10.5, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEF1717' } };
    cell.alignment = {
      vertical: 'middle',
      horizontal: col.isCurrency || col.isNumber ? 'right' : 'left',
    };
    cell.border = THIN_BORDER;
    sheet.getColumn(idx + 1).width = col.width;
  });
  headerRow.height = 26;

  // Freeze banner + headers & enable AutoFilter
  sheet.views = [{ state: 'frozen', ySplit: 3 }];
  sheet.autoFilter = {
    from: { row: 3, column: 1 },
    to: { row: 3 + Math.max(1, rows.length), column: colCount },
  };

  // Data Rows
  rows.forEach((rowData, rIdx) => {
    const row = sheet.getRow(4 + rIdx);
    const isEven = rIdx % 2 === 1;
    columns.forEach((col, cIdx) => {
      const cell = row.getCell(cIdx + 1);
      const val = rowData[col.key] ?? '';
      cell.value = val;
      cell.font = { size: 10, color: { argb: 'FF0F172A' } };
      cell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: isEven ? 'FFF8FAFC' : 'FFFFFFFF' },
      };
      cell.border = THIN_BORDER;
      if (col.isCurrency) {
        cell.numFmt = '₹#,##0.00';
        cell.alignment = { vertical: 'middle', horizontal: 'right' };
      } else if (col.isNumber) {
        cell.numFmt = '#,##0';
        cell.alignment = { vertical: 'middle', horizontal: 'right' };
      } else {
        cell.alignment = { vertical: 'middle', horizontal: 'left' };
      }
      if (col.key === 'status' && typeof val === 'string') {
        applyStatusStyle(cell, val);
      }
    });
    row.height = 20;
  });

  // Totals Footer Row if any numeric/currency column exists
  const hasSummable = columns.some((c) => c.isCurrency);
  if (includeTotals && hasSummable && rows.length > 0) {
    const totalRowIdx = 4 + rows.length;
    const totalRow = sheet.getRow(totalRowIdx);
    columns.forEach((col, cIdx) => {
      const cell = totalRow.getCell(cIdx + 1);
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F172A' } };
      cell.font = { bold: true, size: 10.5, color: { argb: 'FFFFFFFF' } };
      cell.border = THIN_BORDER;
      if (cIdx === 0) {
        cell.value = `TOTAL (${rows.length} records)`;
        cell.alignment = { vertical: 'middle', horizontal: 'left' };
      } else if (col.isCurrency) {
        const sum = rows.reduce((acc, r) => acc + Number(r[col.key] || 0), 0);
        cell.value = sum;
        cell.numFmt = '₹#,##0.00';
        cell.alignment = { vertical: 'middle', horizontal: 'right' };
      } else {
        cell.value = '';
      }
    });
    totalRow.height = 24;
  }

  return sheet;
}

export async function generateXlsxBuffer(dataset: ExportDataset): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "TITAN X – Faridabad's Home of Strength";
  workbook.created = new Date();

  const today = getTodayIST();
  populateStyledSheet(
    workbook,
    dataset.sheetName,
    dataset.sheetName,
    `Generated on ${today} (IST) · Total Records: ${dataset.rows.length}`,
    dataset.columns,
    dataset.rows,
    true,
  );

  const arrayBuffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(arrayBuffer);
}

export type AnalyticsSheetKey =
  | 'summary'
  | 'daily'
  | 'plans'
  | 'payments'
  | 'new_members'
  | 'pending_dues';

export async function generateAnalyticsWorkbookBuffer(
  analytics: AnalyticsReport,
  sheets?: AnalyticsSheetKey[],
): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "TITAN X – Faridabad's Home of Strength";
  workbook.created = new Date();

  const activeSheets = new Set<AnalyticsSheetKey>(
    sheets && sheets.length > 0
      ? sheets
      : ['summary', 'daily', 'plans', 'payments', 'new_members', 'pending_dues'],
  );
  const subtitle = `Period: ${analytics.range.label} (${analytics.range.fromDate} to ${analytics.range.toDate}) · Generated ${getTodayIST()} IST`;

  if (activeSheets.has('summary')) {
    const kpiRows: Record<string, string | number>[] = [
      { metric: 'Total Revenue Collected', value: analytics.kpis.totalRevenue, category: 'Revenue' },
      { metric: 'New Member Registration Revenue', value: analytics.kpis.newMemberRevenue, category: 'Revenue' },
      { metric: 'Renewal Revenue', value: analytics.kpis.renewalRevenue, category: 'Revenue' },
      { metric: 'Average Payment Value', value: analytics.kpis.avgPaymentValue, category: 'Revenue' },
      { metric: 'Total Pending Dues (All Current)', value: analytics.kpis.totalPendingDues, category: 'Dues' },
      { metric: 'Pending Dues (Period Subscriptions)', value: analytics.kpis.periodPendingDues, category: 'Dues' },
      { metric: 'Payment Transactions in Period', value: analytics.kpis.paymentCount, category: 'Transactions' },
      { metric: 'New Members Added in Period', value: analytics.kpis.newMembersCount, category: 'Growth' },
      { metric: 'Renewals in Period', value: analytics.kpis.renewalsCount, category: 'Growth' },
      { metric: 'Total Members (Live)', value: analytics.kpis.totalMembers, category: 'Live Snapshot' },
      { metric: 'Active Members (Live)', value: analytics.kpis.activeMembers, category: 'Live Snapshot' },
      { metric: 'Expiring Soon (Live)', value: analytics.kpis.expiringSoon, category: 'Live Snapshot' },
      { metric: 'Expired Members (Live)', value: analytics.kpis.expiredMembers, category: 'Live Snapshot' },
      { metric: 'Pending Payment Members (Live)', value: analytics.kpis.pendingPaymentMembers, category: 'Live Snapshot' },
    ];

    const summarySheet = populateStyledSheet(
      workbook,
      'Executive Summary',
      'Analytics Executive Summary',
      subtitle,
      [
        { header: 'Category', key: 'category', width: 18 },
        { header: 'Metric', key: 'metric', width: 38 },
        { header: 'Value', key: 'value', width: 22, isNumber: true },
      ],
      kpiRows,
      false,
    );

    // Format currency rows in summary
    [4, 5, 6, 7, 8, 9].forEach((rowNum) => {
      summarySheet.getCell(`C${rowNum}`).numFmt = '₹#,##0.00';
    });

    // Add Payment Method breakdown below KPIs
    let startRow = 4 + kpiRows.length + 2;
    summarySheet.getCell(`A${startRow}`).value = 'PAYMENT METHOD BREAKDOWN';
    summarySheet.getCell(`A${startRow}`).font = { bold: true, size: 11, color: { argb: 'FFEF1717' } };
    startRow += 1;
    const pmHeader = summarySheet.getRow(startRow);
    ['Payment Method', 'Transactions', 'Revenue (INR)'].forEach((h, i) => {
      const c = pmHeader.getCell(i + 1);
      c.value = h;
      c.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
      c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E293B' } };
      c.border = THIN_BORDER;
    });
    analytics.paymentMethods.forEach((pm, idx) => {
      const r = summarySheet.getRow(startRow + 1 + idx);
      r.getCell(1).value = pm.method;
      r.getCell(2).value = pm.count;
      r.getCell(3).value = pm.revenue;
      r.getCell(3).numFmt = '₹#,##0.00';
      [1, 2, 3].forEach((cIdx) => {
        r.getCell(cIdx).border = THIN_BORDER;
      });
    });
  }

  if (activeSheets.has('daily')) {
    populateStyledSheet(
      workbook,
      'Daily Breakdown',
      'Daily Performance Breakdown',
      subtitle,
      [
        { header: 'Date', key: 'date', width: 15 },
        { header: 'Revenue (INR)', key: 'revenue', width: 18, isCurrency: true },
        { header: 'Transactions', key: 'transactions', width: 15, isNumber: true },
        { header: 'New Members', key: 'newMembers', width: 15, isNumber: true },
        { header: 'Renewals', key: 'renewals', width: 14, isNumber: true },
      ],
      analytics.dailySeries,
      true,
    );
  }

  if (activeSheets.has('plans')) {
    populateStyledSheet(
      workbook,
      'Plan Performance',
      'Membership Plan Performance',
      subtitle,
      [
        { header: 'Plan Name', key: 'planName', width: 26 },
        { header: 'Subscriptions', key: 'subscriptionsCount', width: 16, isNumber: true },
        { header: 'Total Billed (INR)', key: 'totalFee', width: 20, isCurrency: true },
        { header: 'Collected (INR)', key: 'collected', width: 20, isCurrency: true },
        { header: 'Pending (INR)', key: 'pending', width: 18, isCurrency: true },
      ],
      analytics.planPerformance,
      true,
    );
  }

  if (activeSheets.has('payments')) {
    populateStyledSheet(
      workbook,
      'Payments',
      'Payment Transactions',
      subtitle,
      [
        { header: 'Receipt #', key: 'receipt_number', width: 20 },
        { header: 'Payment Date', key: 'payment_date', width: 15 },
        { header: 'Member ID', key: 'member_id', width: 13 },
        { header: 'Member Name', key: 'full_name', width: 24 },
        { header: 'Mobile', key: 'mobile', width: 15 },
        { header: 'Plan', key: 'plan_name', width: 20 },
        { header: 'Method', key: 'payment_method', width: 15 },
        { header: 'Amount (INR)', key: 'amount', width: 18, isCurrency: true },
        { header: 'Reference ID', key: 'reference_id', width: 18 },
        { header: 'Notes', key: 'notes', width: 26 },
      ],
      analytics.payments,
      true,
    );
  }

  if (activeSheets.has('new_members')) {
    populateStyledSheet(
      workbook,
      'New Members',
      'New Member Registrations',
      subtitle,
      [
        { header: 'Member ID', key: 'member_id', width: 13 },
        { header: 'Full Name', key: 'full_name', width: 24 },
        { header: 'Mobile', key: 'mobile', width: 15 },
        { header: 'Email', key: 'email', width: 26 },
        { header: 'Registered On', key: 'registration_date', width: 15 },
        { header: 'Plan', key: 'plan_name', width: 20 },
        { header: 'Status', key: 'status', width: 16 },
        { header: 'Total Fee (INR)', key: 'total_fee', width: 17, isCurrency: true },
        { header: 'Paid (INR)', key: 'amount_paid', width: 16, isCurrency: true },
        { header: 'Pending (INR)', key: 'pending_amount', width: 16, isCurrency: true },
      ],
      analytics.newMembers,
      true,
    );
  }

  if (activeSheets.has('pending_dues')) {
    populateStyledSheet(
      workbook,
      'Pending Dues',
      'Pending Fee Balances',
      subtitle,
      [
        { header: 'Member ID', key: 'member_id', width: 13 },
        { header: 'Full Name', key: 'full_name', width: 24 },
        { header: 'Mobile', key: 'mobile', width: 15 },
        { header: 'Plan', key: 'plan_name', width: 20 },
        { header: 'Start Date', key: 'start_date', width: 14 },
        { header: 'Expiry Date', key: 'expiry_date', width: 14 },
        { header: 'Status', key: 'status', width: 16 },
        { header: 'Total Fee (INR)', key: 'total_fee', width: 17, isCurrency: true },
        { header: 'Paid (INR)', key: 'amount_paid', width: 16, isCurrency: true },
        { header: 'Pending Due (INR)', key: 'pending_amount', width: 18, isCurrency: true },
      ],
      analytics.pendingDues,
      true,
    );
  }

  const arrayBuffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(arrayBuffer);
}

export async function generateCustomExcelBuffer(params: {
  datasetType: ExportType;
  fromDate?: string;
  toDate?: string;
  search?: string;
  columns?: string[];
  sheetTitle?: string;
}): Promise<{ buffer: Buffer; filename: string }> {
  const dataset = await buildExportDataset(params.datasetType, {
    startDate: params.fromDate,
    endDate: params.toDate,
    search: params.search,
  });

  const selectedCols =
    params.columns && params.columns.length > 0
      ? dataset.columns.filter((c) => params.columns!.includes(c.key))
      : dataset.columns;

  const finalCols = selectedCols.length > 0 ? selectedCols : dataset.columns;
  const title = params.sheetTitle?.trim() || dataset.sheetName;

  const workbook = new ExcelJS.Workbook();
  workbook.creator = "TITAN X – Faridabad's Home of Strength";
  workbook.created = new Date();

  const dateLabel =
    params.fromDate || params.toDate
      ? `Range: ${params.fromDate || 'Start'} to ${params.toDate || 'Today'}`
      : 'All Dates';

  populateStyledSheet(
    workbook,
    title,
    title,
    `${dateLabel} · Generated ${getTodayIST()} IST · Records: ${dataset.rows.length}`,
    finalCols,
    dataset.rows,
    true,
  );

  const arrayBuffer = await workbook.xlsx.writeBuffer();
  return {
    buffer: Buffer.from(arrayBuffer),
    filename: `${dataset.filenamePrefix}_custom_${getTodayIST()}.xlsx`,
  };
}

export function generateCsvString(dataset: ExportDataset): string {
  const escapeCsv = (val: string | number) => {
    const value = String(val ?? '');
    const str = typeof val === 'string' && /^[\s]*[=+@-]/.test(value) ? "'" + value : value;
    if (/[",\n\r]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };

  const lines = [
    dataset.columns.map((c) => escapeCsv(c.header)).join(','),
    ...dataset.rows.map((r) => dataset.columns.map((c) => escapeCsv(r[c.key] ?? '')).join(',')),
  ];
  return lines.join('\r\n');
}
