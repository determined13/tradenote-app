import "server-only";

import { redirect } from "next/navigation";
import { cache } from "react";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export type CurrentUser = {
  id: string;
  email: string;
};

/**
 * The signed-in user with an active license, plus a Supabase client acting
 * as them. Redirects to /masuk otherwise. Runs once per request.
 *
 * Call it at the start of every page section and Server Action that touches
 * user data. In a page it must be inside a <Suspense> boundary.
 */
export const requireUser = cache(async () => {
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.auth.getClaims();
  const claims = data?.claims;
  if (error || !claims?.sub) redirect("/masuk");

  const { data: licensed } = await supabase.rpc("has_active_license");
  if (!licensed) redirect("/masuk?lisensi=nonaktif");

  const user: CurrentUser = { id: claims.sub, email: String(claims.email ?? "") };
  return { user, supabase };
});
