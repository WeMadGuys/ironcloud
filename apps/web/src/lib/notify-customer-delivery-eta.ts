import type { SupabaseClient } from '@supabase/supabase-js';

const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send';

type AdminClient = SupabaseClient<any>;

export const DELIVERY_ETA_TITLE = 'Your delivery will be in 5 mins';
export const DELIVERY_ETA_BODY = 'Please keep enough wallet balance.';

/**
 * Push the assigned customer a short delivery-arrival notice.
 * Returns false when the customer has no device token.
 */
export async function notifyCustomerDeliveryEta(
  admin: AdminClient,
  params: { customerId: string; orderId: string },
): Promise<{ sent: boolean }> {
  const { data: tokenRows, error: tokenError } = await admin
    .from('push_tokens')
    .select('expo_push_token')
    .eq('user_id', params.customerId);

  if (tokenError) {
    throw new Error(tokenError.message);
  }

  const tokens = (tokenRows ?? [])
    .map((row: { expo_push_token: string | null }) => row.expo_push_token?.trim())
    .filter((token): token is string => Boolean(token));

  if (tokens.length === 0) return { sent: false };

  const messages = tokens.map((token) => ({
    to: token,
    sound: 'default',
    title: DELIVERY_ETA_TITLE,
    body: DELIVERY_ETA_BODY,
    channelId: 'default',
    data: { path: `/orders/${params.orderId}`, orderId: params.orderId },
  }));

  const res = await fetch(EXPO_PUSH_URL, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Accept-Encoding': 'gzip, deflate',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(messages),
  });

  const payload = (await res.json().catch(() => null)) as {
    data?: { status?: string; message?: string }[];
  } | null;

  if (!res.ok) {
    throw new Error('The notification service rejected the message.');
  }

  const tickets = payload?.data ?? [];
  const delivered = tickets.some((ticket) => ticket.status === 'ok');
  if (tickets.length > 0 && !delivered) {
    throw new Error(tickets[0]?.message || 'The notification could not be delivered.');
  }

  return { sent: true };
}
