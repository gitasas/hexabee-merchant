import { aiOrigin, CORS } from '@/lib/ai-auth';
import { AI_SCOPE } from '@/lib/ai-oauth';

export function GET(req: Request) {
  const origin = aiOrigin(req);
  return Response.json({
    resource: `${origin}/mcp`, resource_name: 'HexaBee',
    authorization_servers: [origin], scopes_supported: [AI_SCOPE], bearer_methods_supported: ['header'],
  }, { headers: CORS });
}
export const OPTIONS = () => new Response(null, { status: 204, headers: CORS });
