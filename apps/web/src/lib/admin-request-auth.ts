import { createServerClient } from '@supabase/ssr';
import { createClient } from '@supabase/supabase-js';
import { cookies } from 'next/headers';

import { createServiceClient, type TypedSupabaseClient } from '@ironcloud/db';

import { isAdminRole } from '@/config/auth';
import { getServerSupabaseEnv } from '@/lib/server-env';

export type AdminRequestAuth =
  | { ok: true; userId: string; admin: TypedSupabaseClient }
  | { ok: false; status: number; error: string };

/** Cookie or Bearer session, then ops_admin / super_admin. Same check as the tRPC admin context. */
export async function requireAdminRequest(req: Request): Promise<AdminRequestAuth> {
  const { url, anonKey, serviceRoleKey, missing } = getServerSupabaseEnv();
  if (missing.length > 0) {
    return { ok: false, status: 500, error: 'Server is not configured.' };
  }

  const token = req.headers.get('authorization')?.replace(/^Bearer\s+/i, '')?.trim();
  let userId: string | null = null;

  if (token) {
    const authClient = createClient(url, anonKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const { data } = await authClient.auth.getUser(token);
    userId = data.user?.id ?? null;
  }

  if (!userId) {
    const cookieStore = await cookies();
    const supabase = createServerClient(url, anonKey, {
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll() {
          // Read-only lookup.
        },
      },
    });
    const { data } = await supabase.auth.getUser();
    userId = data.user?.id ?? null;
  }

  if (!userId) {
    return { ok: false, status: 401, error: 'Sign in required.' };
  }

  const admin = createServiceClient(url, serviceRoleKey);
  const { data: profile } = await admin
    .from('profiles')
    .select('role')
    .eq('id', userId)
    .maybeSingle();

  const role = (profile as { role?: string } | null)?.role ?? '';
  if (!isAdminRole(role)) {
    return { ok: false, status: 403, error: 'Admin access required.' };
  }

  return { ok: true, userId, admin };
}
