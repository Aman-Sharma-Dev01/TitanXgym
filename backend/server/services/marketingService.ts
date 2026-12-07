import { randomUUID } from 'node:crypto';
import { Resend, type Response as ResendResponse } from 'resend';
import { BroadcastModel, GymSettingsModel, MemberModel } from '../models/index.ts';
import { getAudienceMembers } from './audience.ts';
import { escapeHtml, getEmailConfigStatus } from './messagingService.ts';
import { pauseResendRequests, reserveResendRequest, retryDelay } from './deliveryPolicy.ts';

const requestOptions = () => ({ signal: AbortSignal.timeout(15000) });

function checked<T>(result: ResendResponse<T>) {
  if (result.error) throw Object.assign(new Error(result.error.message), { status: result.error.statusCode,
    retryAfter: retryDelay(result.headers?.['retry-after']) });
  return result.data;
}

export function campaignHtml(message: string) {
  const fields: Record<string, string> = { member_name: 'first_name', member_id: 'member_id',
    plan_name: 'plan_name', pending_amount: 'pending_amount', expiry_date: 'expiry_date' };
  const body = escapeHtml(message).replace(/\{\{(\w+)\}\}/g, (_, key) => fields[key] ? '{{{contact.' + fields[key] + '}}}' : '');
  return '<div>' + body.replace(/\n/g, '<br>') + '</div>';
}

let running = false;
export async function runMarketing() {
  const segmentId = process.env.RESEND_SEGMENT_ID;
  if (running || !process.env.RESEND_API_KEY || !segmentId) return;
  running = true;
  const lease = randomUUID();
  const client = new Resend(process.env.RESEND_API_KEY);
  let campaign;
  try {
    const locked = await GymSettingsModel.findOneAndUpdate({ singleton_key: 'default',
      $or: [{ marketing_lease_until: null }, { marketing_lease_until: { $lte: new Date() } }] },
      { $set: { marketing_owner: lease, marketing_lease_until: new Date(Date.now() + 120000) } });
    if (!locked) return;
    // Only the worker holding this lease may change the dedicated segment.
    async function pace() {
      const held = await GymSettingsModel.updateOne({ marketing_owner: lease },
        { $set: { marketing_lease_until: new Date(Date.now() + 120000) } });
      if (!held.matchedCount) throw new Error('Campaign worker lease expired.');
      const availableAt = await reserveResendRequest();
      if (availableAt) throw Object.assign(new Error('Waiting for Resend API capacity.'), { availableAt });
    }
    campaign = await BroadcastModel.findOne({ state: { $in: ['queued','preparing','dispatching','submitted'] } })
      .sort({ created_at: 1 }).select('+attachment_token');
    if (campaign?.next_attempt > new Date()) return;
    if (!campaign && locked.contacts_synced_at > new Date(Date.now() - 15 * 60000)) return;
    if (campaign?.provider_id) {
      await pace();
      const remote = checked(await client.broadcasts.get(campaign.provider_id, requestOptions()));
      if (remote.status !== 'draft') {
        await BroadcastModel.updateOne({ _id: campaign._id }, { state: remote.status === 'sent' ? 'completed' : 'submitted', error_message: null });
        return;
      }
    }
    const audience = await getAudienceMembers(campaign?.audience || 'all');
    const desired = new Map(audience.filter(m => m.marketing_email_opt_in && m.email)
      .map(m => [m.email!.trim().toLowerCase(), m]));
    if (campaign) await BroadcastModel.updateOne({ _id: campaign._id }, { state: 'preparing', skipped_count: audience.length - desired.size, target_count: audience.length });
    await pace();
    const usage = checked(await client.usage.get(requestOptions()));
    await GymSettingsModel.updateOne({ marketing_owner: lease }, { resend_usage: { emails: usage.emails, contacts: usage.contacts, checked_at: new Date() } });
    const remoteEmails = new Set<string>();
    let cursor: string | undefined;
    do {
      await pace();
      const page = checked(await client.contacts.list({ segmentId, limit: 100, ...(cursor ? { after: cursor } : {}) }, requestOptions()));
      for (const contact of page.data) remoteEmails.add(contact.email.toLowerCase());
      cursor = page.has_more ? page.data.at(-1)?.id : undefined;
    } while (cursor);
    for (const email of remoteEmails) {
      if (!desired.has(email)) {
        await pace();
        checked(await client.contacts.segments.remove({ email, segmentId }, requestOptions()));
      }
    }
    if (desired.size && !locked.marketing_properties_ready) {
      await pace();
      const properties = checked(await client.contactProperties.list({ limit: 100 }, requestOptions()));
      for (const key of ['member_id','plan_name','pending_amount','expiry_date']) {
        if (!properties.data.some(p => p.key === key)) {
          await pace();
          checked(await client.contactProperties.create({ key, type: 'string' }, requestOptions()));
        }
      }
      await GymSettingsModel.updateOne({ marketing_owner: lease }, { marketing_properties_ready: true });
    }
    let newContacts = 0;
    for (const [email, member] of desired) {
      const properties = { member_id: member.member_id, plan_name: member.plan_name,
        pending_amount: String(member.pending_amount), expiry_date: member.expiry_date };
      const fingerprint = JSON.stringify([segmentId, email, member.full_name, properties]);
      if (member.sync_fingerprint !== fingerprint || !remoteEmails.has(email)) {
        await pace();
        const existing = await client.contacts.get({ email }, requestOptions());
        if (existing.error && existing.error.statusCode !== 404 && existing.error.name !== 'not_found') checked(existing);
        const fields = { email, firstName: member.full_name, properties };
        if (!existing.data) {
          if (usage.contacts.limit != null && usage.contacts.used + newContacts >= usage.contacts.limit) throw new Error('Resend contact limit reached.');
          await pace();
          checked(await client.contacts.create({ ...fields, segments: [{ id: segmentId }] }, requestOptions()));
          newContacts++;
        } else {
          await pace();
          checked(await client.contacts.update(fields, requestOptions()));
          if (!remoteEmails.has(email)) {
            await pace();
            checked(await client.contacts.segments.add({ email, segmentId }, requestOptions()));
          }
        }
        await MemberModel.updateOne({ _id: member._id }, { $set: { sync_fingerprint: fingerprint } });
      }
    }
    if (!campaign) {
      await GymSettingsModel.updateOne({ marketing_owner: lease }, { contacts_synced_at: new Date(), contact_sync_error: null });
      return;
    }
    if (!desired.size) {
      await BroadcastModel.updateOne({ _id: campaign._id }, { state: 'completed', error_message: 'No eligible recipients.' });
      return;
    }
    if (!campaign.provider_id) {
      const sender = await getEmailConfigStatus();
      let html = campaignHtml(campaign.message);
      if (campaign.attachment_token) html += '<p><a href="' + escapeHtml(process.env.PUBLIC_API_URL!.replace(/\/$/, '') +
        '/api/public/attachments/' + campaign.attachment_token) + '">Download ' + escapeHtml(campaign.attachment_name) + '</a></p>';
      html += '<p><a href="{{{RESEND_UNSUBSCRIBE_URL}}}">Unsubscribe</a></p>';
      await pace();
      const draft = checked(await client.broadcasts.create({ segmentId, from: sender.fromAddress!, subject: campaign.title,
        name: 'TITAN X ' + campaign._id, html }, requestOptions()));
      campaign.provider_id = draft.id;
      await BroadcastModel.updateOne({ _id: campaign._id }, { provider_id: draft.id, state: 'dispatching' });
    }
    await pace();
    checked(await client.broadcasts.send(campaign.provider_id, {}, requestOptions()));
    await BroadcastModel.updateOne({ _id: campaign._id }, { state: 'submitted', error_message: null, next_attempt: null });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Contact sync failed.';
    const status = (error as { status?: number }).status;
    const backoff = error as { availableAt?: Date; retryAfter?: number };
    const nextAttempt = backoff.availableAt || new Date(Date.now() + (status === 429 ? (backoff.retryAfter || 60) * 1000 : 300000));
    if (status === 429) await pauseResendRequests(nextAttempt);
    if (campaign) {
      const permanent = status && status >= 400 && status < 500 && status !== 429 && status !== 409;
      await BroadcastModel.updateOne({ _id: campaign._id }, { error_message: message, next_attempt: nextAttempt,
        ...(permanent ? { state: 'failed' } : {}) });
    }
    await GymSettingsModel.updateOne({ marketing_owner: lease }, { contact_sync_error: message });
  } finally {
    running = false;
    await GymSettingsModel.updateOne({ marketing_owner: lease }, { $unset: { marketing_owner: 1, marketing_lease_until: 1 } });
  }
}
