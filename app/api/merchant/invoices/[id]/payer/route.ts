import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/merchant-auth';

// Give one invoice a recipient. The Python backend owns the remembering: it
// stores the address against the payer's name, fills every other invoice this
// month with the same name and no recipient, and refuses to overwrite a name
// that already has a different address (two people share it, so nothing with
// that name may match automatically again).
//
// This route exists only to prove the session and hand over the merchant_id -
// the same shape as the reminder proxy next to it. Ownership is enforced on the
// other side too, against the merchant_id sent from here.
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const { id } = await params;

  let email = '';
  // A second address for the SAME person - the other parent, usually. Sent only
  // when the caller said something about it: undefined leaves the stored one
  // alone, '' clears it. A different address in `email` still means two people
  // share the name, which is a different thing entirely and stays that way.
  let emailCc: string | undefined;
  // The payer's phone, for merchants whose customers have no email at all.
  let phone: string | undefined;
  // Correcting this row's address rather than naming a second person - see
  // `correct` in the Python handler.
  let correct = false;
  try {
    const body = await req.json();
    email = String(body?.email ?? '').trim();
    correct = body?.correct === true;
    if (body?.emailCc !== undefined) emailCc = String(body.emailCc ?? '').trim();
    if (body?.phone !== undefined) phone = String(body.phone ?? '').replace(/[^\d+]/g, '');
  } catch {
    return NextResponse.json({ error: 'Invalid request' }, { status: 400 });
  }
  // An empty address leaves the stored one alone, so a phone can be saved for a
  // payer who has no email at all (SB „Žaluma", 2026-12-03).
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    return NextResponse.json({ error: 'invalid_email' }, { status: 400 });
  }
  if (!email && phone === undefined && emailCc === undefined) {
    return NextResponse.json({ error: 'invalid_email' }, { status: 400 });
  }
  if (emailCc && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(emailCc)) {
    return NextResponse.json({ error: 'invalid_email_cc' }, { status: 400 });
  }
  if (emailCc && emailCc.toLowerCase() === email.toLowerCase()) {
    return NextResponse.json({ error: 'same_email' }, { status: 400 });
  }
  // Any country, 8 to 15 digits - E.164. A rule written for Lithuania would
  // refuse a merchant typing their Latvian customer's number.
  if (phone && !/^\+?\d{8,15}$/.test(phone)) {
    return NextResponse.json({ error: 'invalid_phone' }, { status: 400 });
  }

  const baseUrl = process.env.ADMIN_API_BASE_URL;
  const internalToken = process.env.INTERNAL_SERVICE_TOKEN;
  if (!baseUrl || !internalToken) {
    return NextResponse.json(
      { error: 'Server misconfigured: ADMIN_API_BASE_URL / INTERNAL_SERVICE_TOKEN not set' },
      { status: 500 }
    );
  }

  try {
    const res = await fetch(
      `${baseUrl.replace(/\/$/, '')}/api/plugin/merchant-invoices/${encodeURIComponent(id)}/payer`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Internal-Token': internalToken },
        body: JSON.stringify({
          merchant_id: session.id,
          email,
          ...(correct ? { correct: true } : {}),
          ...(emailCc === undefined ? {} : { email_cc: emailCc }),
          ...(phone === undefined ? {} : { phone }),
        }),
      }
    );
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      body = { error: `Recipient service returned ${res.status}` };
    }
    return NextResponse.json(body, { status: res.status });
  } catch (err) {
    console.error('[merchant/invoices/payer] proxy failed', String(err));
    return NextResponse.json({ error: 'Recipient service unreachable' }, { status: 502 });
  }
}
