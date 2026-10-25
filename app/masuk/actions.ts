"use server";

import type { EmailOtpType } from "@supabase/supabase-js";
import { redirect } from "next/navigation";
import { z } from "zod";
import { normalizeEmail, normalizeLicenseKey } from "@/lib/license-key";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export type LoginState = { error?: string; email?: string; licenseKey?: string };

const SERVER_ERROR = "Server sedang bermasalah. Coba lagi sebentar lagi.";

export async function masuk(_prev: LoginState, formData: FormData): Promise<LoginState> {
  const email = normalizeEmail(String(formData.get("email") ?? ""));
  const licenseKey = normalizeLicenseKey(String(formData.get("license_key") ?? ""));

  if (!z.email().safeParse(email).success || licenseKey.length < 6) {
    return { error: "Isi email pembelian dan license key dengan benar.", email, licenseKey };
  }

  let admin;
  try {
    admin = createSupabaseAdminClient();
  } catch (configError) {
    console.error(configError);
    return { error: SERVER_ERROR, email, licenseKey };
  }
  const { data: license, error } = await admin
    .from("licenses")
    .select("id, user_id, status, activated_at")
    .eq("email", email)
    .eq("license_key", licenseKey)
    .maybeSingle();

  if (error) {
    console.error("License lookup failed", error);
    return { error: SERVER_ERROR, email, licenseKey };
  }
  if (!license) return { error: "Email atau license key tidak cocok.", email, licenseKey };
  if (license.status !== "active") {
    return { error: "Lisensi ini sudah tidak aktif. Hubungi admin.", email, licenseKey };
  }

  // Make sure a Supabase account exists for this email. "Already exists" is fine.
  const created = await admin.auth.admin.createUser({ email, email_confirm: true });
  if (created.error && created.error.code !== "email_exists") {
    console.error("Create user failed", created.error);
    return { error: SERVER_ERROR, email, licenseKey };
  }

  // Sign in without sending an email: create a one-time login token on the
  // server and redeem it right away, which sets the session cookies.
  const { data: link, error: linkError } = await admin.auth.admin.generateLink({
    type: "magiclink",
    email,
  });
  if (linkError || !link?.user) {
    console.error("Generate link failed", linkError);
    return { error: SERVER_ERROR, email, licenseKey };
  }
  if (license.user_id && license.user_id !== link.user.id) {
    return { error: "Lisensi ini sudah terhubung ke akun lain. Hubungi admin.", email, licenseKey };
  }

  const supabase = await createSupabaseServerClient();
  const { error: otpError } = await supabase.auth.verifyOtp({
    type: link.properties.verification_type as EmailOtpType,
    token_hash: link.properties.hashed_token,
  });
  if (otpError) {
    console.error("Verify login token failed", otpError);
    return { error: SERVER_ERROR, email, licenseKey };
  }

  const now = new Date().toISOString();
  await admin
    .from("licenses")
    .update({ user_id: link.user.id, activated_at: license.activated_at ?? now, last_login_at: now })
    .eq("id", license.id);

  redirect("/");
}

export async function keluar() {
  const supabase = await createSupabaseServerClient();
  await supabase.auth.signOut();
  redirect("/masuk");
}
