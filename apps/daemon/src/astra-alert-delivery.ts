import type { SupabaseClient } from '@supabase/supabase-js';
import { availableAlertChannels, sendAstraAlert, type AlertChannel } from '@b1dz/core/astra-alert-delivery';

interface ClaimedAlert {
  account_id: string;
  day: string;
  medium: AlertChannel;
  destination: string;
  event_id: string;
  title: string;
  body: string;
}

export async function deliverAstraAlerts(db: SupabaseClient) {
  const media = availableAlertChannels();
  if (!media.length) return;
  const { data, error } = await db.rpc('claim_astra_alert_deliveries', { media });
  if (error) throw new Error(`Claim Astra notifications: ${error.message}`);

  for (const alert of (data ?? []) as ClaimedAlert[]) {
    try {
      const active = await db.from('astra_contacts').select('user_id').eq('user_id', alert.account_id)
        .eq('channel', alert.medium).eq('address', alert.destination).not('notify_since', 'is', null).maybeSingle();
      if (active.error) throw active.error;
      if (!active.data) continue;
      const link = 'https://b1dz.com/astra-trading?view=paper';
      const text = alert.medium === 'sms' ? `b1dz: ${alert.title}. ${link} Reply STOP to opt out.`
        : `${alert.body}\n\nOpen the paper desk: ${link}\nManage email and text alerts: https://b1dz.com/astra-trading?view=paper#alerts`;
      await sendAstraAlert(alert.medium, alert.destination, alert.title, text, `astra-alert-${alert.event_id}`);
      const saved = await db.from('astra_alert_deliveries').update({ sent_at: new Date().toISOString() })
        .eq('user_id', alert.account_id).eq('local_day', alert.day);
      if (saved.error) throw saved.error;
    } catch (error) {
      console.warn(`[astra-alerts] ${alert.medium} delivery failed: ${(error as Error).message}`);
    }
  }
}
