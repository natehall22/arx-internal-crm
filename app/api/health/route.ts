import { NextResponse } from "next/server";

import { aiDoorHealth } from "@/lib/ai/door";
import { platformOrgId } from "@/lib/company-host";
import { requireAuthApi } from "@/lib/auth";
import { verifyCronSecret } from "@/lib/cron-auth";
import { isOrgSuperuserRoleSlug } from "@/lib/org-role-constants";
import { isSuperAdmin } from "@/lib/super-admin";
import { createServiceClient } from "@/lib/supabase/service";
import { platformOrgProblems } from "@/lib/support/staff";

export const dynamic = "force-dynamic";

/** True/false when the database answers; null when it cannot be asked (never fails the health check itself). */
async function columnReady(table: string, column: string): Promise<boolean | null> {
  try {
    if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) return null;
    const { error } = await createServiceClient().from(table).select(column).limit(0);
    if (!error) return true;
    return /does not exist|schema cache|not found/i.test(error.message) ? false : null;
  } catch {
    return null;
  }
}

/** The platform org check (lib/support/staff.ts); never fails the health check itself. */
async function platformOrgCheck(): Promise<string[]> {
  try {
    if (!platformOrgId()) return [];
    return await platformOrgProblems(createServiceClient());
  } catch {
    return ["unreadable"];
  }
}

/** A signed-in admin / owner (the AI door's detail is not public). Never throws. */
async function signedInAdmin(): Promise<boolean> {
  try {
    const { profile } = await requireAuthApi();
    return isOrgSuperuserRoleSlug(profile.role) || isSuperAdmin(profile);
  } catch {
    return false;
  }
}

export async function GET(request: Request) {
  // The schema block queries the database and says which release migrations are applied: only for a caller holding CRON_SECRET
  // (smoke test / deploy check). Everyone else gets the static answer, as before.
  const authorised = Boolean(process.env.CRON_SECRET) && verifyCronSecret(request) === null;
  const [threads, payroll, aiSpend, platformOrg] = authorised
    ? await Promise.all([columnReady("activities", "audience"), columnReady("payroll_periods", "units_frozen_at"), columnReady("ai_spend_month", "spent_microusd"), platformOrgCheck()])
    : [undefined, undefined, undefined, undefined];
  return NextResponse.json({
    ok: true,
    supabase: Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL),
    maps: Boolean(process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY),
    openai: Boolean(process.env.OPENAI_API_KEY),
    serviceRole: Boolean(process.env.SUPABASE_SERVICE_ROLE_KEY),
    // Release migrations present in the database this deploy talks to (true / false / null = could not tell).
    ...(authorised ? { schema: { threads, payrollAtomicApprove: payroll, aiDoorSpend: aiSpend } } : {}),
    // The platform org behind hq (env PLATFORM_ORG_ID): [] = fine or off; anything else is also logged loudly.
    ...(authorised ? { platformOrg: { ok: (platformOrg ?? []).length === 0, problems: platformOrg ?? [] } } : {}),
    // The AI door (lib/ai/door.ts): kill switch and provider key present. Only for the deploy check or a signed-in admin.
    ...(authorised || (await signedInAdmin()) ? { ai: aiDoorHealth() } : {}),
  });
}
