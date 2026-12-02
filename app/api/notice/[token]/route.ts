import { NextRequest, NextResponse } from 'next/server';
import { queryOne } from '@/lib/db';
import { montonioFee, visibleMethods } from '@/app/pay/methods';
import { describeInvoice, findNotice, openNoticeInvoices } from '@/lib/notice';

/**
 * A payment notice as its payer sees it: who it is from, and the invoices
 * still open on it. Public, like `?r=` - the token is random and unguessable,
 * which is more than an invoice number is.
 *
 * Only open rows are returned, so an invoice paid since the letter went out
 * simply is not offered again. The fee comes from the same `montonioFee` the
 * other checkout surfaces use, and `/api/payment/montonio` charges what this
 * says: one fee per payment, however many invoices are ticked.
 */
type MerchantRow = {
  business_name: string | null;
  slug: string;
  enabled_methods: string[] | null;
  fee_mode: string | null;
  payment_rail: string | null;
  montonio_configured: boolean;
};

export async function GET(_req: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  try {
    const notice = await findNotice(token);
    if (!notice) return NextResponse.json({ error: 'Not found' }, { status: 404 });
    const merchant = await queryOne<MerchantRow>(
      `SELECT business_name, slug, enabled_methods, fee_mode, payment_rail,
              ((montonio_access_key IS NOT NULL AND montonio_secret_key IS NOT NULL) OR montonio_sandbox IS TRUE) AS montonio_configured
         FROM merchants WHERE id = $1 AND is_active = true`,
      [notice.merchant_id]
    );
    if (!merchant) return NextResponse.json({ error: 'Not found' }, { status: 404 });
    const invoices = await openNoticeInvoices(notice);
    const rail = merchant.payment_rail === 'montonio' ? 'montonio' : 'stripe';
    return NextResponse.json({
      business_name: merchant.business_name ?? merchant.slug,
      slug: merchant.slug,
      payer_name: notice.payer_name,
      payer_code: notice.payer_code,
      // Notices settle on the Montonio rail only: one payment covering several
      // ledger rows exists there and nowhere else.
      accepting_payments: rail === 'montonio' && merchant.montonio_configured,
      fee: montonioFee(rail, merchant.fee_mode),
      methods: visibleMethods(rail, 'EUR', merchant.enabled_methods),
      invoices: invoices.map(i => ({
        id: i.id,
        invoice_number: i.invoice_number,
        amount: Number(i.amount),
        currency: (i.currency || 'EUR').toUpperCase(),
        issue_date: i.issue_date,
        due_date: i.due_date,
        description: describeInvoice(i.line_items),
        has_pdf: !!i.has_pdf,
      })),
    });
  } catch (err) {
    console.error('[notice] lookup failed', String(err));
    return NextResponse.json({ error: 'Lookup failed' }, { status: 500 });
  }
}
