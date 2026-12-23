import { and, eq, gte, inArray } from "drizzle-orm";
import type { Caller } from "../../auth-context.js";
import type { Db } from "../../db/client.js";
import {
  emailOutbox,
  intakeLinks,
  intakes,
  orgBillingProfiles,
  projects,
} from "../../db/schema/index.js";
import type { AuthDirectory } from "../../integrations/auth-directory.js";
import { PERMISSIONS } from "../../permissions.js";
import { formatWib } from "../calendar/slots.js";
import { createEmailRepository, type NewEmail } from "./repository.js";

type Log = { error(obj: object, msg: string): void };

export type StaffNotifierDeps = {
  db: Db;
  directory: AuthDirectory;
  appUrl: string;
  log: Log;
  /** Sends what was just enqueued; omitted by the daily reconcile (the cron flushes after). */
  flush?: (ids: string[]) => Promise<unknown>;
};

const jakartaDate = (at: Date) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta" }).format(at);

export const intakeKey = (intakeId: string) => `intake:${intakeId}:submitted`;
export const projectKey = (projectId: string) => `project:${projectId}:created`;

/** A row is announced once it is this young; older ones are left alone by the reconcile. */
const RECONCILE_WINDOW_MS = 2 * 86_400_000;

/**
 * Emails to the org's own staff, by permission in the central auth service:
 * - a calon project came in → everyone who may manage calon project (Marketing, and PMs);
 * - a project was created, by hand or from a calon project → every Project Manager.
 * Never throws: a failed lookup or enqueue is logged, and the daily reconcile tries again.
 */
export function createStaffNotifier(deps: StaffNotifierDeps) {
  const { db } = deps;

  async function fromName(orgId: string, orgName = ""): Promise<string> {
    const [profile] = await db
      .select({ issuerName: orgBillingProfiles.issuerName })
      .from(orgBillingProfiles)
      .where(eq(orgBillingProfiles.orgId, orgId))
      .limit(1);
    return profile?.issuerName || orgName || "Project Tracker";
  }

  async function intakeEmail(orgId: string, intakeId: string): Promise<NewEmail | null> {
    const [row] = await db
      .select({ intake: intakes, linkKind: intakeLinks.kind })
      .from(intakes)
      .leftJoin(intakeLinks, eq(intakeLinks.id, intakes.linkId))
      .where(and(eq(intakes.orgId, orgId), eq(intakes.id, intakeId)))
      .limit(1);
    if (row?.intake.status !== "submitted") return null;
    const i = row.intake;
    return {
      orgId,
      projectId: null,
      intakeId,
      kind: "intake_submitted",
      dedupeKey: intakeKey(intakeId),
      recipients: (await deps.directory.staffWith(orgId, PERMISSIONS.intakeManage)).map(
        (m) => m.email
      ),
      data: {
        kind: "intake_submitted",
        companyName: i.companyName,
        contactName: i.contactName,
        contactEmail: i.contactEmail,
        contactPhone: i.contactPhone,
        projectTitle: i.projectTitle,
        source: row.linkKind ?? "public",
        submittedOn: jakartaDate(i.submittedAt ?? i.createdAt),
        ...(i.meetingStart && {
          meetingLine:
            i.bookingStatus === "booked"
              ? `Jadwal discovery: ${formatWib(i.meetingStart)}`
              : `Jadwal ${formatWib(i.meetingStart)} belum masuk Google Calendar — buat undangan secara manual.`,
        }),
        href: `${deps.appUrl}/calon-project/${intakeId}`,
        fromName: await fromName(orgId),
        // Marketing can answer the lead straight from their inbox.
        replyTo: i.contactEmail || null,
        intakeId,
      },
    };
  }

  async function projectEmail(
    orgId: string,
    projectId: string,
    by: { name?: string; orgName?: string; orgSlug?: string | null }
  ): Promise<NewEmail | null> {
    const [p] = await db
      .select()
      .from(projects)
      .where(and(eq(projects.orgId, orgId), eq(projects.id, projectId)))
      .limit(1);
    if (!p || p.kind === "internal") return null;
    const pms = await deps.directory.staffWith(orgId, PERMISSIONS.manage);
    // The creator is known by id (tokens carry no email); their name is the directory's, if any.
    const creator = pms.find((m) => m.userId === p.createdBy);
    return {
      orgId,
      projectId,
      kind: "project_created",
      dedupeKey: projectKey(projectId),
      // The PM who created it already knows.
      recipients: pms.filter((m) => m.userId !== p.createdBy).map((m) => m.email),
      data: {
        kind: "project_created",
        projectName: p.name,
        code: p.code ?? null,
        createdByName: by.name ?? (creator?.name || "Tim project"),
        fromIntake: p.intakeId !== null,
        startDate: p.startDate ?? null,
        targetDate: p.targetDate ?? null,
        href: `${deps.appUrl}/projects/${projectId}`,
        fromName: await fromName(orgId, by.orgName),
        replyTo: null,
        projectId,
        ...(by.orgSlug && { orgSlug: by.orgSlug }),
      },
    };
  }

  async function run(ids: Record<string, string>, build: () => Promise<NewEmail | null>) {
    try {
      const row = await build();
      const inserted = row ? await createEmailRepository(db).enqueue([row]) : [];
      if (deps.flush && inserted.length > 0) await deps.flush(inserted);
    } catch (err) {
      deps.log.error({ ...ids, err: (err as Error).name }, "staff email enqueue failed");
    }
  }

  return {
    intakeSubmitted(orgId: string, intakeId: string): Promise<void> {
      return run({ intakeId }, () => intakeEmail(orgId, intakeId));
    },

    projectCreated(caller: Caller, projectId: string): Promise<void> {
      return run({ projectId }, () =>
        projectEmail(caller.orgId, projectId, {
          name: caller.userName,
          orgName: caller.orgName,
          orgSlug: caller.orgSlug,
        })
      );
    },

    /**
     * Calon project and projects of the last two days whose email never got queued (the auth
     * service was down, say). Returns rows enqueued.
     */
    async reconcile(now = new Date()): Promise<number> {
      const since = new Date(now.getTime() - RECONCILE_WINDOW_MS);
      const waiting = await db
        .select({ orgId: intakes.orgId, id: intakes.id })
        .from(intakes)
        .where(and(eq(intakes.status, "submitted"), gte(intakes.submittedAt, since)));
      const created = await db
        .select({ orgId: projects.orgId, id: projects.id })
        .from(projects)
        .where(and(eq(projects.kind, "client"), gte(projects.createdAt, since)));
      const keys = [
        ...waiting.map((i) => intakeKey(i.id)),
        ...created.map((p) => projectKey(p.id)),
      ];
      if (keys.length === 0) return 0;
      const have = new Set(
        (
          await db
            .select({ orgId: emailOutbox.orgId, key: emailOutbox.dedupeKey })
            .from(emailOutbox)
            .where(inArray(emailOutbox.dedupeKey, keys))
        ).map((r) => `${r.orgId}|${r.key}`)
      );
      let enqueued = 0;
      const add = async (ids: Record<string, string>, build: () => Promise<NewEmail | null>) => {
        try {
          const row = await build();
          if (row) enqueued += (await createEmailRepository(db).enqueue([row])).length;
        } catch (err) {
          deps.log.error({ ...ids, err: (err as Error).name }, "staff email reconcile failed");
        }
      };
      for (const i of waiting) {
        if (have.has(`${i.orgId}|${intakeKey(i.id)}`)) continue;
        await add({ intakeId: i.id }, () => intakeEmail(i.orgId, i.id));
      }
      for (const p of created) {
        if (have.has(`${p.orgId}|${projectKey(p.id)}`)) continue;
        await add({ projectId: p.id }, () => projectEmail(p.orgId, p.id, {}));
      }
      return enqueued;
    },
  };
}

export type StaffNotifier = ReturnType<typeof createStaffNotifier>;
