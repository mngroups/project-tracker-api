import type { Db } from "../../db/client.js";
import {
  type IntakeRow,
  LEAD_PLATFORMS,
  LEAD_SOURCES,
  type LeadRow,
} from "../../db/schema/index.js";
import { formatWib } from "../calendar/slots.js";
import { markWon, STAGE_LABELS } from "./link.js";
import { createLeadsRepository, type LeadsRepository } from "./repository.js";

type Log = { error(obj: object, msg: string): void };
type Stage = LeadRow["stage"];

const SYSTEM = { createdBy: "system", createdByName: "Sistem" } as const;
/** Automatic events only move a lead forward, never back from a later stage. */
const BEFORE_DISCOVERY: readonly Stage[] = ["new", "contacted"];
const BEFORE_BOOKING: readonly Stage[] = ["new", "contacted", "discovery_done"];

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const oneOf = <T extends string>(list: readonly T[], v: unknown): T | null =>
  list.find((x) => x === v) ?? null;

/**
 * What intake events do to the "Calon client" pipeline. Every hook catches and logs its own
 * errors (ids only, never contact details): a lead problem must not break a submit, a booking,
 * a rejection or an approval.
 */
export function createLeadHooks(deps: { db: Db; log?: Log }) {
  const { db } = deps;
  const report = (ids: object, err: unknown, what: string) => {
    const info = { ...ids, err: (err as Error)?.name ?? "unknown" };
    if (deps.log) deps.log.error(info, what);
    else console.error(what, info);
  };

  /** Runs `fn` atomically (in a savepoint when `tx` is given) and swallows any failure. */
  async function guarded(
    what: string,
    ids: object,
    fn: (repo: LeadsRepository) => Promise<void>,
    tx?: Db
  ): Promise<void> {
    try {
      await (tx ?? db).transaction(async (t) => fn(createLeadsRepository(t as unknown as Db)));
    } catch (err) {
      report(ids, err, what);
    }
  }

  async function note(
    repo: LeadsRepository,
    orgId: string,
    leadId: string,
    body: string,
    stage: Stage
  ) {
    await repo.insertActivity({ orgId, leadId, kind: "system", stage, body, ...SYSTEM });
  }

  /** Moves the lead to `to` when it is in one of `from`, and records the change. Always bumps updatedAt. */
  async function advance(
    repo: LeadsRepository,
    lead: LeadRow,
    from: readonly Stage[],
    to: Stage
  ): Promise<void> {
    if (!from.includes(lead.stage)) {
      await repo.updateLead(lead.orgId, lead.id, {});
      return;
    }
    await repo.updateLead(lead.orgId, lead.id, { stage: to });
    await repo.insertActivity({
      orgId: lead.orgId,
      leadId: lead.id,
      kind: "stage_change",
      stage: to,
      body: `Tahap: ${STAGE_LABELS[lead.stage]} → ${STAGE_LABELS[to]}`,
      ...SYSTEM,
    });
  }

  async function createFor(repo: LeadsRepository, intake: IntakeRow, source: LeadRow["source"]) {
    const a = intake.answers;
    const platform = oneOf(LEAD_PLATFORMS, a.platform);
    return repo.insertLead({
      orgId: intake.orgId,
      name: (intake.contactName || intake.companyName || "Tanpa nama").slice(0, 100),
      businessName: intake.companyName.slice(0, 150),
      whatsapp: intake.contactPhone.slice(0, 30),
      email: intake.contactEmail.slice(0, 254),
      source,
      services: intake.services,
      platform,
      createdBy: "system",
    });
  }

  return {
    /** A calon project was submitted: link it to a lead, or create one. */
    async onIntakeSubmitted(orgId: string, intakeId: string): Promise<void> {
      await guarded("lead hook failed: submitted", { orgId, intakeId }, async (repo) => {
        const intake = await repo.findIntake(orgId, intakeId);
        if (!intake) return;

        if (intake.formVersion === "website-lead-v1") {
          const lead = await createFor(repo, intake, "website");
          await repo.linkIntake(orgId, intakeId, lead.id);
          await note(repo, orgId, lead.id, "Masuk dari form website", lead.stage);
          return;
        }

        let lead: LeadRow | null = intake.leadId
          ? ((await repo.find(orgId, intake.leadId)) ?? null)
          : null;
        if (!lead) {
          lead = await repo.findOpenLeadByContact(orgId, intake.contactEmail, intake.contactPhone);
          if (!lead) {
            const earlier = await repo.findClosedLeadByContact(
              orgId,
              intake.contactEmail,
              intake.contactPhone
            );
            lead = await createFor(
              repo,
              intake,
              oneOf(LEAD_SOURCES, str(intake.answers.how_found)) ?? "lainnya"
            );
            // Decision 4: a returning person gets a fresh lead that points back at the closed one.
            if (earlier) {
              await note(
                repo,
                orgId,
                lead.id,
                `Pernah jadi calon client sebelumnya (${STAGE_LABELS[earlier.stage]})`,
                lead.stage
              );
            }
          }
          await repo.linkIntake(orgId, intakeId, lead.id);
        }
        if (!lead) return;
        if (intake.formVersion === "booking-v1") {
          // A booking is not a discovery: the slot (if any) moves the lead via onBooked, and
          // without one Marketing schedules it by hand from the day/time preferences.
          const body = intake.meetingStart
            ? "Booking discovery lewat link booking"
            : "Booking discovery lewat link booking (jadwal belum dipilih)";
          await note(repo, orgId, lead.id, body, lead.stage);
          return;
        }
        await note(repo, orgId, lead.id, "Mengisi formulir discovery", lead.stage);
        // With a booking, the booking hook sets "dijadwalkan" instead.
        await advance(repo, lead, intake.meetingStart ? [] : BEFORE_DISCOVERY, "discovery_done");
      });
    },

    /** A discovery slot was chosen: the lead is scheduled (never pulled back from a later stage). */
    async onBooked(orgId: string, intakeId: string, start: Date): Promise<void> {
      await guarded("lead hook failed: booked", { orgId, intakeId }, async (repo) => {
        const intake = await repo.findIntake(orgId, intakeId);
        const lead = intake?.leadId ? await repo.find(orgId, intake.leadId) : null;
        if (!lead) return;
        await note(repo, orgId, lead.id, `Discovery dijadwalkan ${formatWib(start)}`, lead.stage);
        await advance(repo, lead, BEFORE_BOOKING, "discovery_scheduled");
      });
    },

    /**
     * The intake became a project. With `tx` it runs in a savepoint of the approve transaction:
     * a lead failure is logged and the approve still stands.
     */
    async onApproved(orgId: string, intakeId: string, projectId: string, tx?: Db): Promise<void> {
      await guarded(
        "lead hook failed: approved",
        { orgId, intakeId, projectId },
        async (repo) => {
          const intake = await repo.findIntake(orgId, intakeId);
          const lead = intake?.leadId ? await repo.find(orgId, intake.leadId) : null;
          if (!lead) return;
          const code = await repo.projectCode(orgId, projectId);
          await markWon(repo, lead, { id: projectId, code }, SYSTEM);
        },
        tx
      );
    },

    /** The intake was rejected: the stage stays, Marketing decides what to do with the lead. */
    async onRejected(orgId: string, intakeId: string, reason: string): Promise<void> {
      await guarded("lead hook failed: rejected", { orgId, intakeId }, async (repo) => {
        const intake = await repo.findIntake(orgId, intakeId);
        const lead = intake?.leadId ? await repo.find(orgId, intake.leadId) : null;
        if (!lead) return;
        await note(repo, orgId, lead.id, `Formulir ditolak: ${reason}`, lead.stage);
      });
    },
  };
}

export type LeadHooks = ReturnType<typeof createLeadHooks>;
