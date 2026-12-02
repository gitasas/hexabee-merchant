import { query, queryOne } from '@/lib/db';
import type { OpenNoticeInvoice } from '@/lib/notice-charge';

/**
 * Reading a payment notice (hexabee-backend/app/notices.py) by its public
 * token. Shared by the public page's API and by `/api/payment/montonio`, so
 * the list the payer ticks from and the list the charge is computed from are
 * the same query.
 */

export const NOTICE_TOKEN_RE = /^[A-Za-z0-9_-]{6,32}$/;

export type NoticeRow = {
  id: string;
  merchant_id: string;
  payer_code: string;
  payer_name: string | null;
};

export type NoticeInvoice = OpenNoticeInvoice & {
  issue_date: string | null;
  due_date: string | null;
  line_items: unknown;
  has_pdf: boolean;
};

export { describeInvoice } from '@/lib/notice-charge';

export async function findNotice(token: string, merchantId?: string): Promise<NoticeRow | null> {
  if (!NOTICE_TOKEN_RE.test(token)) return null;
  return queryOne<NoticeRow>(
    `SELECT id, merchant_id, payer_code, payer_name
       FROM merchant_notices
      WHERE token = $1 ${merchantId ? 'AND merchant_id = $2' : ''}`,
    merchantId ? [token, merchantId] : [token]
  );
}

/** Still owed, oldest first. Paid rows drop out, which is the point. */
export async function openNoticeInvoices(notice: NoticeRow): Promise<NoticeInvoice[]> {
  return query<NoticeInvoice>(
    `SELECT id, invoice_number, amount, currency,
            to_char(issue_date, 'YYYY-MM-DD') AS issue_date,
            to_char(due_date, 'YYYY-MM-DD') AS due_date,
            line_items, (pdf_bytes IS NOT NULL) AS has_pdf
       FROM merchant_invoices
      WHERE merchant_id = $1 AND notice_id = $2
        AND status = 'issued' AND amount > 0 AND invoice_number IS NOT NULL
      ORDER BY issue_date NULLS LAST, invoice_number`,
    [notice.merchant_id, notice.id]
  );
}
