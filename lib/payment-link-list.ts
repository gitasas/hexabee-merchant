/** A merchant's payment links, newest first, from the backend that owns them. */
export type PaymentLinkRow = {
  short_id: string; checkout_url: string; amount_minor: number | null; currency: string; reference: string | null;
  status: string; used_count: number; max_uses: number | null; allow_quantity?: boolean; ask_buyer?: boolean;
  event_starts_at?: string | null; event_venue?: string | null;
};

export async function listPaymentLinks(merchantId: string): Promise<PaymentLinkRow[]> {
  const base = (process.env.ADMIN_API_BASE_URL || '').replace(/\/$/, '');
  const res = await fetch(`${base}/api/admin/payment-links`, {
    headers: { 'X-Admin-Token': process.env.HEXABEE_ADMIN_API_TOKEN || '', 'X-Merchant-Id': merchantId },
    cache: 'no-store',
  });
  const data = await res.json().catch(() => null);
  // A failed read must not look like "no links".
  if (!res.ok || !Array.isArray(data)) throw new Error(`payment links unreadable: ${res.status}`);
  return data;
}
