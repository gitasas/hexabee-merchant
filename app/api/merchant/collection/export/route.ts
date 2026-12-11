import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/merchant-auth';
import { backendApi, backendGet } from '@/lib/ledger-render';

/**
 * Downloads for debt collection, as CSV (semicolon, BOM - Excel opens it with
 * Lithuanian letters intact):
 *   ?kind=handover  the list for the collector; the warning ids it holds come
 *                   back in `X-Warning-Ids`, so "mark as handed over" marks
 *                   exactly what was in the file
 *   ?kind=evidence  every warning sent, with its exact words and times
 */
export async function GET(req: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const api = backendApi();
  if (!api) return NextResponse.json({ error: 'Server misconfigured' }, { status: 500 });
  const kind = req.nextUrl.searchParams.get('kind') === 'evidence' ? 'evidence' : 'handover';
  try {
    const { status, body } = await backendGet(api, '/api/plugin/merchant-collection/export',
      { merchant_id: session.id, kind });
    if (status !== 200 || typeof body?.csv !== 'string') {
      console.error('[merchant/collection] export failed', status, body?.detail);
      return NextResponse.json({ error: 'Export failed' }, { status: status === 409 ? 409 : 502 });
    }
    const day = new Date().toISOString().slice(0, 10);
    const name = kind === 'evidence' ? `ispejimu-zurnalas-${day}.csv` : `skolos-isieskojimui-${day}.csv`;
    const headers: Record<string, string> = {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${name}"`,
      'Cache-Control': 'no-store',
    };
    if (kind === 'handover') {
      headers['X-Warning-Ids'] = (Array.isArray(body.warning_ids) ? body.warning_ids : []).join(',');
      headers['X-Line-Count'] = String(body.count ?? 0);
    }
    return new NextResponse(body.csv, { status: 200, headers });
  } catch (err) {
    console.error('[merchant/collection] export failed', String(err));
    return NextResponse.json({ error: 'Export failed' }, { status: 502 });
  }
}
