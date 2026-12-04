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
  const { NotificationModel, MemberModel, PaymentModel, BroadcastModel } = await import('../server/models/index.ts');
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
  const contacts = new Set();
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(input);
    if (url.origin === base) return realFetch(input, options);
    assert.ok(['api.resend.com','graph.facebook.com'].includes(url.hostname), 'Unexpected network destination');
    const body = options.body ? JSON.parse(options.body) : {};
    providerCalls.push({ path: url.pathname, body });
    if (url.pathname.endsWith('/message_templates')) return Response.json({ data: [{ name: url.searchParams.get('name'), language: 'en', status: 'APPROVED', category }] });
    if (url.pathname.endsWith('/messages')) {
      assert.equal(body.type, 'template');
      if (rejectPayment) { rejectPayment = false; return Response.json({ error: { message: 'Rate limited' } }, { status: 429 }); }
      return Response.json({ messages: [{ id: 'wamid.' + providerCalls.length }] });
    }
    if (url.pathname === '/emails') return Response.json({ id: 'email-' + providerCalls.length });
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
  await t.test('utility-only dispatch, backoff, authenticated delivery receipts', async () => {
    await drainDeliveries();
    const waiting = await NotificationModel.findOne({channel:'whatsapp',status:'queued'});
    assert.ok(waiting); assert.ok(waiting.due_at > new Date());
    await NotificationModel.updateOne({_id:waiting._id},{due_at:new Date(0)});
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
    await drainDeliveries();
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
    assert.equal(importedMember.whatsapp_opt_in,false);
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
});
