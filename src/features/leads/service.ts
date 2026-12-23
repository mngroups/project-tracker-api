import { AppError } from "@mono/server-kit";
import type { Caller } from "../../auth-context.js";
import type { LeadActivityRow } from "../../db/schema/index.js";
import type { IntakesService } from "../intakes/service.js";
import { STAGE_LABELS } from "./link.js";
import type { LeadListRow, LeadPatch, LeadsRepository } from "./repository.js";
import type {
  CreateBody,
  InviteResult,
  LeadDetail,
  LeadList,
  LeadSummary,
  ListQuery,
  NoteBody,
  PatchBody,
} from "./schema.js";

export const MESSAGES_LEADS = {
  notFound: "Calon client tidak ditemukan",
  lostReasonRequired: "Alasan batal wajib diisi",
} as const;

export { STAGE_LABELS };

const iso = (d: Date | null) => d?.toISOString() ?? null;

const summary = (r: LeadListRow): LeadSummary => ({
  id: r.id,
  name: r.name,
  business_name: r.businessName,
  whatsapp: r.whatsapp,
  email: r.email,
  source: r.source,
  platform: r.platform,
  stage: r.stage,
  owner_name: r.ownerName,
  next_follow_up_on: r.nextFollowUpOn,
  due: r.due,
  updated_at: r.updatedAt.toISOString(),
});

const activity = (a: LeadActivityRow) => ({
  id: a.id,
  kind: a.kind,
  stage: a.stage,
  body: a.body,
  created_by: a.createdBy,
  created_by_name: a.createdByName,
  created_at: a.createdAt.toISOString(),
});

/** Business logic of the "Calon client" pipeline: no Fastify, no SQL. */
export function createLeadsService(
  repo: LeadsRepository,
  intakes: Pick<IntakesService, "createLink">,
  opts: { appUrl?: string } = {}
) {
  const notFound = () => new AppError(404, MESSAGES_LEADS.notFound);
  const mustFind = async (caller: Caller, id: string) => {
    const lead = await repo.find(caller.orgId, id);
    if (!lead) throw notFound();
    return lead;
  };
  const log = (
    caller: Caller,
    leadId: string,
    kind: LeadActivityRow["kind"],
    body: string,
    stage: LeadActivityRow["stage"]
  ) =>
    repo.insertActivity({
      orgId: caller.orgId,
      leadId,
      kind,
      stage,
      body,
      createdBy: caller.userId,
      createdByName: caller.userName,
    });

  const detail = async (caller: Caller, id: string): Promise<LeadDetail> => {
    const lead = await mustFind(caller, id);
    const [activities, intakes, projectCode] = await Promise.all([
      repo.activities(caller.orgId, id),
      repo.intakesOf(caller.orgId, id),
      lead.projectId ? repo.projectCode(caller.orgId, lead.projectId) : null,
    ]);
    return {
      ...summary(lead),
      services: lead.services,
      lost_reason: lead.lostReason,
      notes: lead.notes,
      owner_id: lead.ownerId,
      project_id: lead.projectId,
      project_code: projectCode,
      created_at: lead.createdAt.toISOString(),
      activities: activities.map(activity),
      intakes: intakes.map((i) => ({
        id: i.id,
        status: i.status,
        form_version: i.formVersion,
        submitted_at: iso(i.submittedAt),
        meeting_start: iso(i.meetingStart),
        booking_status: i.bookingStatus,
      })),
    };
  };

  return {
    detail,

    async list(caller: Caller, q: ListQuery): Promise<LeadList> {
      const rows = await repo.list(caller.orgId, {
        stage: q.stage,
        ownerId: q.owner === "me" ? caller.userId : undefined,
        due: q.due === "1",
        q: q.q || undefined,
      });
      return { items: rows.map(summary) };
    },

    async create(caller: Caller, body: CreateBody): Promise<LeadDetail> {
      const lead = await repo.insertLead({
        orgId: caller.orgId,
        name: body.name,
        businessName: body.business_name ?? "",
        whatsapp: body.whatsapp ?? "",
        email: body.email ?? "",
        source: body.source,
        services: body.services ?? [],
        platform: body.platform ?? null,
        nextFollowUpOn: body.next_follow_up_on ?? null,
        ownerId: caller.userId,
        ownerName: caller.userName,
        createdBy: caller.userId,
      });
      await log(caller, lead.id, "system", "Calon client dibuat", lead.stage);
      return detail(caller, lead.id);
    },

    async update(caller: Caller, id: string, body: PatchBody): Promise<LeadDetail> {
      const lead = await mustFind(caller, id);
      const patch: LeadPatch = {};
      if (body.name !== undefined) patch.name = body.name;
      if (body.business_name !== undefined) patch.businessName = body.business_name;
      if (body.whatsapp !== undefined) patch.whatsapp = body.whatsapp;
      if (body.email !== undefined) patch.email = body.email;
      if (body.source !== undefined) patch.source = body.source;
      if (body.services !== undefined) patch.services = body.services;
      if (body.platform !== undefined) patch.platform = body.platform;
      if (body.next_follow_up_on !== undefined) patch.nextFollowUpOn = body.next_follow_up_on;
      if (body.notes !== undefined) patch.notes = body.notes;

      const stage = body.stage ?? lead.stage;
      if (stage === "lost") {
        const reason = (body.lost_reason ?? lead.lostReason ?? "").trim();
        if (!reason) throw new AppError(422, MESSAGES_LEADS.lostReasonRequired);
        patch.lostReason = reason;
      } else {
        patch.lostReason = null;
      }
      patch.stage = stage;

      if (!(await repo.updateLead(caller.orgId, id, patch))) throw notFound();
      if (stage !== lead.stage) {
        const reason = stage === "lost" ? ` — ${patch.lostReason}` : "";
        await log(
          caller,
          id,
          "stage_change",
          `Tahap: ${STAGE_LABELS[lead.stage]} → ${STAGE_LABELS[stage]}${reason}`,
          stage
        );
      }
      return detail(caller, id);
    },

    async takeOver(caller: Caller, id: string): Promise<LeadDetail> {
      const lead = await mustFind(caller, id);
      await repo.updateLead(caller.orgId, id, {
        ownerId: caller.userId,
        ownerName: caller.userName,
      });
      await log(caller, id, "system", `Diambil alih oleh ${caller.userName}`, lead.stage);
      return detail(caller, id);
    },

    async addNote(caller: Caller, id: string, body: NoteBody): Promise<LeadDetail> {
      const lead = await mustFind(caller, id);
      await log(caller, id, "note", body.body, lead.stage);
      await repo.updateLead(
        caller.orgId,
        id,
        body.next_follow_up_on === undefined ? {} : { nextFollowUpOn: body.next_follow_up_on }
      );
      return detail(caller, id);
    },

    /** A discovery invite for this lead; the raw token leaves the server here, once. */
    async invite(caller: Caller, id: string): Promise<InviteResult> {
      const lead = await mustFind(caller, id);
      const { token } = await intakes.createLink(
        caller,
        {
          kind: "invite",
          label: lead.name,
          contact_name: lead.name,
          company_name: lead.businessName || undefined,
          contact_email: lead.email || undefined,
        },
        id
      );
      await log(caller, id, "system", "Link discovery dibuat", lead.stage);
      const base = (opts.appUrl ?? "").replace(/\/$/, "");
      return { url: `${base}/ajukan/${token}`, token };
    },
  };
}

export type LeadsService = ReturnType<typeof createLeadsService>;
