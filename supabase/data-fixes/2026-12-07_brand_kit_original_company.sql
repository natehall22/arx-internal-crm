-- Brand kit for the ORIGINAL company (2026-12-07, Nathan: "ARX is treated like any subscriber company"). NOT APPLIED by the
-- builder: Nathan runs it, after migration 202612070060 (orgs.brand_kit).
--
-- WHAT: stores ARX's own document wording and artwork in ITS org row (orgs.brand_kit), exactly what the code printed for it from
-- bundled files until now: the built-in contract terms (installation / contingency / repair), the proposal PDF's warranties,
-- Ways to Pay page and insurance line, the appointment card words and sample marketer, the certificate signer, the /whats-new
-- screenshots flag, and two logos in ARX's own storage folder (the shield for printed documents, the report logo). After this, ARX
-- reads its kit like any other company; the code's original_brand fallback for documents is no longer used for it.
-- The JSON below is generated from lib/brand-kit-original.ts (originalBrandKitSeed) and kept equal by
-- lib/__tests__/brand-kit.test.ts; '__ORG__' becomes the org id.
--
-- BEFORE apply — upload the two logos (byte-identical copies of the bundled files) into ARX's folder of the `files` bucket:
--     npx tsx scripts/upload-original-brand-kit-logos.ts <org id>
--   (uploads public/brand/arx-shield.png → org/<org id>/logo-document.png and public/brand/arx-report-logo.png →
--    org/<org id>/logo-report.png, never overwriting). Apply refuses unless both objects exist with the bundled files' md5.
--
-- HOW THIS FILE RUNS (running it writes nothing to orgs):
--   1. Running the file (re)creates a backup table + functions in the private schema `release_backups`.
--   2. Preview (read-only): SELECT release_backups.brand_kit_original_company('<org id>', 'preview');
--   3. Apply:               SELECT release_backups.brand_kit_original_company('<org id>', 'apply');
--   4. Undo:                SELECT release_backups.undo_brand_kit_original_company('<org id>');
-- Apply refuses: a company not flagged original_brand (its wording must never reach another company), a company that already has a
-- kit, missing/wrong logo objects. It writes only while brand_kit is still NULL. Undo puts back the previous value (NULL) only while
-- brand_kit still equals what apply wrote; anything edited since is kept and reported.

CREATE SCHEMA IF NOT EXISTS release_backups;
REVOKE ALL ON SCHEMA release_backups FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN REVOKE ALL ON SCHEMA release_backups FROM anon; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN REVOKE ALL ON SCHEMA release_backups FROM authenticated; END IF;
END $$;

CREATE TABLE IF NOT EXISTS release_backups.brand_kit_original_company (
  run_id             uuid        NOT NULL PRIMARY KEY,
  org_id             uuid        NOT NULL,
  prev_brand_kit     jsonb       NULL,
  applied_brand_kit  jsonb       NOT NULL,
  applied_at         timestamptz NOT NULL DEFAULT now(),
  undone_at          timestamptz NULL
);

-- The kit, as text with '__ORG__' for the org id (generated; see the header).
CREATE OR REPLACE FUNCTION release_backups.brand_kit_original_company_json(p_org uuid)
RETURNS jsonb LANGUAGE sql IMMUTABLE AS $fn$
SELECT replace($kit$
{
  "version": 1,
  "contractTerms": {
    "installation": [
      {
        "title": "Section 1 — Scope Of Work",
        "content": [
          "1.1 ARX will furnish labor and materials necessary to perform the checked Scope of Work above, in a workmanlike manner, and in reasonable compliance with applicable North Carolina codes and permitting requirements.",
          "1.2 Standard Roof Replacement (if selected) generally includes: Tear-off and disposal of existing roofing materials. Underlayment, ice/water protection where code/conditions require, drip edge, flashings, and ventilation components as specified. Installation of new shingles/metal/roofing system per manufacturer instructions and code. Basic pipe boot/penetration flashing replacement as needed for the roofing system. Final cleanup and magnet sweep (see Section 8).",
          "1.3 Exclusions unless specifically included in writing: interior repairs (drywall/paint), mold remediation, structural framing/rafter repairs, electrical/HVAC, chimney/brick/masonry repairs, skylight interior trim, gutter guards, deck/porch repairs, and any work not expressly listed in this Agreement or a signed change order."
        ]
      },
      {
        "title": "Section 2 — Payment",
        "content": [
          "2.1 Final payment is due immediately upon Substantial Completion of the Work or upon approval of the completed scope by any insurance carrier, whichever occurs first. Customer's obligation to make final payment is not contingent upon receipt of insurance proceeds, recoverable depreciation, or supplemental payments.",
          "2.2 If any payment is not made when due, ARX may, upon written notice, suspend work until payment is received. Any unpaid balances may accrue interest at the rate of one and one-half percent (1.5%) per month or the maximum allowed by law, whichever is less. Customer agrees to pay reasonable costs of collection if amounts remain unpaid."
        ]
      },
      {
        "title": "Section 3 — Property Conditions and Project Assumptions",
        "content": [
          "3.1 Customer represents that, to the best of their knowledge, the Property is in reasonably suitable condition for the Work described in this Agreement and that no known structural defects, unsafe conditions, or code violations affecting the roofing system exist, except as disclosed to ARX in writing prior to execution of this Agreement.",
          "3.2 Customer acknowledges that roofing work is performed based on visual inspection and information reasonably available at the time of estimate. ARX is not responsible for pre-existing conditions, concealed defects, or conditions outside the Scope of Work that are not reasonably observable prior to commencement of the Work, including but not limited to deteriorated decking, framing issues, prior improper installations, or inadequate ventilation.",
          "3.3 Customer understands that roofing work may temporarily expose portions of the Property to the elements during installation. ARX will take reasonable measures to protect the Property while the Work is in progress; however, ARX is not responsible for damage caused by sudden or unforeseen weather events beyond ARX's control.",
          "3.4 Customer acknowledges that ARX does not guarantee the condition or performance of underlying structural components, decking, or prior construction not expressly included in the Scope of Work."
        ]
      },
      {
        "title": "Section 4 — Hidden Conditions, Decking, and Code Upgrades",
        "content": [
          "4.1 Roofing tear-off may reveal concealed damage or conditions not visible at the time of inspection (e.g., rotten decking, damaged flashing, multiple roof layers, inadequate ventilation, code-required items). These are outside the Base Scope unless specifically listed.",
          "4.2 Decking: Included Decking: First 3 sheets of 4'x8' OSB/plywood are included at no extra cost. Additional Decking, over the three sheets mentioned above, if needed at installation will be billed to customer via written change order. ARX will present documentation and obtain Customer approval before installing additional decking, except where immediate stabilization is required for safety or weather protection.",
          "4.3 If the permit authority, manufacturer instructions, or code require additional items (e.g., drip edge, starter strip, ventilation changes, ice/water coverage, flashing upgrades), Customer agrees these may be added via change order as necessary to complete a compliant installation."
        ]
      },
      {
        "title": "Section 5 — Change Orders",
        "content": [
          "5.1 Any work, materials, or price changes not included in the Base Scope must be documented in a written change order signed by both parties before proceeding, except as allowed in Section 4.2 for emergency stabilization.",
          "5.2 Change orders are due as stated on the change order; if not stated, they are due with the final payment.",
          "5.3 Any changes to the Scope of Work or price must be confirmed in a written change order signed by both parties. Verbal discussions or informal communications that are not incorporated into a written change order will not modify this Agreement."
        ]
      },
      {
        "title": "Section 6 — Scheduling, Delays, and Access",
        "content": [
          "6.1 Estimated dates are estimates only. Weather, permitting, inspections, supplier availability, and safety considerations may affect schedule. Delays caused by these factors do not constitute breach.",
          "6.2 Customer Access and Cooperation: Provide reasonable access to the work area, driveway, electrical power (if needed), and water (if needed). Secure pets and keep children away from the work area and debris. Identify sprinkler heads, invisible fences, septic components, and any known hazards before work begins.",
          "6.3 Customer is responsible for utilities and for notifying ARX of any special utility shutoffs or restrictions.",
          "6.4 Customer authorizes ARX to take photographs or videos of the Property before, during, and after the Work for documentation, quality control, warranty, insurance, and training purposes. Any use for marketing or promotional materials will not include personally identifying information without Customer consent.",
          "6.5 ARX may temporarily suspend work when necessary due to unsafe conditions, weather events, or protection of the Property. Such suspension will not constitute a breach of this Agreement."
        ]
      },
      {
        "title": "Section 7 — Permits, Inspections, and Compliance",
        "content": [
          "7.1 ARX will obtain required permits and schedule inspections when included/required. Permit/inspection fees are included in total project price.",
          "7.2 Customer is responsible for providing HOA approvals and any architectural guidelines unless explicitly included in writing.",
          "7.3 ARX may use qualified subcontractors and remains responsible for the contracted work."
        ]
      },
      {
        "title": "Section 8 — Job Site Protection, Cleanup, and Cosmetic Damage",
        "content": [
          "8.1 ARX will take reasonable steps to protect landscaping and exterior features; however, exterior construction can cause incidental impacts.",
          "8.2 ARX will remove project debris and perform a magnet sweep. Customer acknowledges that small nails/fasteners may remain despite reasonable efforts.",
          "8.3 ARX is not responsible for ordinary incidental/cosmetic impacts (e.g., scuffs, minor lawn divots, disturbed mulch) unless caused by ARX's gross negligence or willful misconduct.",
          "8.4 Customer acknowledges heavy vehicles/materials may affect asphalt, pavers, or decorative concrete; pre-existing cracks/settling may worsen."
        ]
      },
      {
        "title": "Section 9 — Warranties",
        "content": [
          "9.1 ARX warrants labor/workmanship against defects for five (5) years from the date of Substantial Completion. This covers installation-related defects only.",
          "9.2 ARX provides a one (1) year no-leak guarantee on ARX workmanship, conditioned on proper attic ventilation, drainage, and no third-party alterations.",
          "9.3 Roofing materials are warranted solely by their manufacturers. ARX makes no independent warranty regarding material performance beyond applicable manufacturer warranties. Copies are available upon request.",
          "9.4 Claims must be submitted in writing to info@arxroofing.com within ten (10) business days of discovery. ARX may inspect before performing warranty work."
        ]
      },
      {
        "title": "Section 10 — Warranty Exclusions",
        "content": [
          "Workmanship and leak warranties do not cover: Storm/Act of God events (hail, wind, lightning, tornado, heavy rain, hurricane, tree impact). Foot traffic, misuse, abuse, vandalism, or tampering by Customer or third parties. Improper attic ventilation, condensation, gutter/backflow issues, ice dams, or building movement/settlement. Pre-existing structural conditions, substrate failures, rotten rafters, sagging roof lines, or latent defects. Mold, mildew, algae, fungus, or moisture-related damage not directly caused by ARX workmanship. Normal wear and tear, fading, cosmetic changes, and minor waviness/telegraphing of decking irregularities. Damage caused by other trades, antennas/satellites, solar installers, HVAC work, or unapproved repairs. Roof penetrations, modifications, or attachments made by others, whether occurring before or after ARX's work."
        ]
      },
      {
        "title": "Section 11 — Insurance Claim Projects (If Applicable)",
        "content": [
          "11.1 Customer remains responsible for: (a) the deductible; (b) non-covered upgrades or exclusions; and (c) any amounts not paid by the carrier.",
          "11.2 If insurance funds are issued to Customer, Customer agrees to promptly endorse/submit those funds to ARX for completed work. Customer agrees that recoverable depreciation is considered payment for completed work once approved by the carrier and shall be promptly remitted to ARX.",
          "11.3 ARX will not waive deductibles or offer improper inducements. Customer agrees not to request such waivers."
        ]
      },
      {
        "title": "Section 12 — Termination and Ownership of Materials",
        "content": [
          "12.1 This Agreement begins on the signing date and ends upon completion and payment, unless terminated under this Section.",
          "12.2 If this is a home-solicitation sale or otherwise subject to a 3-business-day right to cancel, Customer may cancel as stated in the attached Notice of Cancellation.",
          "12.3 If Customer terminates after work begins, Customer will pay for work performed and costs incurred to date (labor, materials ordered, permits, disposal) less any amounts already paid.",
          "12.4 Once materials are delivered to the Property, risk of loss due to theft, vandalism, or weather generally transfers to Customer, except to the extent caused by ARX's negligence while materials are under ARX's control."
        ]
      },
      {
        "title": "Section 13 — Limitation of Liability",
        "content": [
          "13.1 ARX disclaims liability for damages resulting from misuse, abuse, unauthorized modifications/repairs, vandalism, or damage caused by Customer/third parties, or by fire, storms, or other Acts of God.",
          "13.2 To the fullest extent permitted by law, ARX will not be liable for indirect, incidental, special, consequential, or economic damages (including loss of use, lost profits, or diminution in value).",
          "13.3 ARX's total liability for any claim arising out of this Agreement will not exceed the amounts actually paid to ARX under this Agreement, except for damages caused by ARX's gross negligence or willful misconduct where such limitation is prohibited by law."
        ]
      },
      {
        "title": "Section 14 — Dispute Resolution; Attorneys' Fees",
        "content": [
          "14.1 The parties will first attempt to resolve disputes informally within ten (10) business days after written notice.",
          "14.2 Unless prohibited by law, any lawsuit must be filed in the state or federal courts located in or serving Cabarrus County, North Carolina.",
          "14.3 In any action to enforce this Agreement, the prevailing party may recover reasonable attorneys' fees and costs to the extent permitted by law."
        ]
      },
      {
        "title": "Section 15 — Entire Agreement; Signatures; Authority",
        "content": [
          "15.1 This Agreement (including exhibits/change orders) is the entire understanding and supersedes all prior discussions, proposals, and representations, whether oral or written.",
          "15.2 Any amendment must be in writing and signed by both parties.",
          "15.3 Customer acknowledges they are contracting with ARX Roofing & Exteriors LLC and that any salesperson/representative is acting as an authorized representative only to the extent of this written Agreement.",
          "15.4 If any provision is held unenforceable, the remaining provisions remain in effect.",
          "15.5 Signatures may be executed electronically and will be treated as original signatures."
        ]
      }
    ],
    "contingency": [
      "1. Purpose. Customer authorizes ARX to inspect, document, estimate, and communicate with the insurance carrier about exterior storm damage. This agreement does not authorize construction work.",
      "2. Contingency. Customer has no obligation to move forward unless the insurance carrier approves the claim and ARX accepts the approved scope and price.",
      "3. Contractor Selection. If the claim, scope, and price are approved, Customer agrees to use ARX for the approved exterior work, subject to a final Installation Agreement before construction starts.",
      "4. Customer Costs. Customer remains responsible for the deductible, upgrades, non-covered work, code items not paid by insurance, and signed change orders. ARX will not waive deductibles or offer improper inducements.",
      "5. Claim Help. ARX may provide photos, measurements, estimates, supplements, and meeting support. ARX is not a public adjuster and does not decide coverage.",
      "6. No Construction Start. Materials are not ordered and work does not start until the final Installation Agreement is signed.",
      "7. Cancellation. Customer may cancel within any required 3-business-day cancellation period and before the final Installation Agreement. If Customer asks ARX to incur outside costs, Customer will reimburse documented costs.",
      "8. Photos And Communication. Customer authorizes ARX to take photos/video for claim documentation, quality control, training, and project records."
    ],
    "repair": [
      "1. Only the work and price on this page count. That can be roofing, gutters, siding, or other repairs—whatever is listed. Not a whole new roof or whole building unless we say so in writing.",
      "2. Anything not listed needs a written change order before we do it.",
      "3. ARX only stands behind the work ARX does here—not old damage, hidden issues, other parts of the home, or other companies' work.",
      "4. Dates are approximate. Rain, supplies, permits, or access can slow things down.",
      "5. You pay what this page says. With insurance, you still pay deductible, upgrades, and what insurance does not pay unless we agree in writing.",
      "6. You let us into the work area. We may take photos or measurements for the job and our files.",
      "7. Signing on a phone or computer still counts."
    ]
  },
  "proposalCopy": {
    "warranties": [
      "5-Year Workmanship Warranty",
      "1-Year No-Leak Guarantee",
      "25-Year Manufacturer Warranty",
      "6-Month Post-Installation Checkup",
      "12-Month Roof Inspection"
    ],
    "waysToPay": {
      "title": "Ways to Pay",
      "subtitle": "One project, flexible ways to pay — choose what works for you",
      "options": [
        {
          "id": "full",
          "headline": "Pay in full",
          "body": "Pay by cash or check. Simple, fast, and nothing to apply for."
        },
        {
          "id": "financing",
          "headline": "Monthly payment plans",
          "body": "Get your roof now and pay monthly over time if you qualify — including a 12-month no-payment option. No prepayment penalty, so pay it off early anytime."
        },
        {
          "id": "insurance",
          "headline": "Insurance claim",
          "body": "Storm damage? Your homeowner's insurance may help pay for your new roof. We document everything with photos and a written scope and walk you through the claim from start to finish."
        },
        {
          "id": "combined",
          "headline": "Mix and match",
          "body": "Use any combination. If insurance doesn't cover the whole project — your deductible or upgrades — pay the rest in full or with a payment plan."
        }
      ],
      "closing": "Same Quality, However You Pay",
      "closingSubtext": "Every option gets the same materials, the same crew standards, and the same final walkthrough.",
      "disclaimer": "Financing through third-party lenders, subject to credit approval; exact terms come from the lender at application. Not a credit offer. How you pay does not change the Total Investment on the next page."
    },
    "insuranceNote": "Insurance coverage decisions are made by the carrier. {company} can assist throughout the process."
  },
  "printCard": {
    "cardTagline": "Free Inspection",
    "cardRole": "Roofing Specialist",
    "sampleMarketer": {
      "name": "Alex Nunez",
      "phone": "704-437-9875"
    }
  },
  "certificateSigner": "Nathan Hall",
  "documentLogo": "org/__ORG__/logo-document.png",
  "reportLogo": "org/__ORG__/logo-report.png",
  "whatsNewShots": true
}
$kit$, '__ORG__', p_org::text)::jsonb
$fn$;

CREATE OR REPLACE FUNCTION release_backups.brand_kit_original_company(p_org uuid, p_mode text DEFAULT 'preview')
RETURNS jsonb LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_run uuid := gen_random_uuid();
  v_kit jsonb;
  v_prev jsonb;
  v_original boolean;
  v_logos jsonb;
  v_logos_ok boolean;
BEGIN
  IF p_org IS NULL THEN RAISE EXCEPTION 'one company per run: pass the org id'; END IF;
  IF p_mode NOT IN ('preview', 'apply') THEN RAISE EXCEPTION 'mode must be preview or apply'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('public.orgs') AND attname = 'brand_kit' AND NOT attisdropped
  ) THEN RAISE EXCEPTION 'apply migration 202612070060 (orgs.brand_kit) first'; END IF;

  SELECT o.brand_kit, o.original_brand INTO v_prev, v_original FROM orgs o WHERE o.id = p_org;
  IF NOT FOUND THEN RAISE EXCEPTION 'company not found'; END IF;
  IF v_original IS DISTINCT FROM TRUE THEN RAISE EXCEPTION 'this company is not the original company (orgs.original_brand): its wording must never reach another company'; END IF;

  v_kit := release_backups.brand_kit_original_company_json(p_org);

  -- Both logos must be in this company's own folder, byte-identical to the bundled files (md5 = eTag of a single-part upload).
  SELECT jsonb_agg(jsonb_build_object('object', w.name, 'expected_md5', w.md5,
                                      'found_md5', trim(both '"' from o.metadata->>'eTag'),
                                      'ok', trim(both '"' from o.metadata->>'eTag') = w.md5)),
         bool_and(COALESCE(trim(both '"' from o.metadata->>'eTag') = w.md5, false))
    INTO v_logos, v_logos_ok
    FROM (VALUES ('org/' || p_org || '/logo-document.png', 'ae2ee44ceb87db7e552f95cdd8def642'),
                 ('org/' || p_org || '/logo-report.png',   'c85f4cb8ac42d6146f8fc1670af001b5')) AS w(name, md5)
    LEFT JOIN storage.objects o ON o.bucket_id = 'files' AND o.name = w.name;

  IF p_mode = 'preview' THEN
    RETURN jsonb_build_object('mode', 'preview', 'org', p_org, 'previous', v_prev, 'would_apply', v_prev IS NULL AND v_logos_ok,
                              'already_has_kit', v_prev IS NOT NULL, 'logos', v_logos,
                              'kit_keys', (SELECT jsonb_agg(k ORDER BY k) FROM jsonb_object_keys(v_kit) k),
                              'installation_sections', jsonb_array_length(v_kit->'contractTerms'->'installation'),
                              'kit_bytes', length(v_kit::text));
  END IF;

  IF v_prev IS NOT NULL THEN RAISE EXCEPTION 'this company already has a brand kit; nothing changed (undo first to re-seed)'; END IF;
  IF NOT v_logos_ok THEN RAISE EXCEPTION 'logos missing or not the bundled files: run scripts/upload-original-brand-kit-logos.ts first (%)', v_logos; END IF;

  UPDATE orgs SET brand_kit = v_kit WHERE id = p_org AND brand_kit IS NULL AND original_brand = TRUE;
  IF NOT FOUND THEN RAISE EXCEPTION 'the company changed since the checks above; nothing changed'; END IF;
  INSERT INTO release_backups.brand_kit_original_company (run_id, org_id, prev_brand_kit, applied_brand_kit)
  VALUES (v_run, p_org, v_prev, v_kit);
  RETURN jsonb_build_object('mode', 'apply', 'run_id', v_run, 'org', p_org, 'previous', v_prev, 'applied_bytes', length(v_kit::text));
END;
$$;

CREATE OR REPLACE FUNCTION release_backups.undo_brand_kit_original_company(p_org uuid)
RETURNS jsonb LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  b release_backups.brand_kit_original_company%ROWTYPE;
BEGIN
  IF p_org IS NULL THEN RAISE EXCEPTION 'pass the org id'; END IF;
  SELECT * INTO b FROM release_backups.brand_kit_original_company
   WHERE org_id = p_org AND undone_at IS NULL ORDER BY applied_at DESC LIMIT 1;
  IF NOT FOUND THEN RETURN jsonb_build_object('mode', 'undo', 'org', p_org, 'undone', false, 'reason', 'no applied run to undo'); END IF;

  UPDATE orgs SET brand_kit = b.prev_brand_kit WHERE id = p_org AND brand_kit = b.applied_brand_kit;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('mode', 'undo', 'org', p_org, 'run_id', b.run_id, 'undone', false,
                              'reason', 'brand_kit was changed after apply; kept as it is');
  END IF;
  UPDATE release_backups.brand_kit_original_company SET undone_at = now() WHERE run_id = b.run_id;
  -- The two logo objects stay in storage (nothing is ever deleted); with brand_kit back to NULL nothing reads them.
  RETURN jsonb_build_object('mode', 'undo', 'org', p_org, 'run_id', b.run_id, 'undone', true, 'restored', b.prev_brand_kit);
END;
$$;

REVOKE ALL ON TABLE release_backups.brand_kit_original_company FROM PUBLIC;
REVOKE ALL ON FUNCTION release_backups.brand_kit_original_company_json(uuid), release_backups.brand_kit_original_company(uuid, text), release_backups.undo_brand_kit_original_company(uuid) FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE release_backups.brand_kit_original_company FROM anon;
    REVOKE ALL ON FUNCTION release_backups.brand_kit_original_company_json(uuid), release_backups.brand_kit_original_company(uuid, text), release_backups.undo_brand_kit_original_company(uuid) FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE release_backups.brand_kit_original_company FROM authenticated;
    REVOKE ALL ON FUNCTION release_backups.brand_kit_original_company_json(uuid), release_backups.brand_kit_original_company(uuid, text), release_backups.undo_brand_kit_original_company(uuid) FROM authenticated;
  END IF;
END $$;
