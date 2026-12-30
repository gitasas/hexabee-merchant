import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { aiCaller, aiOrigin, CORS } from '@/lib/ai-auth';
import { AI_SCOPE } from '@/lib/ai-oauth';
import { aiServer } from '@/lib/ai-tools';

export const runtime = 'nodejs';
export const maxDuration = 60;

/** The MCP server a merchant connects to Claude, ChatGPT, Gemini or Muse. Stateless: one request, one answer. */
export async function POST(req: Request) {
  const origin = aiOrigin(req);
  let caller;
  try {
    caller = await aiCaller(req, origin);
  } catch (err) {
    // ⚠️ Not a 401: that would make the assistant ask the merchant to sign in
    // again because our database was briefly away.
    console.error('[mcp] could not check the caller', String(err));
    return Response.json({ error: 'temporarily_unavailable' }, { status: 503, headers: CORS });
  }
  if (!caller) {
    const sent = req.headers.has('authorization');
    return Response.json({ error: 'unauthorized' }, {
      status: 401,
      headers: {
        ...CORS,
        'WWW-Authenticate': `Bearer ${sent ? 'error="invalid_token", ' : ''}resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp", scope="${AI_SCOPE}"`,
      },
    });
  }
  const server = aiServer(caller, origin);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined, enableJsonResponse: true, maxRequestBodySize: 256 * 1024,
  });
  await server.connect(transport);
  const res = await transport.handleRequest(req);
  for (const [k, v] of Object.entries(CORS)) res.headers.set(k, v);
  return res;
}

const notAllowed = () => new Response(null, { status: 405, headers: { ...CORS, Allow: 'POST, OPTIONS' } });
export const GET = notAllowed;
export const DELETE = notAllowed;
export const OPTIONS = () => new Response(null, { status: 204, headers: CORS });
