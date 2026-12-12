export const manualWhatsAppTemplateDefaults = [
  {
    key: 'welcome',
    name: 'New member welcome',
    body: 'Hello {{member_name}}, welcome to {{gym_name}}! Your {{plan_name}} membership is active until {{expiry_date}}. We look forward to supporting your fitness journey.\n\n{{gym_tagline}}\n{{gym_contact}}',
  },
  {
    key: 'expiry_soon',
    name: 'Upcoming membership expiry',
    body: 'Hello {{member_name}}, your {{plan_name}} membership at {{gym_name}} expires on {{expiry_date}} ({{days_remaining}} days remaining). Please contact us if you would like to renew.\n\n{{gym_contact}}',
  },
  {
    key: 'expired',
    name: 'Membership expired',
    body: 'Hello {{member_name}}, your {{plan_name}} membership at {{gym_name}} ended on {{expiry_date}}. We would be happy to help you renew when you are ready.\n\n{{gym_contact}}',
  },
  {
    key: 'expired_renewal',
    name: 'Expired membership renewal',
    body: "Hi {{member_name}}! 👋\n\nYour {{plan_name}} membership at *{{gym_name}}* expired on *{{expiry_date}}*.\n\nDon't let a break slow down your fitness journey! Renew your membership and get back to working towards your goals. 💪\n\nFor renewal assistance, simply visit our front desk or contact us at {{gym_contact}}.\n\nWe look forward to seeing you back in the gym!\n\n*Stay Strong. Stay Consistent.*\nTeam {{gym_name}}",
  },
  {
    key: 'renewal_confirmation',
    name: 'Membership renewal confirmation',
    body: 'Hello {{member_name}}, your {{plan_name}} membership at {{gym_name}} has been renewed. Your renewal starts on {{renewal_date}} and is valid until {{expiry_date}}. Amount received: {{payment_amount}}.\n\nThank you,\n{{gym_name}} · {{gym_contact}}',
  },
  {
    key: 'payment_confirmation',
    name: 'Payment confirmation',
    body: 'Hello {{member_name}}, we have received your payment of {{payment_amount}} for your {{plan_name}} membership at {{gym_name}} on {{payment_date}}. Thank you!\n\n{{gym_contact}}',
  },
  {
    key: 'pending_payment',
    name: 'Pending payment reminder',
    body: 'Hello {{member_name}}, a balance of {{pending_amount}} is pending for your {{plan_name}} membership at {{gym_name}}. Please contact us if you have already made this payment.\n\n{{gym_contact}}',
  },
  {
    key: 'custom',
    name: 'Custom message',
    body: 'Hello {{member_name}},\n\n',
  },
] as const;
