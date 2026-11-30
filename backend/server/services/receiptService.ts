import { jsPDF } from 'jspdf';

export interface ReceiptPdfData {
  receiptNumber: string;
  paymentDate: string;
  memberId: string;
  memberName: string;
  mobile: string;
  planName: string;
  paymentMethod: string;
  referenceId?: string | null;
  totalFee: number;
  amountPaid: number;
  pendingAmount: number;
  notes?: string | null;
}

export function generatePaymentReceiptPdf(data: ReceiptPdfData): Buffer {
  const doc = new jsPDF({ unit: 'pt', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();

  // Header banner
  doc.setFillColor(8, 8, 8);
  doc.rect(0, 0, pageWidth, 105, 'F');
  doc.setFillColor(239, 23, 23);
  doc.rect(0, 102, pageWidth, 3, 'F');

  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(22);
  doc.text('TITAN X', 40, 48);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10);
  doc.setTextColor(180, 180, 180);
  doc.text("Faridabad's Home of Strength · Powerbuilding Gym", 40, 68);
  doc.text('Contact: +91 9217258251', 40, 84);

  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.text('PAYMENT RECEIPT', pageWidth - 40, 48, { align: 'right' });
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10);
  doc.setTextColor(220, 220, 220);
  doc.text(`Receipt #: ${data.receiptNumber}`, pageWidth - 40, 68, { align: 'right' });
  doc.text(`Date: ${data.paymentDate}`, pageWidth - 40, 84, { align: 'right' });

  // Member & Payment Details
  let y = 145;
  doc.setTextColor(20, 20, 20);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.text('Member Details', 40, y);

  y += 20;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10.5);
  const memberRows: Array<[string, string]> = [
    ['Member Name', data.memberName],
    ['Member ID', data.memberId],
    ['Mobile', data.mobile],
    ['Membership Plan', data.planName],
  ];
  for (const [label, value] of memberRows) {
    doc.setTextColor(100, 100, 100);
    doc.text(label, 40, y);
    doc.setTextColor(20, 20, 20);
    doc.text(String(value), 180, y);
    y += 18;
  }

  y += 14;
  doc.setDrawColor(225, 225, 225);
  doc.line(40, y, pageWidth - 40, y);

  y += 26;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.setTextColor(20, 20, 20);
  doc.text('Payment Summary', 40, y);

  y += 22;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10.5);
  const paymentRows: Array<[string, string]> = [
    ['Payment Method', data.paymentMethod],
    ...(data.referenceId ? [['Reference ID', data.referenceId] as [string, string]] : []),
    ['Total Plan Fee', `INR ${data.totalFee.toLocaleString('en-IN')}`],
    ['Amount Paid', `INR ${data.amountPaid.toLocaleString('en-IN')}`],
    ['Pending Balance', `INR ${data.pendingAmount.toLocaleString('en-IN')}`],
    ...(data.notes ? [['Notes', data.notes] as [string, string]] : []),
  ];
  for (const [label, value] of paymentRows) {
    doc.setTextColor(100, 100, 100);
    doc.text(label, 40, y);
    doc.setTextColor(20, 20, 20);
    if (label === 'Amount Paid') {
      doc.setFont('helvetica', 'bold');
    }
    doc.text(String(value), 180, y);
    doc.setFont('helvetica', 'normal');
    y += 20;
  }

  // Highlighted Paid Box
  y += 12;
  doc.setFillColor(246, 246, 246);
  doc.roundedRect(40, y, pageWidth - 80, 48, 4, 4, 'F');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.setTextColor(20, 20, 20);
  doc.text('TOTAL PAID', 56, y + 29);
  doc.setTextColor(239, 23, 23);
  doc.setFontSize(15);
  doc.text(`INR ${data.amountPaid.toLocaleString('en-IN')}`, pageWidth - 56, y + 30, {
    align: 'right',
  });

  // Footer
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(120, 120, 120);
  doc.text(
    'Gym Hours: Mon–Sat 5:00 AM – 11:00 PM · Sun 2:00 PM – 11:00 PM',
    pageWidth / 2,
    780,
    { align: 'center' },
  );
  doc.text('This is a computer-generated receipt from TITAN X.', pageWidth / 2, 796, {
    align: 'center',
  });

  const arrayBuffer = doc.output('arraybuffer');
  return Buffer.from(arrayBuffer);
}

