import type { NextRequest } from 'next/server';
import { authenticate } from '@/lib/api-auth';
import { messagesRoute } from '@/lib/inbox';
import { createAdminSupabase } from '@/lib/supabase';

export const dynamic = 'force-dynamic';

/**
 * The signed-in user's inbox (@profullstack/messages).
 *
 * GET  /api/messages                              { messages, unread, signedIn }
 * POST /api/messages  { action: 'read', id }      mark one read
 * POST /api/messages  { action: 'dismiss', id }   hide it for good
 * POST /api/messages  { action: 'read_all' }
 *
 * 401 signed out. Product announcements arrive here as broadcasts; the bell
 * in the app's nav (<pf-inbox>) shows the newest unread one after sign-in.
 */
const handle = (req: NextRequest) =>
  messagesRoute(createAdminSupabase(), async () => (await authenticate(req))?.userId ?? null)(req);

export const GET = handle;
export const POST = handle;
