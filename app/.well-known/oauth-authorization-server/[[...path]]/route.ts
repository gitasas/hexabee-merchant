import { aiOrigin, CORS } from '@/lib/ai-auth';
import { AI_SCOPE } from '@/lib/ai-oauth';

export function GET(req: Request) {
  const origin = aiOrigin(req);
  return Response.json({
    issuer: origin,
    authorization_endpoint: `${origin}/oauth/authorize`,
    token_endpoint: `${origin}/oauth/token`,
    registration_endpoint: `${origin}/oauth/register`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    scopes_supported: [AI_SCOPE, 'offline_access'],
    authorization_response_iss_parameter_supported: true,
  }, { headers: CORS });
}
export const OPTIONS = () => new Response(null, { status: 204, headers: CORS });
