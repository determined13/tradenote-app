// Manage licenses from the terminal.
//   npm run license -- add buyer@email.com ["Product name"] [--kirim]
//   npm run license -- send buyer@email.com      (email the key again)
//   npm run license -- send-pending              (email every active key not sent yet)
//   npm run license -- list
//   npm run license -- revoke buyer@email.com
//   npm run license -- activate buyer@email.com
import { createClient } from "@supabase/supabase-js";
import { sendLicenseEmail } from "../lib/email/license-email.ts";
import { generateLicenseKey, normalizeEmail } from "../lib/license-key.ts";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !serviceKey) {
  console.error("Need NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in .env.local");
  process.exit(1);
}
const db = createClient(url, serviceKey, { auth: { persistSession: false } });

const args = process.argv.slice(2);
const sendFlag = args.includes("--kirim");
const [command, arg, product] = args.filter((a) => a !== "--kirim");

async function emailKey(license) {
  const sent = await sendLicenseEmail({
    to: license.email,
    licenseKey: license.license_key,
    product: license.product,
    // A fresh idempotency key, so a manual resend is really sent again.
    licenseId: `${license.id}-${Date.now()}`,
  });
  if (!sent.ok) throw new Error(`Email not sent: ${sent.error}`);
  await db.from("licenses").update({ key_emailed_at: new Date().toISOString() }).eq("id", license.id);
  console.log(`  email sent to ${license.email}`);
}

async function main() {
  switch (command) {
    case "add": {
      if (!arg) throw new Error("Usage: add <email> [product] [--kirim]");
      const row = { email: normalizeEmail(arg), license_key: generateLicenseKey(), product: product ?? null };
      const { data, error } = await db.from("licenses").insert(row).select("id, email, license_key, product").single();
      if (error) throw error;
      console.log(`License created\n  email: ${data.email}\n  key:   ${data.license_key}`);
      if (sendFlag) await emailKey(data);
      break;
    }
    case "send": {
      if (!arg) throw new Error("Usage: send <email>");
      const { data, error } = await db
        .from("licenses")
        .select("id, email, license_key, product")
        .eq("email", normalizeEmail(arg))
        .eq("status", "active")
        .order("created_at", { ascending: false });
      if (error) throw error;
      if (!data.length) throw new Error(`No active license for ${arg}`);
      for (const license of data) await emailKey(license);
      break;
    }
    case "send-pending": {
      const { data, error } = await db
        .from("licenses")
        .select("id, email, license_key, product")
        .eq("status", "active")
        .is("key_emailed_at", null)
        .order("created_at", { ascending: true });
      if (error) throw error;
      if (!data.length) console.log("No unsent license keys.");
      for (const license of data) await emailKey(license);
      break;
    }
    case "list": {
      const { data, error } = await db
        .from("licenses")
        .select("email, license_key, status, source, product, key_emailed_at, last_login_at")
        .order("created_at", { ascending: false })
        .limit(200);
      if (error) throw error;
      console.table(data);
      break;
    }
    case "revoke":
    case "activate": {
      if (!arg) throw new Error(`Usage: ${command} <email>`);
      const status = command === "revoke" ? "revoked" : "active";
      const { data, error } = await db
        .from("licenses")
        .update({ status })
        .eq("email", normalizeEmail(arg))
        .select("license_key");
      if (error) throw error;
      console.log(`${data.length} license(s) set to ${status}`);
      break;
    }
    default:
      console.log("Commands: add <email> [product] [--kirim] | send <email> | send-pending | list | revoke <email> | activate <email>");
  }
}

main().catch((error) => {
  console.error(error.message ?? error);
  process.exit(1);
});
