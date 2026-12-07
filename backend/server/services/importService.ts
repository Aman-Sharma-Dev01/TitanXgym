import mongoose from 'mongoose';
import ExcelJS from 'exceljs';
import {
  generateNextMemberId,
  generateReceiptNumber,
} from '../db/mongo.ts';
import {
  MemberModel,
  MembershipPlanModel,
  PaymentModel,
  NotificationTemplateModel,
  SubscriptionModel,
} from '../models/index.ts';
import { addDuration, getTodayIST } from '../utils/time.ts';
import {
  interpolateTemplate,
  sendEmailMessage,
  sendWhatsAppMessage,
} from './messagingService.ts';
import { generatePaymentReceiptPdf } from './receiptService.ts';

const TEMPLATE_COLUMNS = [
  { header: 'full_name', key: 'full_name', width: 24, required: true },
  { header: 'mobile', key: 'mobile', width: 16, required: true },
  { header: 'email', key: 'email', width: 26, required: false },
  { header: 'gender', key: 'gender', width: 12, required: false },
  { header: 'dob', key: 'dob', width: 14, required: false },
  { header: 'address', key: 'address', width: 28, required: false },
  { header: 'registration_date', key: 'registration_date', width: 18, required: false },
  { header: 'plan_name', key: 'plan_name', width: 20, required: true },
  { header: 'start_date', key: 'start_date', width: 14, required: false },
  { header: 'expiry_date', key: 'expiry_date', width: 14, required: false },
  { header: 'total_fee', key: 'total_fee', width: 14, required: false },
  { header: 'amount_paid', key: 'amount_paid', width: 14, required: false },
  { header: 'payment_method', key: 'payment_method', width: 16, required: false },
  { header: 'notes', key: 'notes', width: 26, required: false },
];

export async function generateBulkImportTemplateBuffer(): Promise<Buffer> {
  const plans = (await MembershipPlanModel.find({ deleted_at: null })
    .sort({ duration: 1 })
    .lean()) as Array<Record<string, unknown>>;

  const firstPlanName = plans[0] ? String(plans[0].name) : 'Monthly';
  const firstPlanPrice = plans[0] ? Number(plans[0].price || 1500) : 1500;
  const today = getTodayIST();

  const workbook = new ExcelJS.Workbook();
  workbook.creator = "TITAN X – Faridabad's Home of Strength";
  workbook.created = new Date();

  const sheet = workbook.addWorksheet('Members Import');
  sheet.columns = TEMPLATE_COLUMNS.map((c) => ({
    header: c.header,
    key: c.key,
    width: c.width,
  }));

  const headerRow = sheet.getRow(1);
  headerRow.height = 26;
  TEMPLATE_COLUMNS.forEach((col, idx) => {
    const cell = headerRow.getCell(idx + 1);
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10.5 };
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: col.required ? 'FFEF1717' : 'FF1E293B' },
    };
    cell.alignment = { vertical: 'middle', horizontal: 'left' };
  });
  sheet.views = [{ state: 'frozen', ySplit: 1 }];

  // Sample rows
  const sampleRow1 = sheet.addRow({
    full_name: 'Rahul Verma',
    mobile: '9876543210',
    email: 'rahul@example.com',
    gender: 'Male',
    dob: '1998-05-14',
    address: 'Sector 15, Faridabad',
    registration_date: today,
    plan_name: firstPlanName,
    start_date: today,
    expiry_date: '',
    total_fee: firstPlanPrice,
    amount_paid: firstPlanPrice,
    payment_method: 'UPI',
    notes: 'Sample row - replace with your member data',
  });
  sampleRow1.font = { italic: true, color: { argb: 'FF475569' } };

  // Sheet 2: Instructions & Available Plans
  const guide = workbook.addWorksheet('Instructions & Plans');
  guide.columns = [
    { header: 'Column / Field', key: 'field', width: 22 },
    { header: 'Required?', key: 'req', width: 14 },
    { header: 'Format / Description', key: 'desc', width: 65 },
  ];
  const gHeader = guide.getRow(1);
  gHeader.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  gHeader.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F0F0F' } };
  gHeader.height = 24;

  const instructions: Array<[string, string, string]> = [
    ['full_name', 'YES', 'Member full name (minimum 2 characters).'],
    ['mobile', 'YES', '10-digit Indian mobile number (e.g., 9876543210). Importing it confirms the member has opted in to WhatsApp messages. Duplicate active mobiles are skipped.'],
    ['email', 'Optional', 'Email address for receipts and reminders.'],
    ['gender', 'Optional', 'Male, Female, or Other.'],
    ['dob', 'Optional', 'Date of birth in YYYY-MM-DD format (e.g., 1998-05-14).'],
    ['address', 'Optional', 'Member residential address.'],
    ['registration_date', 'Optional', 'YYYY-MM-DD (defaults to today if left blank).'],
    ['plan_name', 'YES', 'Exact plan name (see Available Plans below) or custom plan name.'],
    ['start_date', 'Optional', 'YYYY-MM-DD (defaults to registration_date if blank).'],
    ['expiry_date', 'Optional', 'YYYY-MM-DD. If blank, auto-calculated from matching plan duration!'],
    ['total_fee', 'Optional', 'Total fee in INR. Auto-filled from matching plan price if blank.'],
    ['amount_paid', 'Optional', 'Amount already paid in INR. Defaults to total_fee if blank (or 0 if partial/unpaid).'],
    ['payment_method', 'Optional', 'Cash, UPI, Bank Transfer, or Other (defaults to Cash).'],
    ['notes', 'Optional', 'Any extra notes for the member profile.'],
  ];
  instructions.forEach(([field, req, desc]) => guide.addRow({ field, req, desc }));

  guide.addRow({});
  const planTitle = guide.addRow({ field: 'AVAILABLE PLANS IN PORTAL', req: 'Duration', desc: 'Price (INR)' });
  planTitle.font = { bold: true, color: { argb: 'FFEF1717' } };

  for (const p of plans) {
    guide.addRow({
      field: String(p.name),
      req: `${p.duration} ${p.duration_unit}`,
      desc: `INR ${Number(p.price || 0)}`,
    });
  }

  const arrayBuffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(arrayBuffer);
}

function normalizeCellDate(val: unknown): string {
  if (val === null || val === undefined || val === '') return '';
  if (val instanceof Date && !Number.isNaN(val.getTime())) {
    const y = val.getUTCFullYear();
    const m = String(val.getUTCMonth() + 1).padStart(2, '0');
    const d = String(val.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  const str = String(val).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) return str;
  const dmy = /^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/.exec(str);
  if (dmy) {
    return `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
  }
  return '';
}

function normalizeHeaderKey(raw: unknown): string {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '');
}

function cellToString(val: unknown): string {
  if (val === null || val === undefined) return '';
  if (typeof val === 'object' && val !== null && 'text' in val) {
    return String((val as { text?: unknown }).text || '').trim();
  }
  if (typeof val === 'object' && val !== null && 'result' in val) {
    return String((val as { result?: unknown }).result || '').trim();
  }
  return String(val).trim();
}

export async function parseAndImportMembersExcel(
  buffer: Buffer,
  adminEmail: string,
): Promise<{
  totalRows: number;
  importedCount: number;
  skippedCount: number;
  failedCount: number;
  issues: Array<{ row: number; name: string; mobile: string; status: 'skipped' | 'failed'; reason: string }>;
}> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer as unknown as ArrayBuffer);

  const sheet = workbook.getWorksheet('Members Import') || workbook.worksheets[0];
  if (!sheet) {
    throw new Error('No worksheet found in the uploaded Excel file.');
  }

  const headerRow = sheet.getRow(1);
  const colIndexToKey = new Map<number, string>();
  headerRow.eachCell((cell, colNum) => {
    const key = normalizeHeaderKey(cellToString(cell.value));
    if (key) colIndexToKey.set(colNum, key);
  });

  const plans = (await MembershipPlanModel.find({ deleted_at: null }).lean()) as Array<{
    _id: unknown;
    name: string;
    duration: number;
    duration_unit: 'days' | 'months' | 'years';
    price: number;
  }>;
  const planByName = new Map(plans.map((p) => [p.name.trim().toLowerCase(), p]));
  const whatsappWelcomeTemplate = await NotificationTemplateModel.findOne({
    template_key: 'welcome',
    channel: 'whatsapp',
    enabled: true,
  }).lean();

  const todayIST = getTodayIST();
  let totalRows = 0;
  let importedCount = 0;
  let skippedCount = 0;
  let failedCount = 0;
  const issues: Array<{
    row: number;
    name: string;
    mobile: string;
    status: 'skipped' | 'failed';
    reason: string;
  }> = [];

  for (let r = 2; r <= sheet.rowCount; r++) {
    const row = sheet.getRow(r);
    const record: Record<string, unknown> = {};
    let hasAnyValue = false;

    colIndexToKey.forEach((key, colNum) => {
      const val = row.getCell(colNum).value;
      if (val !== null && val !== undefined && String(val).trim() !== '') {
        hasAnyValue = true;
      }
      record[key] = val;
    });

    if (!hasAnyValue) continue;
    totalRows += 1;

    const fullName = cellToString(record.full_name || record.name || record.member_name);
    const rawMobile = cellToString(record.mobile || record.phone || record.phone_number).replace(/\D/g, '');
    const cleanMobile = rawMobile.length > 10 ? rawMobile.slice(-10) : rawMobile;

    if (fullName.length < 2) {
      failedCount += 1;
      issues.push({ row: r, name: fullName || '—', mobile: cleanMobile || '—', status: 'failed', reason: 'Full name is missing or too short.' });
      continue;
    }
    if (cleanMobile.length !== 10) {
      failedCount += 1;
      issues.push({ row: r, name: fullName, mobile: rawMobile || '—', status: 'failed', reason: 'Valid 10-digit mobile number is required.' });
      continue;
    }

    const dup = await MemberModel.findOne({ mobile: cleanMobile, deleted_at: null }).lean();
    if (dup) {
      skippedCount += 1;
      issues.push({ row: r, name: fullName, mobile: cleanMobile, status: 'skipped', reason: 'Duplicate active mobile number already exists.' });
      continue;
    }

    const regDate = normalizeCellDate(record.registration_date) || todayIST;
    const startDate = normalizeCellDate(record.start_date) || regDate;
    const rawPlanName = cellToString(record.plan_name || record.plan || record.membership_plan);
    const matchedPlan = rawPlanName ? planByName.get(rawPlanName.toLowerCase()) : undefined;

    const planName = matchedPlan ? matchedPlan.name : rawPlanName;
    let expiryDate = normalizeCellDate(record.expiry_date);
    if (!expiryDate && matchedPlan) {
      expiryDate = addDuration(startDate, matchedPlan.duration, matchedPlan.duration_unit);
    }

    if (!planName || !expiryDate) {
      failedCount += 1;
      issues.push({
        row: r,
        name: fullName,
        mobile: cleanMobile,
        status: 'failed',
        reason: !planName
          ? 'plan_name is required.'
          : 'expiry_date is required when plan_name does not match an existing plan.',
      });
      continue;
    }

    const rawFee = cellToString(record.total_fee || record.fee);
    const totalFee =
      rawFee !== '' && !Number.isNaN(Number(rawFee))
        ? Math.max(0, Number(rawFee))
        : matchedPlan
          ? Number(matchedPlan.price || 0)
          : 0;

    const rawPaid = cellToString(record.amount_paid || record.paid);
    const amountPaid =
      rawPaid !== '' && !Number.isNaN(Number(rawPaid))
        ? Math.min(totalFee, Math.max(0, Number(rawPaid)))
        : totalFee;

    const pendingAmount = Math.max(0, Number((totalFee - amountPaid).toFixed(2)));
    const rawMethod = cellToString(record.payment_method || record.method);
    const paymentMethod = ['Cash', 'UPI', 'Bank Transfer', 'Other'].includes(rawMethod)
      ? rawMethod
      : 'Cash';

    const email = cellToString(record.email) || null;
    const gender = cellToString(record.gender) || null;
    const dob = normalizeCellDate(record.dob) || null;
    const address = cellToString(record.address) || null;
    const notes = cellToString(record.notes) || null;

    await mongoose.connection.transaction(async () => {
      const memberId = await generateNextMemberId();
      const createdMember = await MemberModel.create({
        member_id: memberId,
        full_name: fullName,
        mobile: cleanMobile,
        email,
        gender,
        dob,
        address,
        registration_date: regDate,
        whatsapp_opt_in: true,
        notes,
      });

      const createdSub = await SubscriptionModel.create({
        member_db_id: createdMember._id,
        plan_id: matchedPlan ? matchedPlan._id : null,
        plan_name: planName,
        start_date: startDate,
        expiry_date: expiryDate,
        total_fee: totalFee,
        amount_paid: amountPaid,
        pending_amount: pendingAmount,
        payment_method: paymentMethod,
        is_current: true,
        notes,
      });

      let receiptNo: string | null = null;
      if (amountPaid > 0) {
        receiptNo = await generateReceiptNumber();
        await PaymentModel.create({
          member_db_id: createdMember._id,
          subscription_id: createdSub._id,
          receipt_number: receiptNo,
          amount: amountPaid,
          payment_method: paymentMethod,
          payment_date: startDate,
          notes: 'Bulk Excel import payment',
          created_by: adminEmail || 'admin',
        });
      }

      const receiptPdf =
        receiptNo && amountPaid > 0
          ? generatePaymentReceiptPdf({
              receiptNumber: receiptNo,
              paymentDate: startDate,
              memberId,
              memberName: fullName,
              mobile: cleanMobile,
              planName,
              paymentMethod,
              totalFee,
              amountPaid,
              pendingAmount,
              notes: 'Bulk Excel import payment',
            })
          : null;

      if (email) {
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
          receiptNo ? `Receipt #: ${receiptNo}` : null,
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
          toEmail: email,
          subject: `Welcome to TITAN X – Membership Confirmed (${memberId})`,
          bodyText: welcomeBody,
          attachments: receiptPdf
            ? [{ filename: `${receiptNo}.pdf`, content: receiptPdf, contentType: 'application/pdf' }]
            : undefined,
          type: 'welcome',
          title: `Welcome Email (${memberId})`,
          dedupeKey: `email:welcome:${String(createdSub._id)}`,
        });
      }

      if (whatsappWelcomeTemplate) {
        const welcomeBody = interpolateTemplate(whatsappWelcomeTemplate.body, {
          member_name: fullName,
          member_id: memberId,
          plan_name: planName,
          expiry_date: expiryDate,
        });
        await sendWhatsAppMessage({
          memberDbId: String(createdMember._id),
          subscriptionId: String(createdSub._id),
          mobile: cleanMobile,
          optIn: true,
          messageBody: welcomeBody,
          metaTemplateName: whatsappWelcomeTemplate.meta_template_name,
          templateParams: [fullName, memberId, planName, expiryDate],
          type: 'welcome',
          title: `WhatsApp Welcome (${memberId})`,
          dedupeKey: `whatsapp:welcome:${String(createdSub._id)}`,
          allowPaidTemplate: true,
        });
      }

    });
    importedCount += 1;
  }

  return {
    totalRows,
    importedCount,
    skippedCount,
    failedCount,
    issues,
  };
}
