'use client';

import { useState, useEffect, Fragment } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useLang, type Dict } from '../../../../i18n';
// ⚠️ The same two predicates the PDF uses, not a second opinion. This table is
// what the merchant proofreads before pressing issue, so a rate shown here and
// refused by the document is worse than showing neither - and that was live:
// the preview printed `unitPrice` whenever it was set, while the document has
// always required it to multiply out.
import { quantityPrintable, unitPricePrintable } from '@/lib/invoice-pdf';

/**
 * Issue a month of invoices from the merchant's own spreadsheet.
 *
 * **The point of this screen is the failure list, not the drop zone.** A row
 * HexaBee cannot be sure of is shown to the merchant, who is standing right
 * here, instead of becoming an invoice nobody can explain. So the refusals are
 * rendered above the ready rows, with the reason and the cell, and the issue
 * button says exactly how many will go.
 *
 * ⚠️ **Nothing here sends anything.** Issuing creates ledger rows; sending is
 * the separate step on the Invoices page, with its own preview. Half a parent
 * list receiving an invoice while the school believes everyone did is the worst
 * failure this product has had, and owning the document does not relax it.
 *
 * ⚠️ **Every message state holds `(t: Dict) => string`, never a string.** A
 * stored sentence keeps the language it was born in, so the portal's language
 * toggle has nothing left to translate - and putting a plain string into one of
 * these states throws `text is not a function` and replaces the whole page with
 * a blank error, which is how seven of these were live at once on 2026-10-19.
 */

type Msg = { ok: boolean; text: (t: Dict) => string };

/**
 * ⚠️ **This union must list every role `lib/invoice-import.ts` can produce**,
 * and twice now it has not. A role the suggester returns but this list omits is
 * not merely unlabelled: `<select value={role}>` matches no `<option>`, so the
 * browser displays the **first** one - "not used" - and saving the mapping from
 * that screen writes that back. The column is silently demoted.
 *
 * `payer_email_cc` was in exactly that state from 2026-11-02 to 2026-11-03: the
 * second parent's address was detected, shown as "not used", and lost on the
 * next save. `quantity` would have arrived the same way.
 */
type ColumnRole =
  | 'ignore' | 'payer_name' | 'payer_email' | 'payer_email_cc' | 'payer_phone'
  | 'subject_name' | 'quantity' | 'line_quantity'
  | 'line_amount' | 'line_discount' | 'opening_balance'
  | 'advance_before' | 'advance_after'
  | 'total_check' | 'due_date' | 'reference';

type ColumnMapping = {
  role: ColumnRole;
  description?: string;
  descriptionFrom?: string;
  qtyFrom?: string;
  unit?: string;
  unitPrice?: number;
};

type Mapping = {
  sheet?: string | number;
  headerRow: number;
  firstDataRow: number;
  columns: Record<string, ColumnMapping>;
  /**
   * One invoice per payer rather than per row. Ten of Baltijos licėjus' 46
   * payers have two children and pay for both together - see `mergeByPayer`
   * in lib/invoice-import.ts for why this reversed the original design.
   */
  mergeByPayer?: boolean;
};

type Row = {
  sheetRow: number;
  payerName: string;
  payerEmail: string | null;
  /** The second address. HexaBee emails the invoice to both. */
  payerEmailCc?: string | null;
  subjectName: string | null;
  /**
   * The lines exactly as the document will print them.
   *
   * ⚠️ The preview route has always returned these; this screen simply did not
   * declare them and threw them away, so a merchant approved 46 invoices from
   * a name and a total. The figure is the one thing a total cannot explain: a
   * column read as money that should have been ignored, or ignored that should
   * have been money, shows up here and nowhere else on the screen.
   */
  lines: { description: string; qty?: number | null; unit?: string | null; unitPrice?: number | null; amount: number }[];
  payable: number;
  balanceKnown: boolean;
  issueKey: string;
  alreadyIssued: { invoice_number: string; sent: boolean; changed?: boolean } | null;
  /** What the issued invoice says, when the file now says something else. */
  issuedAmount?: number | null;
};

type Preview = {
  needsMapping: boolean;
  /**
   * Set when the layout was FOUND rather than stored - see `detectLayout`.
   * The screen says so, because a merchant who is not told will not think to
   * check it, and the figures below are the thing to check.
   */
  detected?: { sheet: string; headerRow: number; firstDataRow: number; labelCount: number } | null;
  /** Nothing header-shaped anywhere: the column form really is the first screen. */
  detectionFailed?: boolean;
  batch?: string;
  sheetNames: string[];
  mapping: Mapping | null;
  headers: { col: string; label: string }[];
  /** A draft read off the headings and the figures - see the Suggest button. */
  suggested?: Record<string, ColumnMapping>;
  rows?: Row[];
  toIssue?: number;
  alreadyIssued?: number;
  /** Already issued, and the spreadsheet no longer agrees with the document. */
  changed?: number;
  /** Labels already issued under that look like this sheet renamed. */
  renamedFrom?: { batch: string; count: number }[];
  batchTotal?: number;
  refused: { sheetRow: number; label: string; reason: string; detail: string }[];
  ignored: { sheetRow: number; detail: string }[];
  skipped: number;
  unreadable: string[];
  blockers: string[];
  currency?: string;
};

const ROLES: ColumnRole[] = [
  'ignore', 'payer_name', 'payer_email', 'payer_email_cc', 'payer_phone',
  'subject_name', 'quantity', 'line_quantity',
  'line_amount', 'line_discount', 'opening_balance',
  'advance_before', 'advance_after',
  'total_check', 'due_date', 'reference',
];

/** A line role carries a description and may carry a quantity and a rate. */
const isLineRole = (r: ColumnRole) =>
  r === 'line_amount' || r === 'line_discount' || r === 'line_quantity';

const money = (cents: number, currency: string, locale: string) =>
  new Intl.NumberFormat(locale, { style: 'currency', currency }).format(cents / 100);

/**
 * ⚠️ The backend's own error codes are used as dictionary KEYS, never as text.
 * Displaying `data.error` would answer a Lithuanian merchant in English, which
 * is what login did from the day it was written.
 */
const errMsg = (code: unknown): Msg => ({
  ok: false,
  text: (t: Dict) => t.issue.errors[String(code)] ?? t.common.genericError,
});

export default function IssueInvoicesPage() {
  const { t, lang } = useLang();
  const router = useRouter();
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [draft, setDraft] = useState<Mapping | null>(null);
  const [mappingOpen, setMappingOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  /**
   * What the merchant still has to answer, fetched on mount.
   *
   * ⚠️ Found on staging: these used to arrive only with the first preview, so
   * the merchant picked a file, waited for it to be read, and only then learned
   * they had to go to Settings first. The answer does not depend on the file.
   */
  const [ownBlockers, setOwnBlockers] = useState<string[] | null>(null);
  const today = new Date().toISOString().slice(0, 10);
  const [issueDate, setIssueDate] = useState(today);
  const [dueDate, setDueDate] = useState('');

  const currency = preview?.currency ?? 'EUR';

  useEffect(() => {
    fetch('/api/merchant/invoices/issue-settings')
      .then(r => (r.ok ? r.json() : null))
      .then(d => { if (d) setOwnBlockers(d.blockers ?? []); })
      // Unreadable settings leave the card out rather than claiming all is well.
      .catch(err => console.error('[issue] settings unreadable', String(err)));
  }, []);

  async function runPreview(f: File, mapping: Mapping | null, redetect = false) {
    setBusy(true);
    setMsg(null);
    try {
      const form = new FormData();
      form.append('file', f);
      if (mapping) form.append('mapping', JSON.stringify(mapping));
      // Read the file from scratch, ignoring what is stored. Nothing is
      // written - the merchant still has to press save to keep the result.
      if (redetect) form.append('redetect', '1');
      const res = await fetch('/api/merchant/invoices/import/preview', { method: 'POST', body: form });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        console.error('[issue] preview failed', res.status, data);
        setMsg(errMsg(data.error));
        // A missing sheet still tells us which sheets exist, which is exactly
        // what the merchant needs in order to fix it.
        if (data.sheetNames) {
          setPreview(prev => ({
            ...(prev ?? {
              needsMapping: true, headers: [], refused: [], ignored: [], skipped: 0,
              unreadable: [], blockers: [], mapping: null,
            }),
            sheetNames: data.sheetNames,
            needsMapping: true,
          }));
          setMappingOpen(true);
        }
        return;
      }
      setPreview(data as Preview);
      const next: Mapping | null =
        (data.mapping as Mapping | null) ??
        (data.sheetNames?.length
          ? { sheet: data.sheetNames[0], headerRow: 1, firstDataRow: 2, columns: {} }
          : null);
      setDraft(next);
      if (data.needsMapping) setMappingOpen(true);
    } catch (err) {
      console.error('[issue] preview threw', String(err));
      setMsg({ ok: false, text: (tt: Dict) => tt.common.networkError });
    } finally {
      setBusy(false);
    }
  }

  async function saveMapping() {
    if (!draft || !file) return;
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch('/api/merchant/invoices/issue-settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ invoice_import_mapping: draft }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        console.error('[issue] mapping save failed', res.status, data);
        setMsg(errMsg(data.error));
        return;
      }
      setMsg({ ok: true, text: (tt: Dict) => tt.issue.mappingSaved });
      setMappingOpen(false);
      await runPreview(file, draft);
    } catch (err) {
      console.error('[issue] mapping save threw', String(err));
      setMsg({ ok: false, text: (tt: Dict) => tt.common.networkError });
    } finally {
      setBusy(false);
    }
  }

  /**
   * The chunked loop, the same shape as the invoice send.
   *
   * ⚠️ It stops when a pass issues nothing, NOT when `remaining` reaches zero.
   * A row that keeps failing would make the second condition loop for ever.
   */
  async function issueAll(reissueChanged = false) {
    if (!file || !draft) return;
    if (!reissueChanged && !preview?.toIssue) return;
    setBusy(true);
    setMsg(null);
    const total = reissueChanged ? (preview?.changed ?? 0) : (preview?.toIssue ?? 0);
    setProgress({ done: 0, total });
    let done = 0;
    let failed = 0;
    try {
      for (;;) {
        const form = new FormData();
        form.append('file', file);
        form.append('mapping', JSON.stringify(draft));
        form.append('issueDate', issueDate);
        if (dueDate) form.append('dueDate', dueDate);
        // Carried on every chunk of the loop, not only the first - the
        // backend decides per request what is still pending.
        if (reissueChanged) form.append('reissueChanged', '1');
        const res = await fetch('/api/merchant/invoices/import/issue', { method: 'POST', body: form });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          console.error('[issue] issue failed', res.status, data);
          setMsg(errMsg(data.error));
          break;
        }
        done += data.issued ?? 0;
        failed += data.failed ?? 0;
        setProgress({ done, total });
        if (!data.issued) break;
        if (data.remaining <= 0) break;
      }
      const issuedCount = done;
      const failedCount = failed;
      setMsg({
        ok: failedCount === 0,
        text: (tt: Dict) =>
          failedCount === 0
            ? tt.issue.issuedAll(issuedCount)
            : `${tt.issue.issuedAll(issuedCount)}. ${tt.issue.issueFailed(failedCount)}`,
      });
      await runPreview(file, draft);
      // ⚠️ **Go where the invoices are, but only when nothing failed
      // (2026-11-09).** Gytis pressed issue and could not tell whether
      // anything had landed - the screen stayed put and said a number. The
      // ledger is where the answer lives, so that is where to be. On a
      // failure we stay: navigating away would hide the one list this screen
      // exists for.
      if (failedCount === 0 && issuedCount > 0) router.push('/merchant/invoices');
    } catch (err) {
      console.error('[issue] issue threw', String(err));
      setMsg({ ok: false, text: (tt: Dict) => tt.common.networkError });
    } finally {
      setProgress(null);
      setBusy(false);
    }
  }

  function setCol(col: string, patch: Partial<ColumnMapping>) {
    setDraft(d => {
      if (!d) return d;
      const current = d.columns[col] ?? { role: 'ignore' as ColumnRole };
      return { ...d, columns: { ...d.columns, [col]: { ...current, ...patch } } };
    });
  }

  // The preview's answer wins once it exists; before that, the one from mount.
  const blockers = preview?.blockers ?? ownBlockers ?? [];

  // ⚠️ **An invoice must carry a deadline, and the field here is what supplies
  // one.** It is the date the reminder schedule runs on - without it the loop
  // counts from when the row appeared, so an invoice payable in three weeks
  // starts chasing the payer after seven days - and Centas requires
  // `apmok_iki` on every document it is given.
  //
  // A sheet that states the deadline per row answers it already, so the field
  // is only demanded when the mapping has no `due_date` column. Asking a
  // merchant to type a date their own file already carries is how a form
  // teaches people to put something, anything, in a box.
  const sheetHasDueDate = Object.values(draft?.columns ?? {})
    .some(c => (c as { role?: string })?.role === 'due_date');
  const needsDueDate = !dueDate && !sheetHasDueDate;

  return (
    <div>
      <div className="hb-page-head">
        <div>
          <Link href="/merchant/invoices" className="hb-backlink">{t.issue.back}</Link>
          <h1 className="hb-title">{t.issue.title}</h1>
          <p className="hb-sub">{t.issue.sub}</p>
        </div>
      </div>

      {msg && <p className={`hb-msg ${msg.ok ? 'ok' : 'err'}`}>{msg.text(t)}</p>}

      {/* Answers that go on every invoice, so they are never guessed. */}
      {blockers.length > 0 && (
        <div className="hb-card">
          <h2 className="hb-card-title">{t.issue.blockersTitle}</h2>
          <p className="hb-card-sub">{t.issue.blockersSub}</p>
          <ul>
            {blockers.map(b => (
              <li key={b}>{t.issue.blockerNames[b] ?? b}</li>
            ))}
          </ul>
          <p className="hb-note">{t.issue.blockersOwner}</p>
          <div className="hb-actions">
            <Link href="/merchant/settings/business" className="hb-btn">{t.issue.toSettings}</Link>
          </div>
        </div>
      )}

      <div className="hb-card">
        <h2 className="hb-card-title">{file ? file.name : t.issue.pick}</h2>
        <input
          className="hb-input"
          type="file"
          accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          disabled={busy}
          onChange={e => {
            const f = e.target.files?.[0] ?? null;
            setFile(f);
            setPreview(null);
            setProgress(null);
            if (f) void runPreview(f, null);
          }}
        />
        {busy && !progress && <p className="hb-skeleton">{t.issue.reading}</p>}
      </div>

      {/* The column mapping: set once, then it maps itself. */}
      {preview && draft && (
        <div className="hb-card">
          <h2 className="hb-card-title">{t.issue.mappingTitle}</h2>
          <p className="hb-card-sub">{t.issue.mappingSub}</p>
          {/* The only case where this form is still the first screen: nothing
              in the file looked like a header row, so asking is the honest
              answer rather than a confident wrong one. */}
          {preview.detectionFailed && <p className="hb-note-warn">{t.issue.detectionFailedNote}</p>}
          {!mappingOpen ? (
            <div className="hb-actions">
              <button type="button" className="hb-btn" onClick={() => setMappingOpen(true)}>
                {t.issue.mappingShow}
              </button>
              {/* The way back from a saved mapping that no longer fits. Without
                  it the only recourse is hand-editing fifteen columns, and it
                  is the one control here a person can press without knowing
                  what a mapping is. */}
              {file && (
                <button
                  type="button"
                  className="hb-btn"
                  disabled={busy}
                  onClick={() => void runPreview(file, null, true)}
                >
                  {t.issue.redetect}
                </button>
              )}
            </div>
          ) : (
            <>
              <div className="hb-grid-2">
                <div className="hb-field">
                  <label className="hb-label">{t.issue.sheetLabel}</label>
                  <select
                    className="hb-input"
                    value={String(draft.sheet ?? '')}
                    onChange={e => setDraft(d => (d ? { ...d, sheet: e.target.value } : d))}
                  >
                    {preview.sheetNames.map(n => (
                      <option key={n} value={n}>{n}</option>
                    ))}
                  </select>
                </div>
                <div className="hb-field">
                  <label className="hb-label">{t.issue.headerRow}</label>
                  <input
                    className="hb-input"
                    type="number"
                    min={1}
                    value={draft.headerRow}
                    onChange={e => setDraft(d => (d ? { ...d, headerRow: Number(e.target.value) || 1 } : d))}
                  />
                </div>
                <div className="hb-field">
                  <label className="hb-label">{t.issue.firstDataRow}</label>
                  <input
                    className="hb-input"
                    type="number"
                    min={1}
                    value={draft.firstDataRow}
                    onChange={e => setDraft(d => (d ? { ...d, firstDataRow: Number(e.target.value) || 1 } : d))}
                  />
                </div>
              </div>
              <p className="hb-note">{t.issue.rowHint}</p>
              <div className="hb-actions">
                <button
                  type="button"
                  className="hb-btn"
                  disabled={busy || !file}
                  onClick={() => file && void runPreview(file, draft)}
                >
                  {t.issue.previewTitle}
                </button>
                {/* ⚠️ A draft, applied only by this press. What makes guessing
                    acceptable here is that nothing is stored until the merchant
                    saves, the preview shows every figure first, and the totals
                    check refuses any row the guess got wrong. */}
                {preview.suggested && (
                  <button
                    type="button"
                    className="hb-btn"
                    disabled={busy}
                    onClick={() => setDraft(d => (d && preview.suggested ? { ...d, columns: preview.suggested } : d))}
                  >
                    {t.issue.suggest}
                  </button>
                )}
              </div>
              {preview.suggested && <p className="hb-note">{t.issue.suggestNote}</p>}

              <label className="hb-check">
                <input
                  type="checkbox"
                  checked={draft.mergeByPayer ?? false}
                  onChange={e => setDraft(d => (d ? { ...d, mergeByPayer: e.target.checked } : d))}
                />
                {t.issue.mergeByPayer}
              </label>
              <p className="hb-note">{t.issue.mergeByPayerNote}</p>

              {preview.headers.length > 0 && (
                <div className="hb-table-wrap">
                  <table className="hb-table">
                    <thead>
                      <tr>
                        <th>{t.issue.colHeading}</th>
                        <th>{t.issue.colMeans}</th>
                        <th>{t.issue.colDetail}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {preview.headers.map(h => {
                        const m = draft.columns[h.col] ?? { role: 'ignore' as ColumnRole };
                        return (
                          <tr key={h.col}>
                            <td>
                              <span className="hb-mono">{h.col}</span> {h.label}
                            </td>
                            <td>
                              <select
                                className="hb-input"
                                value={m.role}
                                onChange={e => setCol(h.col, { role: e.target.value as ColumnRole })}
                              >
                                {ROLES.map(r => (
                                  <option key={r} value={r}>{t.issue.roles[r]}</option>
                                ))}
                              </select>
                            </td>
                            <td>
                              {isLineRole(m.role) && (
                                <>
                                  <input
                                    className="hb-input"
                                    placeholder={t.issue.descriptionPlaceholder}
                                    value={m.description ?? ''}
                                    onChange={e => setCol(h.col, { description: e.target.value })}
                                  />
                                  {/* A charged quantity is its own quantity and
                                      its heading names the item, so neither
                                      picker applies to it. */}
                                  {m.role !== 'line_quantity' && (<>
                                  {/* The description may come from another
                                      column instead - a comments column is how
                                      this merchant labels their "other" line. */}
                                  <select
                                    className="hb-input"
                                    value={m.descriptionFrom ?? ''}
                                    onChange={e => setCol(h.col, { descriptionFrom: e.target.value || undefined })}
                                  >
                                    <option value="">{t.issue.colDescFrom}: {t.issue.noneOption}</option>
                                    {preview.headers.map(o => (
                                      <option key={o.col} value={o.col}>
                                        {t.issue.colDescFrom}: {o.col} {o.label}
                                      </option>
                                    ))}
                                  </select>
                                  {/* ⚠️ Quantity and unit price are printed, never
                                      used in arithmetic - the amount column is the
                                      authority, and a rate that does not multiply
                                      out to it is left off the document entirely. */}
                                  <select
                                    className="hb-input"
                                    value={m.qtyFrom ?? ''}
                                    onChange={e => setCol(h.col, { qtyFrom: e.target.value || undefined })}
                                  >
                                    <option value="">{t.issue.colQty}: {t.issue.noneOption}</option>
                                    {preview.headers.map(o => (
                                      <option key={o.col} value={o.col}>
                                        {t.issue.colQty}: {o.col} {o.label}
                                      </option>
                                    ))}
                                  </select>
                                  </>)}
                                  <input
                                    className="hb-input"
                                    placeholder={t.issue.colUnit}
                                    value={m.unit ?? ''}
                                    onChange={e => setCol(h.col, { unit: e.target.value || undefined })}
                                  />
                                  <input
                                    className="hb-input"
                                    type="number"
                                    min={0}
                                    step="0.01"
                                    placeholder={t.issue.colUnitPrice}
                                    value={m.unitPrice === undefined ? '' : (m.unitPrice / 100).toFixed(2)}
                                    onChange={e => setCol(h.col, {
                                      unitPrice: e.target.value === ''
                                        ? undefined
                                        : Math.round(Number(e.target.value) * 100),
                                    })}
                                  />
                                </>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}

              <div className="hb-actions">
                <button type="button" className="hb-btn primary" disabled={busy} onClick={() => void saveMapping()}>
                  {t.issue.mappingSave}
                </button>
                <button type="button" className="hb-btn" onClick={() => setMappingOpen(false)}>
                  {t.issue.mappingHide}
                </button>
              </div>
            </>
          )}
        </div>
      )}

      {/* ⚠️ The failure list comes FIRST. It is what the screen is for. */}
      {preview && !preview.needsMapping && (
        <>
          {/* ⚠️ The loudest thing on this screen, and above everything else,
              because it is the only remaining way to give EVERY parent a
              second invoice: the key is the sheet name plus the person, so a
              renamed tab changes all of them at once. It warns and never
              blocks - a merchant legitimately runs two sheets in a month. */}
          {(preview.renamedFrom?.length ?? 0) > 0 && (
            <div className="hb-card">
              <h2 className="hb-card-title">{t.issue.renamedTitle}</h2>
              <p className="hb-note-warn">
                {t.issue.renamedBody(
                  preview.renamedFrom![0].batch,
                  preview.renamedFrom![0].count,
                  preview.batch ?? ''
                )}
              </p>
            </div>
          )}

          {preview.unreadable.length > 0 && (
            <div className="hb-card">
              <h2 className="hb-card-title">{t.issue.unreadableTitle(preview.unreadable.length)}</h2>
              <p className="hb-note-warn">{t.issue.unreadableSub}</p>
              <p className="hb-mono">{preview.unreadable.join(', ')}</p>
            </div>
          )}

          {preview.refused.length > 0 && (
            <div className="hb-card">
              <h2 className="hb-card-title">{t.issue.refusedTitle(preview.refused.length)}</h2>
              <p className="hb-card-sub">{t.issue.refusedSub}</p>
              <div className="hb-table-wrap">
                <table className="hb-table">
                  <tbody>
                    {preview.refused.map(r => (
                      <tr key={r.sheetRow}>
                        <td className="hb-num">{r.sheetRow}</td>
                        <td>{r.label}</td>
                        <td>{t.issue.reasons[r.reason] ?? r.reason}</td>
                        <td className="hb-mono">{r.detail}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {preview.ignored.length > 0 && (
            <div className="hb-card">
              <h2 className="hb-card-title">{t.issue.ignoredTitle(preview.ignored.length)}</h2>
              <p className="hb-card-sub">{t.issue.ignoredSub}</p>
              <div className="hb-table-wrap">
                <table className="hb-table">
                  <tbody>
                    {preview.ignored.map(r => (
                      <tr key={r.sheetRow}>
                        <td className="hb-num">{r.sheetRow}</td>
                        <td className="hb-mono">{r.detail}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          <div className="hb-card">
            <h2 className="hb-card-title">{t.issue.readyTitle(preview.toIssue ?? 0)}</h2>
            {(preview.alreadyIssued ?? 0) > 0 && (
              <p className="hb-card-sub">{t.issue.alreadyIssuedNote(preview.alreadyIssued ?? 0)}</p>
            )}
            {/* The merchant never said where the headings were, so they have
                no reason to suspect the file could have been read wrongly.
                This is what sends them to the figures below. */}
            {preview.detected && (
              <p className="hb-note">
                {t.issue.detectedNote(
                  preview.detected.sheet,
                  preview.detected.headerRow,
                  preview.detected.firstDataRow
                )}
              </p>
            )}
            {/* ⚠️ Said out loud, because the document cannot say it: these
                invoices carry this period only. The carried-over balance lives
                in the merchant's accounting, not in the spreadsheet. */}
            <p className="hb-note-warn">{t.issue.balanceNote}</p>

            <div className="hb-grid-2">
              <div className="hb-field">
                <label className="hb-label">{t.issue.issueDateLabel}</label>
                <input className="hb-input" type="date" value={issueDate}
                       onChange={e => setIssueDate(e.target.value)} />
              </div>
              <div className="hb-field">
                <label className="hb-label">{t.issue.dueDateLabel}</label>
                <input className="hb-input" type="date" value={dueDate}
                       required
                       onChange={e => setDueDate(e.target.value)} />
              </div>
            </div>

            {(preview.rows?.length ?? 0) > 0 && (
              <div className="hb-table-wrap">
                <table className="hb-table">
                  <thead>
                    <tr>
                      <th>{t.issue.thRow}</th>
                      <th>{t.issue.thFor}</th>
                      <th>{t.issue.thPayer}</th>
                      <th>{t.issue.thAmount}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {/* ⚠️ EVERY row, never a sample. Showing the first three
                        and trusting the mapping for the rest is the `LIMIT 200`
                        mistake this product already made on the Invoices page,
                        where 432 invoices rendered as 200 and the outstanding
                        total under-reported the debt by everything past the
                        limit. Here it would be worse: what is not shown is
                        about to be issued and emailed. */}
                    {preview.rows?.map(r => (
                      <Fragment key={r.sheetRow}>
                        <tr style={r.alreadyIssued ? { opacity: 0.55 } : undefined}>
                          <td className="hb-num">{r.sheetRow}</td>
                          <td>{r.subjectName ?? '-'}</td>
                          <td>
                            {r.payerName}
                            {r.payerEmail ? <span className="hb-row-sub"> {r.payerEmail}</span> : null}
                            {/* Both addresses, because the invoice goes to
                                both - a merchant who sees only one cannot
                                tell that the other parent will get it too. */}
                            {r.payerEmailCc ? <span className="hb-row-sub">, {r.payerEmailCc}</span> : null}
                          </td>
                          <td className="hb-num">
                            {money(r.payable, currency, t.locale)}
                            {r.alreadyIssued && (
                              <span className="hb-badge"> {t.issue.issuedAlready} {r.alreadyIssued.invoice_number}</span>
                            )}
                            {/* ⚠️ The one failure on this screen a person
                                cannot see by looking: the key is unchanged, so
                                the row is skipped, and a merchant who fixed the
                                sum believes it is in. Both figures, named. */}
                            {r.alreadyIssued?.changed && (
                              <span className="hb-note-warn" style={{ display: 'block', margin: '2px 0 0' }}>
                                {t.issue.amountChanged(
                                  money(r.issuedAmount ?? 0, currency, t.locale),
                                  money(r.payable, currency, t.locale)
                                )}
                              </span>
                            )}
                          </td>
                        </tr>
                        {/* The lines as the document prints them, under their
                            own invoice. A total cannot show a column read as
                            money that should have been ignored; this can. */}
                        {r.lines.length > 0 && (
                          <tr style={r.alreadyIssued ? { opacity: 0.55 } : undefined}>
                            <td />
                            <td colSpan={3}>
                              <table className="hb-table hb-table-inner">
                                <tbody>
                                  {r.lines.map((ln, i) => (
                                    <tr key={i}>
                                      <td>{ln.description}</td>
                                      <td className="hb-num">
                                        {quantityPrintable(ln)
                                          ? `${(ln.qty as number).toLocaleString(t.locale)}${ln.unit ? ` ${ln.unit}` : ''}`
                                          : ''}
                                      </td>
                                      <td className="hb-num">
                                        {unitPricePrintable(ln) ? money(ln.unitPrice as number, currency, t.locale) : ''}
                                      </td>
                                      <td className="hb-num">{money(ln.amount, currency, t.locale)}</td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <p className="hb-stat">
              <span className="hb-stat-label">{t.issue.batchTotal}</span>{' '}
              <span className="hb-stat-value">{money(preview.batchTotal ?? 0, currency, t.locale)}</span>
            </p>

            {/* ⚠️ Not a nag - the server refuses the batch without it. Said
                here so the merchant learns it from the field rather than from
                a rejected press. */}
            {needsDueDate && <p className="hb-note-warn">{t.issue.dueDateRequired}</p>}

            <div className="hb-actions">
              <button
                type="button"
                className="hb-btn primary"
                disabled={busy || blockers.length > 0 || needsDueDate || !(preview.toIssue ?? 0)}
                onClick={() => void issueAll()}
              >
                {progress
                  ? t.issue.issuing(progress.done, progress.total)
                  : t.issue.issueButton(preview.toIssue ?? 0)}
              </button>
              {/* ⚠️ Its own button, never folded into the one above. Issuing a
                  corrected invoice means a SECOND document for a family that
                  already holds one, so it is a decision the merchant takes
                  having seen both figures - not a side effect of pressing
                  "issue". The original stays in the ledger either way. */}
              {(preview.changed ?? 0) > 0 && (
                <button
                  type="button"
                  className="hb-btn"
                  disabled={busy || blockers.length > 0 || needsDueDate}
                  onClick={() => void issueAll(true)}
                >
                  {t.issue.reissueButton(preview.changed ?? 0)}
                </button>
              )}
              <Link href="/merchant/invoices" className="hb-btn">{t.issue.toInvoices}</Link>
            </div>
            {/* ⚠️ "Nothing left to issue" only when there WAS something and it
                has all been issued. With no mapping set, toIssue is also 0 and
                the sentence then reads as if the work were done. */}
            {!(preview.toIssue ?? 0) && (preview.rows?.length ?? 0) > 0 && (
              <p className="hb-note">{t.issue.nothingToIssue}</p>
            )}
            {/* ⚠️ And this one said "they are in your ledger and nothing has
                been sent" BEFORE a single invoice existed - a false statement
                on screen, found by actually opening the page on staging. It
                belongs where it is true: once this batch has rows in the
                ledger. `alreadyIssued` covers both a batch issued a moment ago
                (the preview re-runs) and one issued yesterday. */}
            {(preview.alreadyIssued ?? 0) > 0 && <p className="hb-note">{t.issue.nextStep}</p>}
          </div>
        </>
      )}

      {/* `lang` is read so switching language re-renders every resolved message. */}
      <span hidden>{lang}</span>
    </div>
  );
}
