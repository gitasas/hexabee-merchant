import { randomUUID } from 'node:crypto';
import { query, queryOne } from './db';
import type { ManualInvoiceInput } from './invoice-manual';
import type { Letter } from './ai-letter';
import { createManual, prepareManual, type PreparedManual } from './issue-manual';

/**
 * Invoices an AI assistant prepared.
 *
 * ⚠️ **An assistant can only prepare.** Nothing here gets a number, a ledger
 * row or an email until a signed-in person presses the button in the portal.
 * An assistant asking "shall I send it?" is not that: it can be told to skip
 * the question, and text inside an email or a web page can do the telling.
 */

/** A payment link the assistant filled in. The person creates it in the ordinary form. */
export type LinkDraft = {
  kind: 'link'; title: string; amount: string | null; customerPaysFee: boolean; tickets: boolean; askBuyer: boolean;
  maxPerOrder: number | null; limit: number | null; eventAt: string | null; venue: string | null;
};
export type InvoiceDraftInput = ManualInvoiceInput & { kind?: undefined; letter?: Partial<Letter>; list?: string };

export type Draft = {
  id: string; merchant_id: string; client_name: string; input: InvoiceDraftInput;
  amount_cents: number; status: 'pending' | 'working' | 'issued' | 'sent' | 'cancelled';
  invoice_id: string | null; invoice_number: string | null; expired: boolean; created_at: string;
};

export const DRAFT_DAYS = 7;
export const LIST_MAX = 50;
const DRAFTS_PER_DAY = 300;
const COLS = `id, merchant_id, client_name, input, amount_cents, status, invoice_id, invoice_number,
              created_at, (expires_at < now() AND status = 'pending') AS expired`;

export function backend(): { base: string; token: string } | null {
  const base = process.env.ADMIN_API_BASE_URL?.replace(/\/$/, '');
  const token = process.env.INTERNAL_SERVICE_TOKEN;
  return base && token ? { base, token } : null;
}

export async function saveDraft(d: {
  merchantId: string; userId: string; clientName: string; input: InvoiceDraftInput | LinkDraft; amountCents: number;
}): Promise<string | null> {
  const id = randomUUID();
  const rows = await query<{ id: string }>(
    `INSERT INTO ai_drafts (id, merchant_id, user_id, client_name, input, amount_cents, expires_at)
     SELECT $1, $2, $3, $4, $5::jsonb, $6, now() + make_interval(days => $7)
      WHERE (SELECT count(*) FROM ai_drafts WHERE merchant_id = $2 AND created_at > now() - interval '1 day') < $8
  RETURNING id`,
    [id, d.merchantId, d.userId, d.clientName, JSON.stringify(d.input), d.amountCents, DRAFT_DAYS, DRAFTS_PER_DAY]
  );
  return rows[0]?.id ?? null;
}

export const isUuid = (v: string) => /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v);

// A prepared link is never an invoice: everything below that reads, confirms or
// cancels an invoice skips it.
const INVOICE = "input->>'kind' IS NULL";

export async function readDraft(merchantId: string, id: string): Promise<Draft | null> {
  if (!isUuid(id)) return null;
  return queryOne<Draft>(`SELECT ${COLS} FROM ai_drafts WHERE id = $1 AND merchant_id = $2 AND ${INVOICE}`, [id, merchantId]);
}

export async function readLinkDraft(merchantId: string, id: string): Promise<LinkDraft | null> {
  if (!isUuid(id)) return null;
  const row = await queryOne<{ input: LinkDraft }>(
    "SELECT input FROM ai_drafts WHERE id = $1 AND merchant_id = $2 AND input->>'kind' = 'link' AND expires_at > now()",
    [id, merchantId]
  );
  return row?.input ?? null;
}

/** The invoices of one prepared list, in the order they were given. */
export async function readList(merchantId: string, listId: string): Promise<Draft[]> {
  if (!isUuid(listId)) return [];
  return query<Draft>(
    `SELECT ${COLS} FROM ai_drafts WHERE merchant_id = $1 AND input->>'list' = $2 AND ${INVOICE}
      ORDER BY (input->>'position')::int LIMIT ${LIST_MAX}`,
    [merchantId, listId.toLowerCase()]
  );
}

/** Stores a whole list or, over the daily limit, none of it. */
export async function saveList(d: {
  merchantId: string; userId: string; clientName: string; items: { input: InvoiceDraftInput; amountCents: number }[];
}): Promise<string | null> {
  const list = randomUUID();
  const rows = await query<{ id: string }>(
    `INSERT INTO ai_drafts (id, merchant_id, user_id, client_name, input, amount_cents, expires_at)
     SELECT (x->>'id')::uuid, $1, $2, $3, x->'input', (x->>'cents')::int, now() + make_interval(days => $5)
       FROM jsonb_array_elements($4::jsonb) AS x
      WHERE (SELECT count(*) FROM ai_drafts WHERE merchant_id = $1 AND created_at > now() - interval '1 day') + $6 <= $7
  RETURNING id`,
    [d.merchantId, d.userId, d.clientName,
      JSON.stringify(d.items.map((i, position) => ({ id: randomUUID(), cents: i.amountCents, input: { ...i.input, list, position } }))),
      DRAFT_DAYS, d.items.length, DRAFTS_PER_DAY]
  );
  return rows.length ? list : null;
}

export async function openDrafts(merchantId: string): Promise<Draft[]> {
  return query<Draft>(
    `SELECT ${COLS} FROM ai_drafts
      WHERE merchant_id = $1 AND ${INVOICE} AND (status IN ('issued', 'working') OR (status = 'pending' AND expires_at > now()))
      ORDER BY created_at DESC LIMIT 200`,
    [merchantId]
  );
}

export async function cancelDraft(merchantId: string, id: string): Promise<boolean> {
  if (!isUuid(id)) return false;
  const rows = await query(
    "UPDATE ai_drafts SET status = 'cancelled' WHERE id = $1 AND merchant_id = $2 AND status = 'pending' RETURNING id",
    [id, merchantId]
  );
  return rows.length > 0;
}

export async function prepareDraft(merchantId: string, input: ManualInvoiceInput, known?: PreparedManual['settings']): Promise<PreparedManual | { ok: false; status: number; body: Record<string, unknown> }> {
  const be = backend();
  if (!be) return { ok: false, status: 500, body: { error: 'upstream' } };
  return prepareManual(merchantId, input, be.base, be.token, known);
}

export type ConfirmResult =
  | { ok: true; number: string }
  | { ok: false; error: string; number?: string; blockers?: unknown };

/**
 * The person pressed "create and send".
 *
 * Safe to press twice and safe to retry: one press at a time holds the row,
 * the invoice is looked up by its key before a new number is taken, and a
 * letter that already went out is not sent again.
 */
export async function confirmDraft(merchantId: string, id: string, letter: Letter, purpose?: string): Promise<ConfirmResult> {
  const be = backend();
  if (!be) return { ok: false, error: 'upstream' };
  if (!isUuid(id)) return { ok: false, error: 'not_found' };

  const draft = await queryOne<Draft>(
    `UPDATE ai_drafts SET status = 'working', working_since = now()
      WHERE id = $1 AND merchant_id = $2 AND ${INVOICE}
        AND ((status = 'pending' AND expires_at > now()) OR status = 'issued'
             OR (status = 'working' AND working_since < now() - interval '3 minutes'))
  RETURNING ${COLS}`,
    [id, merchantId]
  );
  if (!draft) {
    const now = await readDraft(merchantId, id);
    if (now?.status === 'sent') return { ok: true, number: now.invoice_number ?? '' };
    return { ok: false, error: !now ? 'not_found' : now.expired ? 'expired' : now.status === 'working' ? 'busy' : 'closed' };
  }

  const key = `ai:${id}`;
  type Row = { id: string; invoice_number: string; sent_at: string | null; status: string };
  const find = () => queryOne<Row>(
    'SELECT id, invoice_number, sent_at, status FROM merchant_invoices WHERE merchant_id = $1 AND issue_key = $2',
    [merchantId, key]
  );
  const settle = (status: string, row?: Row | null) => query(
    'UPDATE ai_drafts SET status = $2, invoice_id = COALESCE($3, invoice_id), invoice_number = COALESCE($4, invoice_number) WHERE id = $1',
    [id, status, row?.id ?? null, row?.invoice_number ?? null]
  );

  let row: Row | null = null;
  // As it stood on the screen: the document and the ledger row both carry it.
  if (purpose !== undefined) draft.input.paymentPurpose = purpose;
  try {
    // Kept, so a retry after a failed letter shows and sends the same words.
    await query("UPDATE ai_drafts SET input = input || $2::jsonb WHERE id = $1", [id, JSON.stringify({ letter, ...(purpose !== undefined ? { paymentPurpose: purpose } : {}) })]);
    row = await find();
    if (!row) {
      const prepared = await prepareManual(merchantId, draft.input, be.base, be.token);
      if (!prepared.ok) {
        await settle('pending');
        return { ok: false, error: String(prepared.body.error), blockers: prepared.body.blockers };
      }
      const made = await createManual(merchantId, prepared, key, be.base, be.token);
      row = await find();
      if (!row) {
        await settle('pending');
        return { ok: false, error: made.ok ? 'upstream' : String(made.body.error) };
      }
    }
    if (!row.sent_at && row.status === 'issued') {
      // The single-invoice send. It keeps every check that protects the payer
      // and the allowed-address guard on staging.
      const res = await fetch(`${be.base}/api/plugin/merchant-invoices/${row.id}/resend`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Internal-Token': be.token },
        body: JSON.stringify({ merchant_id: merchantId, letter }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.ok !== true) {
        console.error('[ai-drafts] created but not sent', res.status, data);
        await settle('issued', row);
        return { ok: false, error: data.rate_limited ? 'rate_limited' : 'not_sent', number: row.invoice_number };
      }
    }
    await settle('sent', row);
    return { ok: true, number: row.invoice_number };
  } catch (err) {
    console.error('[ai-drafts] confirm failed', String(err));
    await settle(row ? 'issued' : 'pending', row).catch(() => {});
    return { ok: false, error: row ? 'not_sent' : 'upstream', number: row?.invoice_number };
  }
}
