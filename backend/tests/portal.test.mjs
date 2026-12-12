import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHmac } from 'node:crypto';
import { createRequire } from 'node:module';
import express from 'express';
import mongoose from 'mongoose';

test('isolated replica-set portal', { skip: !process.env.TEST_MONGOD }, async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'titanx-test-'));
  const socket = createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const mongo = spawn(process.env.TEST_MONGOD, ['--bind_ip','127.0.0.1','--port',String(port),'--replSet','portal',
    '--dbpath',dir,'--logpath',path.join(dir,'mongo.log')], { stdio: 'ignore', windowsHide: true });
  t.after(async () => {
    await mongoose.disconnect();
    if (mongo.exitCode === null && !mongo.signalCode) { const exit = once(mongo,'exit'); mongo.kill(); await exit; }
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  const baseMongo = 'mongodb://127.0.0.1:' + port;
  const init = new mongoose.mongo.MongoClient(baseMongo + '/?directConnection=true', { serverSelectionTimeoutMS: 15000 });
  await init.connect();
  await init.db('admin').command({ replSetInitiate: { _id: 'portal', members: [{ _id: 0, host: '127.0.0.1:' + port }] } });
  await init.close();
  process.env.DOTENV_CONFIG_PATH = path.join(dir, 'no-dotenv');
  Object.assign(process.env, { NODE_ENV: 'test', MONGODB_URI: baseMongo + '/gym?replicaSet=portal', JWT_SECRET: 'isolated-test-secret-1234',
    ADMIN_EMAIL: '', ADMIN_PASSWORD: '', RESEND_API_KEY: 're_test', RESEND_SEGMENT_ID: 'segment', RESEND_FROM_ADDRESS: 'gym@example.test',
    WHATSAPP_WABA_ID: '1234', WHATSAPP_PHONE_NUMBER_ID: '5678', WHATSAPP_ACCESS_TOKEN: 'test',
    WHATSAPP_APP_SECRET: 'test-secret', WHATSAPP_TEMPLATE_LANGUAGE: 'en', RESEND_WEBHOOK_SECRET: 'whsec_' + Buffer.from('test-signing-secret').toString('base64') });
  const { createApp } = await import('../server.ts');
  const { connectMongo } = await import('../server/db/mongo.ts');
  const { drainDeliveries } = await import('../server/services/deliveryWorker.ts');
  const { runMarketing } = await import('../server/services/marketingService.ts');
  const { getTodayIST } = await import('../server/utils/time.ts');
  const { NotificationModel, NotificationTemplateModel, MemberModel, PaymentModel, BroadcastModel, DispatchGateModel, MessagingUsageModel, ServiceWindowModel, SubscriptionModel, ManualWhatsAppActivityModel } = await import('../server/models/index.ts');
  assert.ok(await connectMongo());
  await Promise.all(Object.values(mongoose.models).map(model => model.init()));
  const app = createApp();
  const dist = path.resolve(import.meta.dirname, '../../frontend/dist');
  app.use(express.static(dist)); app.get('*', (_, res) => res.sendFile(path.join(dist, 'index.html')));
  const server = app.listen(0, '127.0.0.1');
  await once(server,'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port;
  const realFetch = globalThis.fetch;
  const providerCalls = [];
  let category = 'UTILITY', rejectPayment = true, sending = false;
  let rejectEmail = false;
  const contacts = new Set();
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(input);
    if (url.origin === base) return realFetch(input, options);
    assert.ok(['api.resend.com','graph.facebook.com'].includes(url.hostname), 'Unexpected network destination');
    const body = options.body ? JSON.parse(options.body) : {};
    providerCalls.push({ path: url.pathname, body, key: new Headers(options.headers).get('idempotency-key') });
    if (url.pathname.endsWith('/message_templates')) return Response.json({ data: [{ name: url.searchParams.get('name'), language: 'en', status: 'APPROVED', category }] });
    if (url.pathname.endsWith('/messages')) {
      assert.equal(body.type, 'template');
      if (rejectPayment) { rejectPayment = false; return Response.json({ error: { message: 'Rate limited' } }, { status: 429 }); }
      return Response.json({ messages: [{ id: 'wamid.' + providerCalls.length }] });
    }
    if (url.pathname === '/emails') {
      if (rejectEmail) {
        rejectEmail = false;
        return Response.json({ name: 'rate_limit_exceeded', message: 'Slow down', statusCode: 429 },
          { status: 429, headers: { 'retry-after': '120' } });
      }
      return Response.json({ id: 'email-' + providerCalls.length });
    }
    if (url.pathname === '/contact-properties') return Response.json({ data: ['member_id','plan_name','pending_amount','expiry_date'].map(key=>({key})) });
    if (url.pathname === '/usage') return Response.json({ contacts: { used: 0, limit: 1000 }, emails: { daily: { limit: 100, used: 0 }, monthly: { limit: 3000, used: 0 } } });
    if (url.pathname === '/segments/segment/contacts') return Response.json({ data: [...contacts].map(email => ({ id: email, email })), has_more: false });
    if (url.pathname.startsWith('/contacts/') && !contacts.has(decodeURIComponent(url.pathname.slice(10)))) return Response.json({ name: 'not_found', statusCode: 404, message: 'Unknown contact' }, { status: 404 });
    if (url.pathname === '/contacts') { assert.equal(body.unsubscribed, undefined); contacts.add(body.email); return Response.json({ id: 'contact' }); }
    if (url.pathname === '/broadcasts') return Response.json({ id: 'campaign-test' });
    if (url.pathname.endsWith('/send')) { sending = true; return Response.json({ id: 'campaign-test' }); }
    if (url.pathname === '/broadcasts/campaign-test') return Response.json({ status: sending ? 'sent' : 'draft' });
    throw new Error('Unexpected provider operation ' + url.pathname);
  };
  t.after(() => { globalThis.fetch = realFetch; });
  let token, member, plan;
  async function api(pathname, body, key, method) {
    const response = await fetch(base + '/api/' + pathname, { method: method || (body ? 'POST' : 'GET'),
      headers: { 'Content-Type':'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(key ? { 'Idempotency-Key':key } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, body: await response.json() };
  }
  await t.test('owner setup, concurrent registration, payment and renewal replays', async () => {
    assert.equal((await api('admin/dashboard')).status,401);
    const setup = await api('auth/setup',{name:'Test Owner',email:'owner@example.test',password:'testing-12345'});
    assert.equal(setup.status,201); token=setup.body.token;
    plan = await api('admin/plans',{name:'Monthly',duration:1,duration_unit:'months',price:100});
    const data = { full_name:'Test Member',mobile:'9999999999',email:'member@example.test',plan_name:'Monthly',
      expiry_date:getTodayIST(), total_fee:100,amount_paid:10,whatsapp_opt_in:true,marketing_email_opt_in:true };
    assert.equal(plan.status,201);
    const signup = await Promise.all([api('admin/members',data,'signup-key'),api('admin/members',data,'signup-key')]);
    assert.deepEqual(signup[0],signup[1]); assert.equal(signup[0].status,201); member=signup[0].body;
    assert.equal(await MemberModel.countDocuments(),1);
    const pay = { subscription_id:member.subscription_id,amount:80,payment_method:'Cash' };
    const payments = await Promise.all([api('admin/payments',pay,'payment-key'),api('admin/payments',pay,'payment-key')]);
    assert.equal(payments[0].status,201); assert.deepEqual(payments[0],payments[1]); assert.equal(payments[0].body.pending_amount,10);
    assert.equal((await api('admin/payments',{...pay,amount:2},'payment-key')).status,409);
    assert.equal((await api('admin/payments',pay,'different-key')).status,400);
    assert.equal(await PaymentModel.countDocuments(),2);
    const renew = {member_db_id:member.id,plan_name:'Renewed',start_date:getTodayIST(),expiry_date:getTodayIST(),total_fee:100};
    assert.equal((await api('admin/subscriptions/renew',renew,'renew-key')).status,201);
    await api('admin/reminders/run-daily',{});
    const count = await NotificationModel.countDocuments();
    await api('admin/reminders/run-daily',{});
    assert.equal(await NotificationModel.countDocuments(),count);
  });
  await t.test('manual WhatsApp mode stores consent-checked activity without Cloud API dispatch', async () => {
    const config = await api('admin/manual-whatsapp/config');
    assert.equal(config.status, 200);
    assert.equal(config.body.mode, 'manual');
    assert.equal(config.body.templates.length, 8);
    assert.ok(config.body.templates.some((template) => template.key === 'expired_renewal'));
    assert.equal(await NotificationModel.countDocuments({ channel: 'whatsapp', status: 'queued' }), 0);
    assert.ok(await NotificationModel.exists({ channel: 'email', member_db_id: member.id }));
    const { sendWhatsAppMessage } = await import('../server/services/messagingService.ts');
    const { drainDeliveries } = await import('../server/services/deliveryWorker.ts');
    const graphCallsBefore = providerCalls.filter((call) => call.path.endsWith('/messages')).length;
    const dispatch = await sendWhatsAppMessage({
      memberDbId: member.id,
      mobile: '9999999999',
      optIn: true,
      messageBody: 'Test message',
      templateParams: [],
      type: 'welcome',
      title: 'Manual mode test',
      dedupeKey: 'manual-mode-no-cloud',
    });
    assert.equal(dispatch.status, 'skipped');
    assert.equal(await NotificationModel.countDocuments({ dedupe_key: 'manual-mode-no-cloud' }), 0);
    const emailCallsBefore = providerCalls.filter((call) => call.path === '/emails').length;
    const pausedJob = await NotificationModel.create({
      type: 'welcome',
      channel: 'whatsapp',
      member_db_id: member.id,
      title: 'Paused automatic job',
      message: 'Should remain paused',
      status: 'queued',
      due_at: new Date(0),
      dedupe_key: 'paused-manual-mode-job',
      payload: { type: 'welcome' },
    });
    await drainDeliveries();
    assert.equal((await NotificationModel.findById(pausedJob._id)).status, 'queued');
    assert.equal(providerCalls.filter((call) => call.path.endsWith('/messages')).length, graphCallsBefore);
    assert.ok(providerCalls.filter((call) => call.path === '/emails').length > emailCallsBefore);

    await MemberModel.updateOne({ _id: member.id }, { $set: { whatsapp_opt_in: false } });
    const noConsent = await api('admin/manual-whatsapp/history', {
      member_db_id: member.id,
      phone_number: '919999999999',
      message_type: 'custom',
      message_body: 'Consent must be checked',
    });
    assert.equal(noConsent.status, 403);
    await MemberModel.updateOne({ _id: member.id }, { $set: { whatsapp_opt_in: true } });
    const currentSubscription = await SubscriptionModel.findOne({ member_db_id: member.id, is_current: true }).lean();
    assert.ok(currentSubscription);
    const notExpired = await api('admin/manual-whatsapp/history', {
      member_db_id: member.id,
      subscription_id: String(currentSubscription._id),
      phone_number: '919999999999',
      message_type: 'expired_renewal',
      message_body: 'Please renew your expired membership.',
    });
    assert.equal(notExpired.status, 409);
    await SubscriptionModel.updateOne(
      { _id: currentSubscription._id },
      { $set: { expiry_date: '2000-01-01' } },
    );
    const expiredOnly = await api('admin/manual-whatsapp/history', {
      member_db_id: member.id,
      subscription_id: String(currentSubscription._id),
      phone_number: '919999999999',
      message_type: 'expired_renewal',
      message_body: 'Please renew your expired membership.',
    });
    assert.equal(expiredOnly.status, 201);
    await SubscriptionModel.updateOne(
      { _id: currentSubscription._id },
      { $set: { expiry_date: currentSubscription.expiry_date } },
    );

    const opened = await api('admin/manual-whatsapp/history', {
      member_db_id: member.id,
      phone_number: '919999999999',
      message_type: 'custom',
      message_body: 'Hello Test Member',
    });
    assert.equal(opened.status, 201);
    assert.equal(opened.body.activity.status, 'whatsapp_opened');
    assert.equal(opened.body.activity.messaging_mode, 'manual');

    const confirmed = await api(
      `admin/manual-whatsapp/history/${opened.body.activity.id}/confirm`,
      {},
      'manual-history-confirm',
    );
    assert.equal(confirmed.status, 200);
    assert.equal(confirmed.body.status, 'manually_confirmed_sent');
    assert.equal(await ManualWhatsAppActivityModel.countDocuments({ status: 'manually_confirmed_sent' }), 1);

    const disabled = await api(
      'admin/manual-whatsapp/mode',
      { mode: 'disabled' },
      'manual-mode-disable',
      'PUT',
    );
    assert.equal(disabled.status, 200);
    assert.equal((await NotificationModel.findById(pausedJob._id)).status, 'skipped');
    const blocked = await api('admin/manual-whatsapp/history', {
      member_db_id: member.id,
      phone_number: '919999999999',
      message_type: 'custom',
      message_body: 'Should be rejected',
    });
    assert.equal(blocked.status, 409);

    const enabled = await api(
      'admin/manual-whatsapp/mode',
      { mode: 'automatic' },
      'manual-mode-enable-auto',
      'PUT',
    );
    assert.equal(enabled.status, 200);
    assert.equal(enabled.body.mode, 'automatic');
    assert.equal((await NotificationModel.findById(pausedJob._id)).status, 'skipped');
  });
  await t.test('utility-only dispatch, backoff, authenticated delivery receipts', async () => {
    const inbound = JSON.stringify({ entry: [{ changes: [{ value: { metadata: { phone_number_id: '5678' },
      messages: [{ from: '919999999999', type: 'text', timestamp: String(Math.floor(Date.now() / 1000)) }] } }] }] });
    const signed = await fetch(base + '/api/webhooks/whatsapp', { method: 'POST', body: inbound, headers: {
      'Content-Type': 'application/json', 'x-hub-signature-256': 'sha256=' + createHmac('sha256','test-secret').update(inbound).digest('hex') } });
    assert.equal(signed.status, 200);
    await drainDeliveries();
    const waiting = await NotificationModel.findOne({channel:'whatsapp',status:'queued',retry_count:1});
    assert.ok(waiting); assert.ok(waiting.due_at > new Date());
    await NotificationModel.updateOne({_id:waiting._id},{due_at:new Date(0)});
    await DispatchGateModel.updateOne({_id:'whatsapp'},{next_at:new Date(0)});
    await drainDeliveries();
    const job = await NotificationModel.findById(waiting._id);
    assert.equal(job.status,'sent'); assert.equal(job.retry_count,2);
    const raw = JSON.stringify({entry:[{changes:[{value:{statuses:[{id:job.external_message_id,status:'delivered'}]}}]}]});
    async function receipt(sig) { return fetch(base+'/api/webhooks/whatsapp',{method:'POST',headers:{'Content-Type':'application/json','x-hub-signature-256':sig},body:raw}); }
    assert.equal((await receipt('invalid')).status,403);
    assert.equal((await receipt('sha256='+createHmac('sha256','test-secret').update(raw).digest('hex'))).status,200);
    assert.equal((await NotificationModel.findById(job._id)).status,'delivered');
    const older=raw.replace('"delivered"','"sent"');
    await fetch(base+'/api/webhooks/whatsapp',{method:'POST',body:older,headers:{'Content-Type':'application/json',
      'x-hub-signature-256':'sha256='+createHmac('sha256','test-secret').update(older).digest('hex')}});
    assert.equal((await NotificationModel.findById(job._id)).status,'delivered');
    category='MARKETING';
    await api('admin/emergency-closure',{date:getTodayIST()});
    const before=providerCalls.filter(c=>c.path.endsWith('/messages')).length;
    for (let i = 0; i < 6 && await NotificationModel.exists({type:'emergency_closure',status:'queued'}); i++) {
      await DispatchGateModel.updateOne({_id:'whatsapp'},{next_at:new Date(0)});
      await drainDeliveries();
    }
    assert.equal(providerCalls.filter(c=>c.path.endsWith('/messages')).length,before);
    assert.equal((await NotificationModel.findOne({type:'emergency_closure'})).status,'failed');
  });
  await t.test('separate marketing API, contact consent and duplicate analytics events', async () => {
    const data={title:'Gym event',message:'Hello {{member_name}}',audience:'all'};
    assert.equal((await api('admin/notifications/broadcast',{...data,channels:['whatsapp']})).status,400);
    assert.equal((await api('admin/notifications/broadcast',data,'campaign-key')).status,202);
    await runMarketing(); await runMarketing();
    const record=await BroadcastModel.findOne();
    assert.equal(record.state,'completed',record.error_message); assert.equal(contacts.size,1);
    assert.equal(providerCalls.filter(c=>c.path.endsWith('/send')).length,1);
    const id='event-abc', ts=String(Math.floor(Date.now()/1000));
    const raw=JSON.stringify({type:'email.delivered',created_at:new Date().toISOString(),data:{email_id:'recipient-email',broadcast_id:'campaign-test'}});
    const sig=createHmac('sha256','test-signing-secret').update([id,ts,raw].join('.')).digest('base64');
    for (let i=0;i<2;i++) assert.equal((await fetch(base+'/api/webhooks/resend',{method:'POST',body:raw,
      headers:{'Content-Type':'application/json','svix-id':id,'svix-timestamp':ts,'svix-signature':'v1,'+sig}})).status,200);
    assert.equal((await BroadcastModel.findById(record._id)).delivered_count,1);
  });
  if (process.env.TEST_PLAYWRIGHT) {
    const {chromium} = createRequire(import.meta.url)(process.env.TEST_PLAYWRIGHT);
    for (const executablePath of process.env.TEST_BROWSERS.split(path.delimiter)) {
      await t.test('browser, mobile layout and offline PWA on '+path.basename(executablePath),async () => {
        const browser = await chromium.launch({executablePath,headless:true,args:['--no-sandbox', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']});
        try {
          const context=await browser.newContext({viewport:{width:390,height:844}});
          await context.route('**/*', route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
          const page=await context.newPage(); const errors=[];
          page.on('pageerror',e=>errors.push(e.message));
          await page.goto(base); await page.locator('h1').waitFor();
          await page.goto(base+'/admin/login');
          await page.locator('input[type=email]').first().fill('owner@example.test');
          await page.locator('input[type=password]').first().fill('testing-12345');
          await page.locator('button[type=submit]').first().click();
          await page.waitForURL('**/admin');
          for (const url of ['members','members/new','members/'+member.id,'plans','payments','subscriptions','expiring-soon','expired-members',
            'analytics','exports','settings','recycle-bin','notifications']) {
            await page.goto(base+'/admin/'+url); await page.locator('h1').first().waitFor({timeout:10000}).catch(() => assert.fail('Could not render ' + url + ': ' + errors.join(', ')));
          }
          await page.getByRole('button',{name:/Broadcast Events/}).click();
          const form=page.locator('form');
          assert.equal(await form.getByRole('checkbox',{name:/Email/}).isChecked(),true);
          assert.equal(await form.getByText(/WhatsApp/).count(),0);
          assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth + 1));
          await form.locator('input[type=text]').fill('Browser test campaign');
          await form.locator('textarea').fill('Training schedule update.');
          let submissions = 0;
          page.on('request', req => { if (req.method() === 'POST' && req.url().endsWith('/notifications/broadcast')) submissions++; });
          await form.evaluate(f => { f.requestSubmit(); f.requestSubmit(); });
          await page.getByText('Broadcast "Browser test campaign" queued.').first().waitFor();
          assert.equal(submissions, 1);
          await page.setViewportSize({ width: 1280, height: 800 });
          assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth + 1));
          await page.evaluate(()=>navigator.serviceWorker.ready);
          await page.goto(base);
          await context.setOffline(true); await page.reload();
          await page.locator('h1').waitFor();
          assert.deepEqual(errors,[]);
        } finally { await browser.close(); }
      });
    }
  }
  await t.test('inquiries, exports, roles and recycle-bin recovery',async()=>{
    const inquiry={ name:'Test Visitor',mobile:'9999999988',message:'Please share the opening hours.' };
    assert.equal((await api('public/contact',inquiry,'inquiry-key')).status,201);
    assert.equal((await api('public/contact',inquiry,'inquiry-key')).status,201);
    const settings=await api('admin/settings');
    assert.equal(settings.body.inquiries.length,1);
    const template=await fetch(base+'/api/admin/import/template',{headers:{Authorization:'Bearer '+token}});
    const ExcelJS=(await import('exceljs')).default;
    const workbook=new ExcelJS.Workbook();
    await workbook.xlsx.load(await template.arrayBuffer());
    const sheet=workbook.worksheets[0];
    sheet.spliceRows(2,sheet.rowCount-1);
    const headers=sheet.getRow(1).values;
    const fields={full_name:'Imported Tester',mobile:'8888888877',email:'import@example.test',plan_name:'Monthly',
      start_date:getTodayIST(),expiry_date:getTodayIST(),total_fee:100,amount_paid:10};
    const row=sheet.getRow(2);
    headers.forEach((key,index)=>{if (key in fields) row.getCell(index).value=fields[key];});
    const fileBase64=Buffer.from(await workbook.xlsx.writeBuffer()).toString('base64');
    const imported=await api('admin/import/members',{fileBase64});
    assert.equal(imported.body.importedCount,1,JSON.stringify(imported.body));
    assert.equal((await api('admin/import/members',{fileBase64})).body.skippedCount,1);
    const importedMember=await MemberModel.findOne({mobile:'8888888877'});
    assert.equal(importedMember.whatsapp_opt_in,true);
    assert.equal(await NotificationModel.countDocuments({member_db_id:importedMember._id,channel:'email'}),1);
    const csv=await fetch(base+'/api/admin/exports/download?type=payments&format=csv',{headers:{Authorization:'Bearer '+token}});
    assert.equal(csv.status,200); assert.match(await csv.text(),/Test Member/);
    assert.equal((await api('admin/members/'+member.id,undefined,undefined,'DELETE')).status,200);
    assert.equal((await api('admin/recycle-bin')).body.members.length,1);
    assert.equal((await api('admin/recycle-bin/restore',{type:'member',id:member.id})).status,200);
    const staff={name:'Front desk',email:'desk@example.test',password:'testing-12345',role:'receptionist'};
    assert.equal((await api('auth/staff',staff)).status,201);
    const session=await api('auth/login',staff); const owner=token; token=session.body.token;
    assert.equal((await api('admin/notifications/broadcast',{title:'Test',message:'Test'})).status,403);
    assert.equal((await api('admin/emergency-closure',{date:getTodayIST()})).status,403);
    token=owner;
  });
  await t.test('logout revokes bearer session',async()=>{
    assert.equal((await api('auth/logout',{})).status,200);
    assert.equal((await api('admin/dashboard')).status,401);
  });

  await t.test('100 expiring memberships queue both channels and share dispatch slots across workers', async () => {
    const { runDailyExpiryAndReminderJob } = await import('../server/services/schedulerService.ts');
    const { reserveResendSubmission } = await import('../server/services/deliveryPolicy.ts');
    category = 'UTILITY';
    await SubscriptionModel.updateMany({}, { is_current: false });
    await NotificationModel.deleteMany({ status: 'queued' });
    await DispatchGateModel.deleteMany({});
    await MessagingUsageModel.deleteMany({});
    const today = getTodayIST();
    const members = await MemberModel.insertMany(Array.from({ length: 100 }, (_, index) => ({
      member_id: 'LOAD-' + index, full_name: 'Test ' + index, mobile: String(8000000000 + index),
      email: 'load-' + index + '@example.test', registration_date: today, whatsapp_opt_in: true,
    })));
    await SubscriptionModel.insertMany(members.map(m => ({ member_db_id: m._id, plan_name: 'Gym',
      start_date: today, expiry_date: today, total_fee: 100 })));
    await ServiceWindowModel.insertMany(members.slice(0, 50).map(m => ({
      _id: '5678:91' + m.mobile, expires: new Date(Date.now() + 3600000),
    })));
    const summary = await runDailyExpiryAndReminderJob(true);
    assert.equal(summary.emailAttempted, 100);
    assert.equal(summary.whatsappAttempted, 50);
    await runDailyExpiryAndReminderJob(true);
    assert.equal(await NotificationModel.countDocuments({ status: 'queued' }), 150);
    const calls = path => providerCalls.filter(call => call.path.endsWith(path)).length;
    const waBefore = calls('/messages'), emailBefore = calls('/emails');
    await Promise.all(Array.from({ length: 4 }, () => drainDeliveries()));
    await drainDeliveries();
    assert.equal(calls('/messages') - waBefore, 1);
    assert.equal(calls('/emails') - emailBefore, 1);
    assert.equal(await NotificationModel.countDocuments({ status: 'queued' }), 148);

    // A free window can close after enqueue. Verify the fallback is durable and unique.
    await ServiceWindowModel.deleteMany({});
    const nextWa = await NotificationModel.findOne({ channel: 'whatsapp', status: 'queued' }).sort({ due_at: 1, _id: 1 });
    await DispatchGateModel.updateOne({ _id: 'whatsapp' }, { next_at: new Date(0) });
    await drainDeliveries();
    assert.equal(calls('/messages') - waBefore, 1);
    assert.equal((await NotificationModel.findById(nextWa._id)).status, 'skipped');
    assert.equal(await NotificationModel.countDocuments({ channel: 'email', member_db_id: nextWa.member_db_id, status: 'queued' }), 1);

    process.env.RESEND_DAILY_LIMIT = '1';
    await DispatchGateModel.updateOne({ _id: 'email' }, { next_at: new Date(0) });
    await drainDeliveries();
    const deferred = await NotificationModel.findOne({ channel: 'email', status: 'queued', error_message: /budget reached/ });
    assert.ok(deferred.due_at > new Date());
    assert.equal(deferred.retry_count, 0);
    assert.equal(calls('/emails') - emailBefore, 1);
    await NotificationModel.updateOne({ _id: deferred._id }, { valid_until: new Date(0) });
    await drainDeliveries();
    assert.equal((await NotificationModel.findById(deferred._id)).status, 'skipped');

    process.env.RESEND_DAILY_LIMIT = '100';
    for (let minute = 0; minute < 100 && await NotificationModel.exists({status: 'queued'}); minute++) {
      // Advance only the persistent dispatch slots. HTTP and database logic run normally.
      await DispatchGateModel.updateMany({ _id: { $in: ['email','whatsapp','resend-api'] } }, { next_at: new Date(0) });
      await drainDeliveries();
    }
    assert.equal(await NotificationModel.countDocuments({status: 'queued'}), 0);
    assert.equal(calls('/emails') - emailBefore, 99);
    assert.equal(calls('/messages') - waBefore, 1);
    const sent = await NotificationModel.find({ member_db_id: { $in: members.map(m => m._id) }, status: 'sent' }).lean();
    assert.equal(new Set(sent.map(n => String(n.member_db_id))).size, 99);

    // The same atomic budget is used by direct sends, jobs and concurrent replicas.
    process.env.RESEND_DAILY_LIMIT = '3';
    process.env.RESEND_MONTHLY_LIMIT = '4';
    process.env.RESEND_PRIORITY_RESERVE = '1';
    const reserve = (day, type = 'expiry_0d') => reserveResendSubmission(type, new Date(day + 'T12:00:00Z'));
    const outcomes = await Promise.all(Array.from({ length: 20 }, () => reserve('2099-01-30')));
    assert.equal(outcomes.filter(result => !result).length, 2);
    assert.equal(await reserve('2099-01-30', 'password_reset'), undefined);
    assert.equal((await reserve('2099-01-30', 'payment_receipt')).deferUntil.toISOString(), '2099-01-31T00:00:00.000Z');
    assert.equal(await reserve('2099-01-31', 'payment_receipt'), undefined);
    assert.equal((await reserve('2099-01-31')).deferUntil.toISOString(), '2099-02-01T00:00:00.000Z');
    assert.equal(await reserve('2099-02-01'), undefined);
  });
  await t.test('provider cooldown covers direct mail and restart replays only idempotent submissions', async () => {
    const { sendEmailMessage } = await import('../server/services/messagingService.ts');
    process.env.RESEND_DAILY_LIMIT = '100';
    process.env.RESEND_MONTHLY_LIMIT = '3000';
    process.env.RESEND_PRIORITY_RESERVE = '0';
    await MessagingUsageModel.deleteMany({});
    await DispatchGateModel.deleteMany({});
    const payload = { type: 'manual_reminder', title: 'Restart test', subject: 'Gym update', bodyText: 'Testing delivery',
      toEmail: 'member@example.test', memberDbId: member.id, dedupeKey: 'recovery-test' };
    await sendEmailMessage(payload);
    rejectEmail = true;
    await drainDeliveries();
    const job = await NotificationModel.findOne({ dedupe_key: payload.dedupeKey });
    assert.equal(job.status, 'queued');
    assert.equal(job.retry_count, 0);
    assert.ok(job.due_at.getTime() >= Date.now() + 115000);
    const before = providerCalls.filter(call => call.path === '/emails').length;
    const direct = await sendEmailMessage({ ...payload, dedupeKey: undefined, type: 'integration_test' });
    assert.equal(direct.status, 'deferred');
    await drainDeliveries();
    assert.equal(providerCalls.filter(call => call.path === '/emails').length, before);
    await DispatchGateModel.deleteMany({});
    const interrupted = { status: 'sending', retry_count: 1, attempted_at: new Date(Date.now() - 310000) };
    await NotificationModel.updateOne({ _id: job._id }, { ...interrupted, delivery_provider: 'resend',
      replay_until: new Date(Date.now() + 3600000) });
    await NotificationModel.create({ ...interrupted, channel: 'whatsapp', type: 'payment_receipt',
      title: 'Interrupted Meta submission', message: 'Test', dedupe_key: 'meta-recovery' });
    const waBefore = providerCalls.filter(call => call.path.endsWith('/messages')).length;
    await drainDeliveries();
    assert.equal((await NotificationModel.findById(job._id)).status, 'sent');
    assert.equal(providerCalls.filter(call => call.path === '/emails').at(-1).key, payload.dedupeKey);
    assert.equal((await NotificationModel.findOne({ dedupe_key: 'meta-recovery' })).status, 'unconfirmed');
    assert.equal(providerCalls.filter(call => call.path.endsWith('/messages')).length, waBefore);
  });
  await t.test('queued reminders from before the upgrade respect a prior delivery on the other channel', async () => {
    const { sendEmailMessage } = await import('../server/services/messagingService.ts');
    const subscription = await SubscriptionModel.findOne({is_current: true});
    const recipient = await MemberModel.findById(subscription.member_db_id);
    const suffix = 'expiry_0d:' + subscription._id + ':' + subscription.expiry_date;
    await NotificationModel.deleteMany({ dedupe_key: { $in: ['email:' + suffix, 'whatsapp:' + suffix] } });
    await NotificationModel.create({ channel: 'whatsapp', type: 'expiry_0d', title: 'Previous reminder',
      message: 'Test', status: 'delivered', dedupe_key: 'whatsapp:' + suffix });
    await sendEmailMessage({ type: 'expiry_0d', memberDbId: String(recipient._id), subscriptionId: String(subscription._id),
      toEmail: recipient.email, subject: 'Expiry', bodyText: 'Gym expiry', title: 'Expiry', dedupeKey: 'email:' + suffix });
    await DispatchGateModel.updateOne({ _id: 'email' }, { next_at: new Date(0) });
    const before = providerCalls.length;
    await drainDeliveries();
    assert.equal((await NotificationModel.findOne({dedupe_key: 'email:' + suffix})).status, 'skipped');
    assert.equal(providerCalls.length, before);
  });

  await t.test('150 opted-in members get both paced seven-day reminders within provider quotas', async t => {
    const { runDailyExpiryAndReminderJob } = await import('../server/services/schedulerService.ts');
    const { queueOverview } = await import('../server/services/deliveryPolicy.ts');
    const { addDuration } = await import('../server/utils/time.ts');
    const prior = process.env.WHATSAPP_ALLOW_PAID_TEMPLATES;
    const priorDaily = process.env.RESEND_DAILY_LIMIT;
    const priorMonthly = process.env.RESEND_MONTHLY_LIMIT;
    process.env.WHATSAPP_ALLOW_PAID_TEMPLATES = 'true';
    process.env.RESEND_DAILY_LIMIT = '100';
    process.env.RESEND_MONTHLY_LIMIT = '3000';
    t.after(() => {
      if (prior === undefined) delete process.env.WHATSAPP_ALLOW_PAID_TEMPLATES;
      else process.env.WHATSAPP_ALLOW_PAID_TEMPLATES = prior;
      if (priorDaily === undefined) delete process.env.RESEND_DAILY_LIMIT;
      else process.env.RESEND_DAILY_LIMIT = priorDaily;
      if (priorMonthly === undefined) delete process.env.RESEND_MONTHLY_LIMIT;
      else process.env.RESEND_MONTHLY_LIMIT = priorMonthly;
    });
    await NotificationModel.deleteMany({ status: 'queued' });
    await DispatchGateModel.deleteMany({});
    await MessagingUsageModel.deleteMany({});
    await SubscriptionModel.updateMany({}, { is_current: false });
    const today = getTodayIST();
    const expiry = addDuration(today, 7, 'days');
    const members = await MemberModel.insertMany(Array.from({ length: 150 }, (_, i) => ({
      member_id: 'WEEK-' + i, full_name: 'Member ' + i, mobile: String(7000000000 + i),
      email: 'week-' + i + '@example.test', registration_date: today, whatsapp_opt_in: true,
    })));
    await SubscriptionModel.insertMany(members.map(m => ({ member_db_id: m._id, plan_name: 'Gym',
      start_date: today, expiry_date: expiry, total_fee: 100 })));
    const summary = await runDailyExpiryAndReminderJob(true);
    assert.equal(summary.whatsappAttempted, 150);
    assert.equal(summary.emailAttempted, 150);
    assert.equal((await runDailyExpiryAndReminderJob(true)).whatsappAttempted, 0);
    assert.equal(await NotificationModel.countDocuments({ type: 'expiry_7d', channel: 'email', status: 'queued' }), 150);
    assert.equal(await NotificationModel.countDocuments({ type: 'expiry_7d', channel: 'whatsapp', status: 'queued' }), 150);

    const before = providerCalls.length;
    for (let minute = 0; minute < 150; minute++) {
      await DispatchGateModel.updateMany({ _id: { $in: ['email', 'whatsapp', 'resend-api'] } }, { next_at: new Date(0) });
      await drainDeliveries();
    }
    const calls = providerCalls.slice(before).filter(c => c.path.endsWith('/messages'));
    assert.equal(calls.length, 150);
    assert.deepEqual(new Set(calls.map(c => c.body.to)), new Set(members.map(m => '91' + m.mobile)));
    assert.ok(calls.every(c => c.body.type === 'template' && c.body.template.components[0].parameters[2].text === '7'));
    assert.equal(providerCalls.slice(before).filter(c => c.path === '/emails').length, 100);
    assert.equal(await NotificationModel.countDocuments({ type: 'expiry_7d', channel: 'email', status: 'queued' }), 50);
    assert.equal(await NotificationModel.countDocuments({ type: 'expiry_7d', channel: 'whatsapp', status: 'sent' }), 150);

    const delayedEmail = await NotificationModel.findOne({ type: 'expiry_7d', channel: 'email', status: 'queued' }).select('+payload');
    const lateExpiry = addDuration(today, 6, 'days');
    await SubscriptionModel.updateOne({ _id: delayedEmail.subscription_id }, { $set: { expiry_date: lateExpiry } });
    await NotificationModel.updateOne({ _id: delayedEmail._id }, { $set: {
      'payload.dedupeKey': 'scheduled:email:expiry_7d:' + delayedEmail.subscription_id + ':' + lateExpiry,
      valid_until: new Date(Date.now() + 3600000),
      due_at: new Date(0),
    } });
    await NotificationModel.updateMany({ type: 'expiry_7d', channel: 'email', status: 'queued' }, { $set: { due_at: new Date(0) } });
    const usageId = 'resend:' + new Date().toISOString().slice(0, 7);
    const yesterdayUtc = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
    await MessagingUsageModel.updateOne({ _id: usageId }, { $set: { day: yesterdayUtc, daily: 100 } });
    for (let minute = 0; minute < 50; minute++) {
      await DispatchGateModel.updateMany({ _id: { $in: ['email', 'resend-api'] } }, { next_at: new Date(0) });
      await drainDeliveries();
    }
    assert.equal(await NotificationModel.countDocuments({ type: 'expiry_7d', channel: 'email', status: 'queued' }), 0);
    assert.equal(await NotificationModel.countDocuments({ type: 'expiry_7d', channel: 'email', status: 'sent' }), 150);
    assert.equal((await queueOverview()).resend.daily, 50);
    assert.equal((await queueOverview()).resend.monthly, 150);
    assert.equal(await NotificationModel.countDocuments({ type: 'expiry_7d', channel: 'whatsapp', status: 'sent' }), 150);
  });

  await t.test('imports queue WhatsApp welcomes and expired members can be reminded again by an owner', async () => {
    const ExcelJS = (await import('exceljs')).default;
    const { addDuration } = await import('../server/utils/time.ts');
    const { parseAndImportMembersExcel } = await import('../server/services/importService.ts');
    const { runDailyExpiryAndReminderJob } = await import('../server/services/schedulerService.ts');
    await SubscriptionModel.updateMany({}, { is_current: false });
    await NotificationModel.deleteMany({ status: 'queued' });
    await DispatchGateModel.deleteMany({});
    category = 'UTILITY';
    await NotificationTemplateModel.updateOne({ template_key: 'welcome', channel: 'whatsapp' },
      { $set: { meta_template_name: 'titanx_welcome' } });
    await NotificationTemplateModel.updateOne({ template_key: 'expired_1d', channel: 'whatsapp' },
      { $set: { meta_template_name: 'titanx_expired_yesterday' } });
    await NotificationTemplateModel.updateOne({ template_key: 'expired_renewal', channel: 'whatsapp' },
      { $set: { meta_template_name: 'titanx_expired_renewal' } });

    const today = getTodayIST();
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Members Import');
    sheet.addRow(['full_name', 'mobile', 'email', 'plan_name', 'start_date', 'expiry_date', 'total_fee', 'amount_paid']);
    sheet.addRow(['Imported Yesterday', '7111111111', 'yesterday@example.test', 'Monthly', today, addDuration(today, -1, 'days'), 100, 100]);
    sheet.addRow(['Imported Last Month', '7222222222', 'lastmonth@example.test', 'Monthly', today, addDuration(today, -30, 'days'), 100, 100]);
    const imported = await parseAndImportMembersExcel(Buffer.from(await workbook.xlsx.writeBuffer()), 'owner@example.test');
    assert.equal(imported.importedCount, 2);
    assert.equal(await MemberModel.countDocuments({ mobile: { $in: ['7111111111', '7222222222'] }, whatsapp_opt_in: true }), 2);
    assert.equal(await NotificationModel.countDocuments({ type: 'welcome', channel: 'whatsapp', status: 'queued' }), 2);

    const daily = await runDailyExpiryAndReminderJob(true);
    assert.equal(daily.whatsappAttempted, 1);
    assert.equal(daily.emailAttempted, 1);
    assert.equal(await NotificationModel.countDocuments({ type: 'expired_1d', channel: 'whatsapp', status: 'queued' }), 1);
    assert.equal(await NotificationModel.countDocuments({ type: 'expired_1d', channel: 'email', status: 'queued' }), 1);

    const login = await api('auth/login', { email: 'owner@example.test', password: 'testing-12345' });
    assert.equal(login.status, 200);
    token = login.body.token;
    const before = providerCalls.length;
    const manual = await api('admin/reminders/expired', {});
    assert.equal(manual.status, 202);
    assert.equal(manual.body.scanned, 2);
    assert.equal(manual.body.whatsappQueued, 2);
    assert.equal(manual.body.emailQueued, 2);
    const duplicate = await api('admin/reminders/expired', {});
    assert.equal(duplicate.body.whatsappQueued, 0);
    assert.equal(duplicate.body.emailQueued, 0);

    for (let attempt = 0; attempt < 2; attempt++) {
      await DispatchGateModel.updateMany({ _id: { $in: ['email', 'whatsapp', 'resend-api'] } }, { next_at: new Date(0) });
      await drainDeliveries();
    }
    category = 'MARKETING';
    for (let attempt = 0; attempt < 4; attempt++) {
      await DispatchGateModel.updateMany({ _id: { $in: ['email', 'whatsapp', 'resend-api'] } }, { next_at: new Date(0) });
      await drainDeliveries();
    }
    const sends = providerCalls.slice(before);
    const whatsappSends = sends.filter(call => call.path.endsWith('/messages'));
    assert.equal(whatsappSends.length, 5);
    assert.equal(whatsappSends.filter(call => call.body.template.name === 'titanx_welcome').length, 2);
    assert.equal(whatsappSends.filter(call => call.body.template.name === 'titanx_expired_yesterday').length, 1);
    assert.equal(whatsappSends.filter(call => call.body.template.name === 'titanx_expired_renewal').length, 2);
    assert.equal(sends.filter(call => call.path === '/emails').length, 5);
  });
});
