export function normalizeClickToChatPhone(value: string): string | null {
  const input = value.trim().replace(/[\s().-]/g, '');
  if (!input || !/^\+?\d+$/.test(input)) return null;

  const explicitInternational = input.startsWith('+') || input.startsWith('00');
  let digits = input.startsWith('+') ? input.slice(1) : input;
  if (digits.startsWith('00')) digits = digits.slice(2);
  if (digits.length === 10) {
    if (!/^[6-9]\d{9}$/.test(digits)) return null;
    digits = `91${digits}`;
  }
  else if (digits.length === 11 && /^0[6-9]\d{9}$/.test(digits)) digits = `91${digits.slice(1)}`;
  else if (digits.length === 12 && digits.startsWith('91') && !/^91[6-9]\d{9}$/.test(digits)) return null;
  else if (!explicitInternational && digits.length < 11) return null;

  return /^[1-9]\d{7,14}$/.test(digits) ? digits : null;
}

export function buildClickToChatUrl(phone: string, message: string): string | null {
  const normalizedPhone = normalizeClickToChatPhone(phone);
  if (!normalizedPhone || !message.trim()) return null;
  return `https://wa.me/${normalizedPhone}?text=${encodeURIComponent(message)}`;
}
