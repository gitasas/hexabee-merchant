import { NextRequest, NextResponse } from 'next/server';
import { leadPayment } from '@/lib/payer-lead';
import { EMAIL_RE, LEAD_TEXT } from '@/lib/mask-email';

/**
 * A payer asks HexaBee to write to them, from the receipt page (2026-12-29).
 * Public, so: only for a payment that is paid, one per payment (the backend's
 * unique index), and the only mailbox it can ever write to is ours.
 */
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const paymentId = String(body?.payment_id ?? '');
  const typed = String(body?.email ?? '').trim();
  const lang = body?.lang === 'lt' ? 'lt' : 'en';
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(paymentId)) {
    return NextResponse.json({ error: 'not_found' }, { status: 404 });
  }
  if (typed && (!EMAIL_RE.test(typed) || typed.length > 320)) {
    return NextResponse.json({ error: 'email' }, { status: 400 });
  }
  const base = (process.env.ADMIN_API_BASE_URL || '').replace(/\/$/, '');
  try {
    const p = await leadPayment(paymentId);
    if (!p || p.status !== 'paid') return NextResponse.json({ error: 'not_found' }, { status: 404 });
    const email = typed || p.email;
    if (!email) return NextResponse.json({ error: 'email' }, { status: 400 });
    const text = LEAD_TEXT[lang];
    const res = await fetch(`${base}/api/plugin/payer-lead`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Internal-Token': process.env.INTERNAL_SERVICE_TOKEN || '' },
      body: JSON.stringify({
        payment_id: paymentId, email, merchant_slug: p.slug, merchant_name: p.business_name,
        consent_text: `${text.title} ${text.body} [${text.button}]`,
      }),
      signal: AbortSignal.timeout(25000),
    });
    if (!res.ok) {
      console.error('[payer-lead] backend refused', res.status);
      return NextResponse.json({ error: 'failed' }, { status: res.status === 400 ? 400 : 502 });
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error('[payer-lead] failed', String(err));
    return NextResponse.json({ error: 'failed' }, { status: 502 });
  }
}
