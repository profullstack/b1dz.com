export type AlertChannel = 'email' | 'sms';

export function availableAlertChannels(): AlertChannel[] {
  const channels: AlertChannel[] = [];
  if (process.env.ASTRA_RESEND_API_KEY) channels.push('email');
  if (process.env.ASTRA_SMS_READY === '1' && process.env.SMS_ENABLED === '1'
    && process.env.TELNYX_API_KEY && process.env.TELNYX_FROM_NUMBER && process.env.TELNYX_PUBLIC_KEY) channels.push('sms');
  return channels;
}

export async function sendAstraAlert(
  channel: AlertChannel, to: string, subject: string, text: string, idempotencyKey: string,
) {
  if (!availableAlertChannels().includes(channel)) throw new Error('Alert channel unavailable');
  const email = channel === 'email';
  const response = await fetch(email ? 'https://api.resend.com/emails' : 'https://api.telnyx.com/v2/messages', {
    method: 'POST',
    signal: AbortSignal.timeout(10_000),
    headers: {
      Authorization: `Bearer ${email ? process.env.ASTRA_RESEND_API_KEY : process.env.TELNYX_API_KEY}`,
      'Content-Type': 'application/json',
      'Idempotency-Key': idempotencyKey,
    },
    body: JSON.stringify(email
      ? { from: 'b1dz <noreply@b1dz.com>', to: [to], subject, text }
      : { from: process.env.TELNYX_FROM_NUMBER, to, text }),
  });
  if (!response.ok) throw new Error(`Alert provider returned HTTP ${response.status}`);
}
