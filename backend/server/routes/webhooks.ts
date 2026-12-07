import { createHmac, timingSafeEqual } from 'node:crypto';
import express, { Router } from 'express';
import { Resend } from 'resend';
import mongoose from 'mongoose';
import { isMongoConnected } from '../db/mongo.ts';
import { BroadcastModel, DeliveryEventModel, NotificationModel, ServiceWindowModel } from '../models/index.ts';
import { pauseChannel } from '../services/deliveryPolicy.ts';
import { route } from '../services/http.ts';

export const webhooks = Router();
webhooks.get('/whatsapp', (req, res) => {
  if (req.query['hub.mode'] === 'subscribe' && process.env.WHATSAPP_VERIFY_TOKEN &&
      req.query['hub.verify_token'] === process.env.WHATSAPP_VERIFY_TOKEN) res.send(String(req.query['hub.challenge'] || ''));
  else res.sendStatus(403);
});
webhooks.use(express.raw({ type: 'application/json', limit: '1mb' }));

export function validMetaSignature(body: Buffer, signature: string, secret: string) {
  if (!secret || !Buffer.isBuffer(body) || !/^sha256=[a-f0-9]{64}$/.test(signature)) return false;
  return timingSafeEqual(createHmac('sha256', secret).update(body).digest(), Buffer.from(signature.slice(7), 'hex'));
}

const previous: Record<string, string[]> = {
  sent: ['sending','unconfirmed','queued'],
  delivered: ['sending','unconfirmed','sent','queued'],
  read: ['sending','unconfirmed','sent','delivered','queued'],
  failed: ['sending','unconfirmed','sent'],
};

webhooks.post('/whatsapp', route(async (req, res) => {
  if (!validMetaSignature(req.body, req.get('x-hub-signature-256') || '', process.env.WHATSAPP_APP_SECRET || '')) { res.sendStatus(403); return; }
  if (!isMongoConnected()) { res.sendStatus(503); return; }
  const body = JSON.parse(req.body.toString());
  for (const entry of body.entry || []) {
    for (const change of entry.changes || []) {
      const phoneId = change.value?.metadata?.phone_number_id;
      for (const inbound of change.value?.messages || []) {
        const timestamp = Number(inbound.timestamp) * 1000;
        const expires = timestamp + 86400000;
        if (!/^\d+$/.test(phoneId || '') || !/^\d{7,15}$/.test(inbound.from || '') ||
            !['text','image','audio','video','document','location','contacts','interactive','button','sticker'].includes(inbound.type) ||
            !Number.isFinite(timestamp) || timestamp > Date.now() || expires <= Date.now()) continue;
        await ServiceWindowModel.updateOne({ _id: phoneId + ':' + inbound.from },
          { $max: { expires: new Date(expires) } }, { upsert: true });
      }
      for (const event of change.value?.statuses || []) {
        const allowed = previous[event.status];
        if (!allowed || !event.id) continue;
        const callback = /^([a-f0-9]{24}):(\d+)$/.exec(event.biz_opaque_callback_data || '');
        const identity = callback ? { _id: callback[1], retry_count: Number(callback[2]) } : { external_message_id: event.id };
        const retry = event.status === 'failed' && callback && Number(callback[2]) < 6 &&
          [130429,131000,131016,131048,131056].includes(event.errors?.[0]?.code);
        if (retry && [130429,131048].includes(event.errors?.[0]?.code)) {
          await pauseChannel('whatsapp', new Date(Date.now() + 60000 * Number(callback![2])));
        }
        await NotificationModel.updateOne({ channel: 'whatsapp', ...identity, status: { $in: allowed } }, {
          $set: { status: retry ? 'queued' : event.status, external_message_id: event.id,
            error_message: event.errors?.[0]?.title || null,
            ...(retry ? { due_at: new Date(Date.now() + 60000 * Number(callback![2])) } : {}) },
          ...(['read','delivered'].includes(event.status) ? { $unset: { payload: 1 } } : {}),
        });
      }
    }
  }
  res.sendStatus(200);
}));

webhooks.post('/resend', route(async (req, res) => {
  const secret = process.env.RESEND_WEBHOOK_SECRET;
  if (!secret || !Buffer.isBuffer(req.body)) { res.sendStatus(403); return; }
  let event;
  try {
    event = new Resend(process.env.RESEND_API_KEY || 'webhook-only').webhooks.verify({
      payload: req.body.toString('utf8'), webhookSecret: secret,
      headers: { id: req.get('svix-id') || '', timestamp: req.get('svix-timestamp') || '', signature: req.get('svix-signature') || '' },
    });
  } catch { res.sendStatus(403); return; }
  if (!isMongoConnected()) { res.sendStatus(503); return; }
  const kind = event.type.split('.')[1];
  if (!('email_id' in event.data)) { res.sendStatus(200); return; }
  const data: { email_id: string; tags?: Record<string,string>; broadcast_id?: string } = event.data;
  const counters: Record<string,string> = { sent: 'sent_count', delivered: 'delivered_count', opened: 'opened_count', clicked: 'clicked_count',
    bounced: 'failed_count', complained: 'complained_count', suppressed: 'failed_count', failed: 'failed_count' };
  if (event.type.startsWith('email.') && 'email_id' in data && data.email_id && counters[kind]) {
    if (data.broadcast_id) {
      const id = data.email_id + ':' + counters[kind];
      await mongoose.connection.transaction(async () => {
        const inserted = await DeliveryEventModel.updateOne({ _id: id }, { $setOnInsert: { broadcast_id: data.broadcast_id, event: kind } }, { upsert: true });
        if (inserted.upsertedCount) await BroadcastModel.updateOne({ provider_id: data.broadcast_id }, { $inc: { [counters[kind]]: 1 } });
      });
    } else {
      const status = ['opened','clicked'].includes(kind) ? 'read' : ['bounced','suppressed','complained'].includes(kind) ? 'failed' : kind;
      const localId = data.tags?.notification_id || '';
      const identity = /^[a-f\d]{24}$/.test(localId) ? { _id: localId } : { external_message_id: data.email_id };
      await NotificationModel.updateOne({ channel: 'email', ...identity, status: { $in: kind === 'complained' ? [...previous.failed,'read','delivered'] : previous[status] } },
        { $set: { status, external_message_id: data.email_id, error_message: status === 'failed' ? 'Resend reported ' + kind : null } });
    }
  }
  res.sendStatus(200);
}));
