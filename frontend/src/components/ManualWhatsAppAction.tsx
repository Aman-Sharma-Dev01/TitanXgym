import React, { useEffect, useRef, useState } from 'react';
import { Check, Copy, MessageCircle, Send, X } from 'lucide-react';
import { apiFetch } from '../lib/api';
import {
  buildClickToChatUrl,
  loadManualWhatsAppConfig,
  normalizeClickToChatPhone,
  renderManualWhatsAppMessage,
  type ManualWhatsAppConfig,
  type ManualWhatsAppContext,
  type ManualWhatsAppMessageType,
  type ManualWhatsAppRecipient,
} from '../lib/manualWhatsApp';

interface ManualWhatsAppActivity {
  id: string;
  status: 'whatsapp_opened' | 'manually_confirmed_sent';
}

interface ManualWhatsAppActionProps {
  recipient: ManualWhatsAppRecipient;
  context?: ManualWhatsAppContext;
  defaultTemplate?: ManualWhatsAppMessageType;
  isExpiredMember?: boolean;
  compact?: boolean;
  onActivityChanged?: () => void;
}

export const ManualWhatsAppAction: React.FC<ManualWhatsAppActionProps> = ({
  recipient,
  context = {},
  defaultTemplate = 'custom',
  isExpiredMember = false,
  compact = true,
  onActivityChanged,
}) => {
  const [config, setConfig] = useState<ManualWhatsAppConfig | null>(null);
  const [configError, setConfigError] = useState('');
  const [open, setOpen] = useState(false);
  const [templateKey, setTemplateKey] = useState<ManualWhatsAppMessageType>(defaultTemplate);
  const [message, setMessage] = useState('');
  const [activity, setActivity] = useState<ManualWhatsAppActivity | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const openingRef = useRef(false);
  const phone = normalizeClickToChatPhone(recipient.mobile);

  useEffect(() => {
    let active = true;
    loadManualWhatsAppConfig()
      .then((value) => { if (active) setConfig(value); })
      .catch((error: unknown) => {
        if (active) setConfigError(error instanceof Error ? error.message : 'Unable to load WhatsApp settings.');
      });
    return () => { active = false; };
  }, []);

  const disabledReason = configError
    ? 'WhatsApp settings could not be loaded.'
    : !config
      ? 'Loading WhatsApp settings…'
      : config.mode === 'disabled'
        ? 'WhatsApp messaging is disabled.'
        : !recipient.whatsapp_opt_in
          ? 'Member has not opted in to WhatsApp messages.'
          : !phone
            ? 'A valid mobile number is unavailable.'
            : '';

  const renderTemplate = (key: ManualWhatsAppMessageType, currentConfig = config) => {
    if (!currentConfig) return '';
    const template = currentConfig.templates.find((item) => item.key === key);
    return template
      ? renderManualWhatsAppMessage(template.body, recipient, context, currentConfig.branding)
      : '';
  };

  const availableTemplates = config?.templates.filter((template) =>
    template.key !== 'expired_renewal' || isExpiredMember,
  ) || [];

  const openComposer = () => {
    if (disabledReason || !config) return;
    const initialTemplate = defaultTemplate === 'expired_renewal' && !isExpiredMember
      ? 'custom'
      : defaultTemplate;
    setTemplateKey(initialTemplate);
    setMessage(renderTemplate(initialTemplate));
    setActivity(null);
    setNotice('');
    setOpen(true);
  };

  const changeTemplate = (key: ManualWhatsAppMessageType) => {
    setTemplateKey(key);
    setMessage(renderTemplate(key));
    setNotice('');
  };

  const copyMessage = async () => {
    try {
      await navigator.clipboard.writeText(message);
      setNotice('Message copied.');
    } catch {
      setNotice('Clipboard access failed. Select and copy the message manually.');
    }
  };

  const openWhatsApp = async () => {
    if (openingRef.current || busy || !config || !phone || disabledReason) return;
    const url = buildClickToChatUrl(phone, message);
    if (!url) {
      setNotice('Enter a message and a valid phone number first.');
      return;
    }

    openingRef.current = true;
    setBusy(true);
    window.open(url, '_blank', 'noopener,noreferrer');
    try {
      const result = await apiFetch<{ activity: ManualWhatsAppActivity }>('/api/admin/manual-whatsapp/history', {
        method: 'POST',
        body: JSON.stringify({
          member_db_id: recipient.member_db_id,
          message_type: templateKey,
          message_body: message,
          phone_number: phone,
          subscription_id: context.subscription_id || null,
          payment_id: context.payment_id || null,
        }),
      });
      setActivity(result.activity);
      setNotice('WhatsApp opened. The message has not been marked as sent.');
      onActivityChanged?.();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Unable to record the WhatsApp activity.');
    } finally {
      openingRef.current = false;
      setBusy(false);
    }
  };

  const confirmSent = async () => {
    if (!activity || busy || activity.status !== 'whatsapp_opened') return;
    setBusy(true);
    try {
      await apiFetch(`/api/admin/manual-whatsapp/history/${activity.id}/confirm`, { method: 'POST' });
      setActivity({ ...activity, status: 'manually_confirmed_sent' });
      setNotice('Marked as manually confirmed sent.');
      onActivityChanged?.();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Unable to update the activity.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={openComposer}
        disabled={Boolean(disabledReason)}
        title={disabledReason || 'Prepare a WhatsApp message'}
        aria-label={`WhatsApp message to ${recipient.full_name}`}
        className={`inline-flex items-center justify-center gap-1.5 rounded border border-emerald-500/35 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20 disabled:cursor-not-allowed disabled:opacity-40 ${
          compact ? 'p-1.5' : 'px-3 py-2 text-xs font-semibold'
        }`}
      >
        <MessageCircle className="h-3.5 w-3.5" />
        {!compact && 'WhatsApp'}
      </button>

      {open && config && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center overflow-y-auto bg-black/80 p-3 sm:p-5">
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="manual-whatsapp-title"
            className="my-auto w-full max-w-xl rounded-lg border border-white/15 bg-[#151515] p-4 shadow-2xl sm:p-6"
          >
            <header className="flex items-start justify-between gap-3 border-b border-white/10 pb-3">
              <div>
                <h2 id="manual-whatsapp-title" className="font-display text-lg font-bold uppercase text-white">
                  WhatsApp Message
                </h2>
                <p className="mt-1 text-xs text-[#A0A0A0]">
                  {recipient.full_name} · +{phone || 'Invalid number'}
                </p>
              </div>
              <button type="button" onClick={() => setOpen(false)} aria-label="Close message dialog" className="text-[#A0A0A0] hover:text-white">
                <X className="h-5 w-5" />
              </button>
            </header>

            <div className="mt-4 space-y-3">
              <label className="block text-xs font-medium text-[#A0A0A0]" htmlFor="manual-whatsapp-template">
                Message template
              </label>
              <select
                id="manual-whatsapp-template"
                value={templateKey}
                onChange={(event) => changeTemplate(event.target.value as ManualWhatsAppMessageType)}
                className="w-full rounded-md border border-white/10 bg-[#080808] px-3 py-2.5 text-sm text-white focus:border-emerald-500 focus:outline-none"
              >
                {availableTemplates.map((template) => (
                  <option key={template.key} value={template.key}>{template.name}</option>
                ))}
              </select>

              <label className="block text-xs font-medium text-[#A0A0A0]" htmlFor="manual-whatsapp-message">
                Preview and edit message
              </label>
              <textarea
                id="manual-whatsapp-message"
                value={message}
                onChange={(event) => setMessage(event.target.value)}
                maxLength={4096}
                rows={9}
                className="w-full resize-y rounded-md border border-white/10 bg-[#080808] px-3 py-2.5 text-sm leading-relaxed text-white focus:border-emerald-500 focus:outline-none"
              />
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#A0A0A0]">
                <span>{message.length}/4096 characters · WhatsApp will not send until you press Send there.</span>
                {notice && <span role="status" className="text-emerald-300">{notice}</span>}
              </div>

              <div className="flex flex-col-reverse gap-2 border-t border-white/10 pt-4 sm:flex-row sm:justify-between">
                <button
                  type="button"
                  onClick={copyMessage}
                  disabled={!message.trim() || busy}
                  className="inline-flex items-center justify-center gap-2 rounded-md border border-white/15 px-4 py-2.5 text-xs font-semibold text-white hover:border-white/35 disabled:opacity-40"
                >
                  <Copy className="h-3.5 w-3.5" />
                  Copy Message
                </button>
                <div className="flex flex-col-reverse gap-2 sm:flex-row">
                  {activity?.status === 'whatsapp_opened' && (
                    <button
                      type="button"
                      onClick={confirmSent}
                      disabled={busy}
                      className="inline-flex items-center justify-center gap-2 rounded-md border border-emerald-500/35 px-4 py-2.5 text-xs font-semibold text-emerald-300 hover:bg-emerald-500/10 disabled:opacity-50"
                    >
                      <Check className="h-3.5 w-3.5" />
                      Mark as Sent
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={openWhatsApp}
                    disabled={!message.trim() || busy || !phone}
                    className="inline-flex items-center justify-center gap-2 rounded-md bg-emerald-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <Send className="h-3.5 w-3.5" />
                    {busy ? 'Opening…' : 'Open WhatsApp'}
                  </button>
                </div>
              </div>
            </div>
          </section>
        </div>
      )}
    </>
  );
};
