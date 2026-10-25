import { createBrowserClient } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/types/database";
import { getSupabaseEnv } from "./env";

let browserClient: SupabaseClient<Database> | undefined;

/**
 * Supabase client for Client Components. Shares the login session with the
 * server through cookies. One instance per tab.
 */
export function getSupabaseBrowserClient() {
  if (!browserClient) {
    const { url, anonKey } = getSupabaseEnv();
    browserClient = createBrowserClient<Database>(url, anonKey);
  }
  return browserClient;
}
