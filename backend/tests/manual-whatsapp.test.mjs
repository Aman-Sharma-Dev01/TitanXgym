import test from 'node:test';
import assert from 'node:assert/strict';
import {
  interpolateManualWhatsAppTemplate,
  normalizeWhatsAppMessagingMode,
  normalizeWhatsAppPhone,
} from '../server/services/whatsappMode.ts';
import {
  buildClickToChatUrl,
  normalizeClickToChatPhone,
} from '../../frontend/src/lib/manualWhatsAppUrl.ts';
import { manualWhatsAppTemplateDefaults } from '../server/services/manualWhatsAppDefaults.ts';

test('manual click-to-chat phone normalization validates Indian and international numbers', () => {
  assert.equal(normalizeWhatsAppPhone('98765 43210'), '919876543210');
  assert.equal(normalizeWhatsAppPhone('09876543210'), '919876543210');
  assert.equal(normalizeWhatsAppPhone('+91 98765-43210'), '919876543210');
  assert.equal(normalizeWhatsAppPhone('+44 20 7946 0958'), '442079460958');
  assert.equal(normalizeWhatsAppPhone('1234567890'), null);
  assert.equal(normalizeWhatsAppPhone('+91 12345 67890'), null);
  assert.equal(normalizeWhatsAppPhone('12345'), null);
  assert.equal(normalizeWhatsAppPhone('abcdefghij'), null);
});

test('manual message interpolation removes lines with unavailable data', () => {
  const message = interpolateManualWhatsAppTemplate(
    'Hello {{member_name}},\nPlan: {{plan_name}}\nAmount: {{payment_amount}}\n{{gym_name}}',
    { member_name: 'Aman', gym_name: 'TITAN X', plan_name: '', payment_amount: undefined },
  );
  assert.equal(message, 'Hello Aman,\nTITAN X');
  assert.equal(message.includes('undefined'), false);
});

test('expired renewal template includes the supplied member, plan, expiry date, and contact', () => {
  const template = manualWhatsAppTemplateDefaults.find((item) => item.key === 'expired_renewal');
  assert.ok(template);
  const message = interpolateManualWhatsAppTemplate(template.body, {
    member_name: 'Aman',
    plan_name: 'Monthly',
    gym_name: 'TITAN X',
    expiry_date: '2026-12-01',
    gym_contact: '+91 9217258251',
  });
  assert.match(message, /Hi Aman!/);
  assert.match(message, /Monthly membership at \*TITAN X\* expired on \*2026-12-01\*/);
  assert.match(message, /contact us at \+91 9217258251/);
  assert.match(message, /\*Stay Strong\. Stay Consistent\.\*/);
});

test('unknown or missing WhatsApp mode defaults to manual', () => {
  assert.equal(normalizeWhatsAppMessagingMode(undefined), 'manual');
  assert.equal(normalizeWhatsAppMessagingMode('legacy'), 'manual');
  assert.equal(normalizeWhatsAppMessagingMode('automatic'), 'automatic');
  assert.equal(normalizeWhatsAppMessagingMode('disabled'), 'disabled');
});

test('click-to-chat uses validated international phone numbers and encodes the complete message', () => {
  assert.equal(normalizeClickToChatPhone('98765 43210'), '919876543210');
  assert.equal(normalizeClickToChatPhone('+44 20 7946 0958'), '442079460958');
  assert.equal(normalizeClickToChatPhone('1234567890'), null);

  const message = 'Hello, Aman & welcome!\nTITAN X';
  const url = new URL(buildClickToChatUrl('98765 43210', message));
  assert.equal(url.origin, 'https://wa.me');
  assert.equal(url.pathname, '/919876543210');
  assert.equal(url.searchParams.get('text'), message);
});

