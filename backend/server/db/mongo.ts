import mongoose from 'mongoose';
import {
  CounterModel,
  DeviceIntegrationModel,
  GymSettingsModel,
  ManualWhatsAppTemplateModel,
  NotificationTemplateModel,
} from '../models/index.ts';
import { manualWhatsAppTemplateDefaults } from '../services/manualWhatsAppDefaults.ts';

mongoose.set('transactionAsyncLocalStorage', true);
let lastConnectionError: string | null = null;
let seeded = false;

export function isMongoConnected(): boolean {
  return mongoose.connection.readyState === 1 && seeded;
}

export function getMongoStatus(): {
  configured: boolean;
  connected: boolean;
  readyState: number;
  error: string | null;
} {
  return {
    configured: Boolean(process.env.MONGODB_URI?.trim()),
    connected: isMongoConnected(),
    readyState: mongoose.connection.readyState,
    error: lastConnectionError ? 'Database connection unavailable.' : null,
  };
}

let connecting: Promise<boolean> | null = null;
export function connectMongo(): Promise<boolean> {
  if (!connecting) connecting = openMongo().finally(() => { connecting = null; });
  return connecting;
}

async function openMongo(): Promise<boolean> {
  const uri = process.env.MONGODB_URI?.trim();
  if (!uri) {
    lastConnectionError = 'MONGODB_URI environment variable is not set.';
    return false;
  }

  if (mongoose.connection.readyState === 1 && seeded) {
    return true;
  }

  try {
    await mongoose.connect(uri, {
      serverSelectionTimeoutMS: 8000,
    });
    lastConnectionError = null;
    if (!seeded) {
      if (process.env.NODE_ENV === 'production') {
        const topology = await mongoose.connection.db!.admin().command({ hello: 1 });
        if (!topology.setName && topology.msg !== 'isdbgrid') throw new Error('Transactions require a MongoDB replica set or sharded cluster.');
      }
      await Promise.all(Object.values(mongoose.models).map(model => model.init()));
      await seedDefaults();
      seeded = true;
    }
    return true;
  } catch (err) {
    lastConnectionError = err instanceof Error ? err.message : 'Failed to connect to MongoDB';
    console.error('MongoDB connection or initialization failed.');
    return false;
  }
}

async function seedDefaults(): Promise<void> {
  await GymSettingsModel.updateOne({ singleton_key: 'default' }, { $setOnInsert: {
      singleton_key: 'default',
      gym_name: 'TITAN X',
      tagline: "Faridabad's Home of Strength",
      contact_number: '9217258251',
      address: 'Faridabad, Haryana, India',
      hours_mon_sat: '5:00 AM – 11:00 PM',
      hours_sun: '2:00 PM – 11:00 PM',
      maps_url: 'https://maps.app.goo.gl/upFL57pZJtMyxCqq8?g_st=ic',
      currency: 'INR',
      timezone: 'Asia/Kolkata',
      reminder_hour_ist: 9,
      whatsapp_messaging_mode: 'manual',
      whatsapp_api_version: 'v21.0',
  } }, { upsert: true });

  await Promise.all(manualWhatsAppTemplateDefaults.map((template) =>
    ManualWhatsAppTemplateModel.updateOne(
      { key: template.key },
      { $setOnInsert: template },
      { upsert: true },
    ),
  ));
  const expiredRenewalTemplate = manualWhatsAppTemplateDefaults.find((template) => template.key === 'expired_renewal');
  if (expiredRenewalTemplate) {
    await ManualWhatsAppTemplateModel.updateOne(
      {
        key: expiredRenewalTemplate.key,
        body: 'Hello {{member_name}},\n\nOur records show that your {{plan_name}} membership at {{gym_name}} expired on {{expiry_date}}. We would be pleased to help you renew so you can continue your training. Please contact us at {{gym_contact}} or visit the front desk.\n\nWe look forward to welcoming you back,\n{{gym_name}}',
      },
      { $set: { body: expiredRenewalTemplate.body } },
    );
  }

  const defaultTemplates = [
    { template_key: 'emergency_closure', name: 'Emergency gym closure', channel: 'whatsapp', days_offset: null,
      meta_template_name: 'titanx_emergency_closure', subject: null, body: 'Hello {{member_name}}, the gym will be closed on the specified date.' },
    { template_key: 'payment_receipt', name: 'Payment confirmation', channel: 'whatsapp', days_offset: null,
      meta_template_name: 'titanx_payment_receipt', subject: null, body: 'Hello {{member_name}}, received INR {{amount_paid}}. Receipt {{receipt_number}}.' },
    { template_key: 'welcome', name: 'Membership Welcome', channel: 'whatsapp', days_offset: null,
      meta_template_name: null, subject: null,
      body: "Hello {{member_name}}! Your TITAN X membership ({{member_id}}) for {{plan_name}} is registered through {{expiry_date}}. Welcome to the gym!" },
    { template_key: 'expired_1d', name: 'Membership Expired Yesterday', channel: 'whatsapp', days_offset: -1,
      meta_template_name: null, subject: null,
      body: "Hello {{member_name}}, your TITAN X membership expired on {{expiry_date}}. Contact the gym to renew and continue training." },
    { template_key: 'expired_renewal', name: 'Expired Membership Renewal', channel: 'whatsapp', days_offset: null,
      meta_template_name: null, subject: null,
      body: "Hello {{member_name}}, your TITAN X membership expired on {{expiry_date}}. Renew your membership and come back to training!" },
    {
      template_key: 'expiry_7d',
      name: '7 Days Before Expiry',
      channel: 'whatsapp',
      days_offset: 7,
      meta_template_name: 'titanx_expiry_reminder',
      subject: null,
      body: "Hello {{member_name}}!\n\nYour TITAN X gym membership is expiring on {{expiry_date}}.\n\nYou have {{days_remaining}} days remaining.\n\nPlease renew your membership to continue your fitness journey.\n\nThank you,\nTITAN X – Faridabad's Home of Strength",
    },
    {
      template_key: 'expiry_3d',
      name: '3 Days Before Expiry',
      channel: 'whatsapp',
      days_offset: 3,
      meta_template_name: 'titanx_expiry_reminder',
      subject: null,
      body: "Hello {{member_name}}!\n\nYour TITAN X gym membership is expiring on {{expiry_date}}.\n\nYou have {{days_remaining}} days remaining.\n\nPlease renew your membership to continue your fitness journey.\n\nThank you,\nTITAN X – Faridabad's Home of Strength",
    },
    {
      template_key: 'expiry_1d',
      name: '1 Day Before Expiry',
      channel: 'whatsapp',
      days_offset: 1,
      meta_template_name: 'titanx_expiry_reminder',
      subject: null,
      body: "Hello {{member_name}}!\n\nReminder: Your TITAN X gym membership expires tomorrow ({{expiry_date}}).\n\nPlease renew at reception or call 9217258251 to stay uninterrupted.\n\nTITAN X – Faridabad's Home of Strength",
    },
    {
      template_key: 'expiry_0d',
      name: 'On Expiry Date',
      channel: 'whatsapp',
      days_offset: 0,
      meta_template_name: 'titanx_expired_notice',
      subject: null,
      body: "Hello {{member_name}}!\n\nYour TITAN X gym membership expires today ({{expiry_date}}).\n\nRenew your plan today to keep training without interruption.\n\nTITAN X – Faridabad's Home of Strength",
    },
    {
      template_key: 'renewal_confirmation',
      name: 'Renewal Confirmation',
      channel: 'whatsapp',
      days_offset: null,
      meta_template_name: 'titanx_renewal_confirmation',
      subject: null,
      body: "Hello {{member_name}}!\n\nYour TITAN X membership ({{plan_name}}) has been renewed successfully and is valid until {{expiry_date}}.\n\nKeep training stronger!\nTITAN X – Faridabad's Home of Strength",
    },
    {
      template_key: 'expiry_7d',
      name: '7 Days Before Expiry',
      channel: 'email',
      days_offset: 7,
      meta_template_name: null,
      subject: 'TITAN X Membership Expiring in 7 Days – {{member_id}}',
      body: "Hello {{member_name}},\n\nYour TITAN X ({{plan_name}}) membership is expiring on {{expiry_date}} ({{days_remaining}} days remaining).\n\nPlease renew your membership at the TITAN X reception desk or call +91 9217258251.\n\nThank you,\nTITAN X – Faridabad's Home of Strength",
    },
    {
      template_key: 'expiry_3d',
      name: '3 Days Before Expiry',
      channel: 'email',
      days_offset: 3,
      meta_template_name: null,
      subject: 'TITAN X Membership Expiring in 3 Days – {{member_id}}',
      body: "Hello {{member_name}},\n\nYour TITAN X ({{plan_name}}) membership is expiring on {{expiry_date}} ({{days_remaining}} days remaining).\n\nRenew early to continue your strength training without interruption.\n\nTITAN X – Faridabad's Home of Strength",
    },
    {
      template_key: 'expiry_1d',
      name: '1 Day Before Expiry',
      channel: 'email',
      days_offset: 1,
      meta_template_name: null,
      subject: 'Final Reminder: TITAN X Membership Expires Tomorrow',
      body: "Hello {{member_name}},\n\nYour TITAN X membership expires tomorrow ({{expiry_date}}). Visit reception or call +91 9217258251 to renew.\n\nTITAN X – Faridabad's Home of Strength",
    },
    {
      template_key: 'expiry_0d',
      name: 'On Expiry Date',
      channel: 'email',
      days_offset: 0,
      meta_template_name: null,
      subject: 'TITAN X Membership Expires Today ({{expiry_date}})',
      body: "Hello {{member_name}},\n\nYour TITAN X membership expires today ({{expiry_date}}). Renew at the front desk to keep your active access.\n\nTITAN X – Faridabad's Home of Strength",
    },
    {
      template_key: 'expired_1d',
      name: 'Membership Expired Yesterday',
      channel: 'email',
      days_offset: -1,
      meta_template_name: null,
      subject: 'Your TITAN X Membership Has Expired',
      body: "Hello {{member_name}},\n\nYour TITAN X ({{plan_name}}) membership expired on {{expiry_date}}. Contact the front desk to renew and continue training.\n\nTITAN X – Faridabad's Home of Strength",
    },
    {
      template_key: 'expired_renewal',
      name: 'Expired Membership Renewal',
      channel: 'email',
      days_offset: null,
      meta_template_name: null,
      subject: 'Renew Your TITAN X Membership',
      body: "Hello {{member_name}},\n\nYour TITAN X ({{plan_name}}) membership expired on {{expiry_date}}. We would be happy to welcome you back. Contact the front desk to renew your membership.\n\nTITAN X – Faridabad's Home of Strength",
    },
    {
      template_key: 'renewal_confirmation',
      name: 'Renewal Confirmation',
      channel: 'email',
      days_offset: null,
      meta_template_name: null,
      subject: 'TITAN X Membership Renewed – Valid Until {{expiry_date}}',
      body: "Hello {{member_name}},\n\nThank you for renewing your {{plan_name}} membership at TITAN X.\nYour membership is active through {{expiry_date}}.\n\nSee you on the floor!\nTITAN X – Faridabad's Home of Strength",
    },
    {
      template_key: 'payment_receipt',
      name: 'Payment Receipt',
      channel: 'email',
      days_offset: null,
      meta_template_name: null,
      subject: 'TITAN X Payment Receipt {{receipt_number}}',
      body: "Hello {{member_name}},\n\nWe received your payment of INR {{amount_paid}} on {{payment_date}} (Receipt: {{receipt_number}}).\nPlan: {{plan_name}} | Valid until: {{expiry_date}}.\n\nThank you,\nTITAN X – Faridabad's Home of Strength",
    },
  ];

  for (const t of defaultTemplates) {
    await NotificationTemplateModel.updateOne(
      { template_key: t.template_key, channel: t.channel },
      { $setOnInsert: { ...t, enabled: true } },
      { upsert: true },
    );
  }

  const existingDevice = await DeviceIntegrationModel.findOne().lean();
  if (!existingDevice) {
    await DeviceIntegrationModel.create({
      name: 'Main Entrance Biometric Terminal',
      vendor: 'hikvision',
      protocol: 'ISAPI',
      port: 80,
      is_enabled: false,
      notes: 'Reserved for future Hikvision ISAPI biometric attendance integration (disabled in V1).',
    });
  }
}

export async function generateNextMemberId(): Promise<string> {
  const counter = await CounterModel.findByIdAndUpdate(
    'member_id',
    { $inc: { seq: 1 } },
    { returnDocument: 'after', upsert: true },
  );
  return `TX${String(counter?.seq || 1).padStart(4, '0')}`;
}

export async function generateReceiptNumber(): Promise<string> {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  const counter = await CounterModel.findByIdAndUpdate(
    'receipt_seq',
    { $inc: { seq: 1 } },
    { returnDocument: 'after', upsert: true },
  );
  const seq = String(counter?.seq || 1).padStart(4, '0');
  return `TXR-${y}${m}${d}-${seq}`;
}

export function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
