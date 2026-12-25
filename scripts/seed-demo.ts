// Demo/dev seed reproducing the pitch-deck mockups: `pnpm db:seed`.
// Idempotent (upserts DEMO-* projects by code within SEED_ORG_ID, rebuilds their children;
// aborts if a DEMO-* code belongs to a project the seed did not create).
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { Caller } from "../src/auth-context.js";
import type { Db } from "../src/db/client.js";
import {
  activities,
  attachments,
  intakeLinks,
  intakes,
  milestones,
  progressSnapshots,
  projectNotes,
  projects,
  tasks,
  uatScenarios,
  uatSessions,
  weeklyUpdates,
} from "../src/db/schema/index.js";
import type { ActivityType } from "../src/features/activities/recorder.js";
import { createInvoicesService } from "../src/features/billing/invoices.js";
import { createBillingRepository } from "../src/features/billing/repository.js";
import { createBillingService } from "../src/features/billing/service.js";
import { addDays, forecast } from "../src/features/insights/forecast.js";
import { utcToday } from "../src/features/insights/snapshots.js";
import type { Answers } from "../src/features/intakes/forms/answers.js";
import { promote } from "../src/features/intakes/forms/index.js";
import { newToken } from "../src/features/intakes/repository.js";
import { progressOf } from "../src/features/projects/progress.js";
import { createProjectsRepository } from "../src/features/projects/repository.js";
import { previousMonday, type WeeklySummary } from "../src/features/updates/generator.js";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const RINA = { id: "seed-rina", name: "Rina Novita", role: "Project Manager" };
const ANDI = { id: "seed-andi", name: "Andi Darmawan", role: "Tim" };
const BUDI = { id: "seed-budi", name: "Budi Santoso", role: "Klien" };
type Actor = typeof RINA;
// Only projects created by these actors may be rebuilt by the seed.
const SEED_ACTOR_IDS = new Set([RINA.id, ANDI.id, BUDI.id]);

const NOTE_BODY =
  "Login SSO sudah selesai dan lolos uji internal, tiga hari lebih cepat dari rencana. Minggu ini kami fokus ke dashboard ringkasan. Desain UI sudah kami ajukan, mohon ditinjau sebelum Kamis supaya pengembangan tidak tertahan.";

type MilestoneSeed = {
  key: string;
  title: string;
  status: "pending" | "in_progress" | "awaiting_approval" | "approved";
  dueOffset: number;
  tasks: {
    title: string;
    done: boolean;
    internal?: boolean;
    assignee?: string;
  }[];
};

type ProjectSeed = {
  code: string;
  name: string;
  description: string;
  health: "on_track" | "at_risk";
  startOffset: number;
  targetOffset: number;
  milestones: MilestoneSeed[];
};

const PROJECTS: ProjectSeed[] = [
  {
    code: "DEMO-01",
    name: "Portal Klien",
    description: "Portal untuk klien memantau progres proyek, milestone, dan berkas.",
    health: "on_track",
    startOffset: -51,
    targetOffset: 21,
    milestones: [
      {
        key: "discovery",
        title: "Discovery",
        status: "approved",
        dueOffset: -30,
        tasks: [
          { title: "Wawancara pemangku kepentingan", done: true },
          { title: "Dokumen kebutuhan", done: true },
          { title: "Pemetaan alur pengguna", done: true },
          { title: "Catatan biaya internal", done: true, internal: true },
        ],
      },
      {
        key: "desain",
        title: "Desain UI & Prototipe",
        status: "awaiting_approval",
        dueOffset: 4,
        tasks: [
          {
            title: "Mockup halaman dashboard",
            done: true,
            assignee: ANDI.name,
          },
          { title: "Prototipe alur login", done: true, assignee: ANDI.name },
          {
            title: "Panduan gaya warna & tipografi",
            done: true,
            assignee: ANDI.name,
          },
          { title: "Revisi internal palet warna", done: false, internal: true },
        ],
      },
      {
        key: "dev",
        title: "Pengembangan",
        // A UAT session is scheduled for it below, so it waits for the client's sign-off.
        status: "awaiting_approval",
        dueOffset: 14,
        tasks: [
          { title: "Login SSO", done: true, assignee: ANDI.name },
          { title: "Dashboard ringkasan", done: false, assignee: ANDI.name },
          { title: "Halaman milestone", done: false },
        ],
      },
      {
        key: "uji",
        title: "Uji & Peluncuran",
        status: "pending",
        dueOffset: 21,
        tasks: [
          { title: "Uji penerimaan pengguna", done: false },
          { title: "Peluncuran produksi", done: false },
        ],
      },
    ],
  },
  {
    code: "DEMO-02",
    name: "Aplikasi Mobile Field Ops",
    description: "Aplikasi mobile untuk tim lapangan: tugas harian, laporan, dan sinkronisasi.",
    health: "at_risk",
    startOffset: -40,
    targetOffset: 10,
    milestones: [
      {
        key: "req",
        title: "Analisis Kebutuhan",
        status: "approved",
        dueOffset: -20,
        tasks: [
          { title: "Survei tim lapangan", done: true },
          { title: "Spesifikasi fitur offline", done: true },
        ],
      },
      {
        key: "build",
        title: "Pengembangan Aplikasi",
        status: "in_progress",
        dueOffset: 5,
        tasks: [
          {
            title: "Sinkronisasi data offline",
            done: false,
            assignee: ANDI.name,
          },
          { title: "Formulir laporan harian", done: true },
          { title: "Risiko jadwal integrasi GPS", done: false, internal: true },
        ],
      },
    ],
  },
];

/**
 * `clientUserId` (the demo client's id in monexa-auth) becomes a member of every demo project:
 * without membership a client sees no projects. Unset: no membership is seeded.
 */
export async function seedDemo(
  db: Db,
  orgId: string,
  now: Date = new Date(),
  clientUserId?: string
): Promise<SeededIntakes> {
  const projectIds: string[] = [];
  const today = utcToday(now);
  const ago = (hours: number) => new Date(now.getTime() - hours * HOUR);
  const dayAgo = (days: number, hour = 9) =>
    new Date(now.getTime() - days * DAY - (12 - hour) * HOUR);

  await db.transaction(async (tx) => {
    for (const seed of PROJECTS) {
      const values = {
        orgId,
        code: seed.code,
        name: seed.name,
        description: seed.description,
        pmName: RINA.name,
        pmEmail: "rina@contoh.id",
        pmPhone: "6281200000000",
        status: "in_progress" as const,
        health: seed.health,
        startDate: addDays(today, seed.startOffset),
        targetDate: addDays(today, seed.targetOffset),
        createdBy: RINA.id,
        // "Lingkungan uji" of the demo project.
        ...(seed.code === "DEMO-01" && {
          stagingUrl: "https://staging.contoh.id",
          stagingVersion: "v0.4.0",
        }),
      };
      const [existing] = await tx
        .select({ id: projects.id, createdBy: projects.createdBy })
        .from(projects)
        .where(and(eq(projects.orgId, orgId), eq(projects.code, seed.code)));
      if (existing && !SEED_ACTOR_IDS.has(existing.createdBy)) {
        throw new Error(
          `project ${seed.code} already exists in org ${orgId} and was not created by the seed; refusing to overwrite it`
        );
      }
      let projectId: string;
      if (existing) {
        projectId = existing.id;
        await tx
          .update(projects)
          .set({ ...values, archivedAt: null })
          .where(eq(projects.id, projectId));
        // Children are rebuilt; project_views stay untouched.
        await tx.delete(activities).where(eq(activities.projectId, projectId));
        await tx.delete(projectNotes).where(eq(projectNotes.projectId, projectId));
        await tx.delete(progressSnapshots).where(eq(progressSnapshots.projectId, projectId));
        await tx.delete(weeklyUpdates).where(eq(weeklyUpdates.projectId, projectId));
        await tx.delete(attachments).where(eq(attachments.projectId, projectId));
        await tx.delete(milestones).where(eq(milestones.projectId, projectId));
      } else {
        const [row] = await tx.insert(projects).values(values).returning({ id: projects.id });
        projectId = (row as { id: string }).id;
      }

      projectIds.push(projectId);
      const msIds = new Map<string, string>();
      const taskRefs = new Map<string, { id: string; title: string; milestoneTitle: string }>();
      for (const [mi, m] of seed.milestones.entries()) {
        const decided = m.status === "approved";
        const [ms] = await tx
          .insert(milestones)
          .values({
            orgId,
            projectId,
            title: m.title,
            position: mi + 1,
            dueDate: addDays(today, m.dueOffset),
            status: m.status,
            ...(decided
              ? {
                  decidedBy: BUDI.id,
                  decidedByName: BUDI.name,
                  decidedAt: dayAgo(2),
                }
              : {}),
          })
          .returning({ id: milestones.id });
        const milestoneId = (ms as { id: string }).id;
        msIds.set(m.key, milestoneId);
        for (const [ti, t] of m.tasks.entries()) {
          const [row] = await tx
            .insert(tasks)
            .values({
              orgId,
              projectId,
              milestoneId,
              title: t.title,
              status: t.done ? "done" : "todo",
              assigneeName: t.assignee ?? null,
              position: ti + 1,
              isInternal: t.internal ?? false,
            })
            .returning({ id: tasks.id });
          taskRefs.set(t.title, {
            id: (row as { id: string }).id,
            title: t.title,
            milestoneTitle: m.title,
          });
        }
      }

      // DEMO-01: UAT of "Pengembangan" starts ~30 minutes after the seed runs.
      const devId = msIds.get("dev");
      if (seed.code === "DEMO-01" && devId) {
        const [session] = await tx
          .insert(uatSessions)
          .values({
            orgId,
            projectId,
            milestoneId: devId,
            round: 1,
            status: "scheduled",
            startsAt: new Date(now.getTime() + 30 * 60_000),
            durationMinutes: 60,
            meetingUrl: "https://meet.google.com/abc-defg-hij",
            buildVersion: "v0.4.0",
            notes: "Mohon coba semua skenario sebelum rapat dimulai.",
            createdBy: RINA.id,
          })
          .returning({ id: uatSessions.id });
        const devTasks = (seed.milestones.find((m) => m.key === "dev")?.tasks ?? []).filter(
          (t) => !t.internal
        );
        await tx.insert(uatScenarios).values(
          devTasks.map((t, position) => ({
            orgId,
            sessionId: (session as { id: string }).id,
            taskId: taskRefs.get(t.title)?.id ?? null,
            title: t.title,
            steps: "",
            position,
          }))
        );
      }

      type Act = {
        type: ActivityType;
        actor: Actor;
        at: Date;
        milestone?: string;
        internal?: boolean;
        payload: Record<string, unknown>;
      };
      const acts: Act[] = [];
      const taskAct = (title: string, actor: Actor, at: Date, internal = false): Act => ({
        type: "task_completed",
        actor,
        at,
        internal,
        payload: {
          task_id: taskRefs.get(title)?.id ?? randomUUID(),
          title,
          milestone_title: taskRefs.get(title)?.milestoneTitle ?? null,
        },
      });

      if (seed.code === "DEMO-01") {
        const noteId = randomUUID();
        const fileId = randomUUID();
        const fileKey = `uploads/seed/${randomUUID()}/wireframe-v2.pdf`;
        await tx.insert(projectNotes).values({
          id: noteId,
          orgId,
          projectId,
          authorId: RINA.id,
          authorName: RINA.name,
          authorRole: RINA.role,
          body: NOTE_BODY,
          createdAt: ago(2),
          updatedAt: ago(2),
        });
        await tx.insert(attachments).values({
          id: fileId,
          orgId,
          projectId,
          milestoneId: msIds.get("desain") ?? null,
          fileName: "wireframe-v2.pdf",
          contentType: "application/pdf",
          size: 1_482_000,
          s3Key: fileKey,
          uploadedBy: ANDI.id,
          uploadedByName: ANDI.name,
          createdAt: ago(4),
          updatedAt: ago(4),
        });
        await tx.insert(attachments).values({
          orgId,
          projectId,
          milestoneId: msIds.get("discovery") ?? null,
          fileName: "dokumen-kebutuhan.pdf",
          contentType: "application/pdf",
          size: 842_000,
          s3Key: `uploads/seed/${randomUUID()}/dokumen-kebutuhan.pdf`,
          uploadedBy: RINA.id,
          uploadedByName: RINA.name,
          createdAt: dayAgo(12),
          updatedAt: dayAgo(12),
        });
        const desain = msIds.get("desain");
        acts.push(
          {
            type: "note_posted",
            actor: RINA,
            at: ago(2),
            payload: {
              note_id: noteId,
              excerpt: `${NOTE_BODY.slice(0, 80)}...`,
            },
          },
          {
            type: "milestone_submitted",
            actor: RINA,
            at: ago(2.2),
            ...(desain ? { milestone: desain } : {}),
            payload: { title: "Desain UI & Prototipe" },
          },
          taskAct("Mockup halaman dashboard", ANDI, ago(3.1)),
          taskAct("Prototipe alur login", ANDI, ago(3)),
          taskAct("Panduan gaya warna & tipografi", ANDI, ago(2.9)),
          {
            type: "file_uploaded",
            actor: ANDI,
            at: ago(4),
            payload: { attachment_id: fileId, file_name: "wireframe-v2.pdf" },
          },
          taskAct("Revisi internal palet warna", RINA, ago(5), true),
          {
            type: "milestone_approved",
            actor: BUDI,
            at: dayAgo(2),
            ...(msIds.get("discovery") ? { milestone: msIds.get("discovery") as string } : {}),
            payload: { title: "Discovery" },
          },
          {
            type: "milestone_started",
            actor: RINA,
            at: dayAgo(2, 8),
            ...(desain ? { milestone: desain } : {}),
            payload: { title: "Desain UI & Prototipe" },
          },
          {
            type: "target_date_changed",
            actor: RINA,
            at: dayAgo(3),
            payload: {
              from: addDays(today, 14),
              to: addDays(today, seed.targetOffset),
            },
          },
          {
            type: "project_health_changed",
            actor: RINA,
            at: dayAgo(6),
            payload: { from: "at_risk", to: "on_track" },
          },
          {
            type: "file_uploaded",
            actor: RINA,
            at: dayAgo(12),
            payload: {
              attachment_id: randomUUID(),
              file_name: "dokumen-kebutuhan.pdf",
            },
          },
          taskAct("Dokumen kebutuhan", RINA, dayAgo(9)),
          taskAct("Pemetaan alur pengguna", ANDI, dayAgo(8)),
          taskAct("Login SSO", ANDI, dayAgo(1))
        );
      } else {
        acts.push(
          taskAct("Formulir laporan harian", ANDI, ago(6)),
          {
            type: "project_health_changed",
            actor: RINA,
            at: dayAgo(1),
            payload: { from: "on_track", to: "at_risk" },
          },
          {
            type: "milestone_approved",
            actor: BUDI,
            at: dayAgo(8),
            ...(msIds.get("req") ? { milestone: msIds.get("req") as string } : {}),
            payload: { title: "Analisis Kebutuhan" },
          },
          taskAct("Risiko jadwal integrasi GPS", RINA, dayAgo(4), true)
        );
      }
      await tx.insert(activities).values(
        acts.map((a) => ({
          orgId,
          projectId,
          milestoneId: a.milestone ?? null,
          type: a.type,
          actorId: a.actor.id,
          actorName: a.actor.name,
          actorRole: a.actor.role,
          isInternal: a.internal ?? false,
          payload: a.payload,
          createdAt: a.at,
        }))
      );

      // Snapshots: 14 daily points ending today, rising ~12 points over the last week.
      const all = seed.milestones.flatMap((m) => m.tasks);
      const pub = all.filter((t) => !t.internal);
      const finalClient = progressOf(pub.filter((t) => t.done).length, pub.length);
      const finalInternal = progressOf(all.filter((t) => t.done).length, all.length);
      const snapRows = Array.from({ length: 14 }, (_, i) => {
        const d = 13 - i;
        const drop = Math.round((d * 12) / 7);
        const client = Math.max(0, finalClient - drop);
        const internal = Math.max(0, finalInternal - drop);
        return {
          orgId,
          projectId,
          day: addDays(today, -d),
          progressClient: client,
          progressInternal: internal,
          tasksDoneClient: Math.round((client / 100) * pub.length),
          tasksDoneInternal: Math.round((internal / 100) * all.length),
        };
      });
      await tx.insert(progressSnapshots).values(snapRows);

      // Weekly update for last week, same shape the cron generator writes.
      const weekStart = previousMonday(today);
      const from = new Date(`${weekStart}T00:00:00Z`).getTime();
      const to = new Date(`${addDays(weekStart, 7)}T00:00:00Z`).getTime();
      const build = (internal: boolean): WeeklySummary => {
        const inWeek = acts.filter(
          (a) => a.at.getTime() >= from && a.at.getTime() < to && (internal || !a.internal)
        );
        const done = inWeek.filter((a) => a.type === "task_completed").length;
        const files = inWeek.filter((a) => a.type === "file_uploaded").length;
        const ms = inWeek
          .filter((a) => a.type.startsWith("milestone_"))
          .map((a) => ({ title: String(a.payload.title ?? ""), type: a.type }));
        const series = snapRows.map((s) => ({
          day: s.day,
          progress: internal ? s.progressInternal : s.progressClient,
        }));
        const progress = series.at(-1)?.progress ?? 0;
        const before = series.find((s) => s.day === addDays(weekStart, 6 - 7));
        return {
          tasks_done: done,
          files_added: files,
          milestones: ms,
          progress,
          progress_delta: before ? progress - before.progress : null,
          forecast: forecast(series, values.targetDate, "in_progress"),
          empty: done === 0 && files === 0 && ms.length === 0,
        };
      };
      await tx.insert(weeklyUpdates).values({
        orgId,
        projectId,
        weekStart,
        summaryClient: build(false),
        summaryInternal: build(true),
      });
    }
  });

  if (clientUserId) {
    const repo = createProjectsRepository(db);
    for (const projectId of projectIds) {
      await repo.addMember(orgId, projectId, {
        userId: clientUserId,
        name: SEED_CLIENT.name,
        email: SEED_CLIENT.email,
        addedBy: RINA.id,
      });
    }
  }
  await seedBilling(db, orgId, today);
  return seedIntakes(db, orgId, now);
}

export type SeededIntakes = {
  /** Raw tokens, available only now: the database keeps their hashes. */
  publicToken: string | null;
  inviteToken: string;
};

/** Complete Discovery answers; each submitted demo intake overrides a few. */
const BASE_ANSWERS = {
  job_title: "Manajer",
  decision_makers: "Direktur (keputusan akhir), tim marketing (konten)",
  meeting_days: ["selasa", "kamis"],
  meeting_times: ["pagi"],
  meeting_media: "google_meet",
  how_found: "instagram",
  audience_age: "25-45 tahun",
  audience_location: "Jabodetabek",
  content_owner: "kami",
};

/**
 * "Calon project" demo rows: one public link, one invite with a draft and two submitted intakes
 * (one with a template type). Idempotent: only rows made by the seed (created by a seed actor)
 * are rebuilt, so their tokens are fresh on every run; real links are never touched. A real
 * live public link stays: no second one is created and `publicToken` is null.
 */
export async function seedIntakes(db: Db, orgId: string, now: Date): Promise<SeededIntakes> {
  const ago = (days: number) => new Date(now.getTime() - days * DAY);
  return db.transaction(async (tx) => {
    const old = await tx
      .select({ id: intakeLinks.id })
      .from(intakeLinks)
      .where(and(eq(intakeLinks.orgId, orgId), eq(intakeLinks.createdBy, RINA.id)));
    const oldIds = old.map((l) => l.id);
    if (oldIds.length > 0) {
      await tx
        .delete(intakes)
        .where(and(eq(intakes.orgId, orgId), inArray(intakes.linkId, oldIds)));
      await tx.delete(intakeLinks).where(inArray(intakeLinks.id, oldIds));
    }

    const [live] = await tx
      .select({ id: intakeLinks.id })
      .from(intakeLinks)
      .where(
        and(
          eq(intakeLinks.orgId, orgId),
          eq(intakeLinks.kind, "public"),
          sql`${intakeLinks.revokedAt} is null`
        )
      );
    let publicToken: string | null = null;
    let publicLinkId = live?.id;
    if (!publicLinkId) {
      const { token, hash } = newToken();
      const [row] = await tx
        .insert(intakeLinks)
        .values({ orgId, kind: "public", tokenHash: hash, createdBy: RINA.id })
        .returning({ id: intakeLinks.id });
      publicToken = token;
      publicLinkId = (row as { id: string }).id;
    }

    const submitted = (n: number, a: Answers) => {
      const answers = { ...BASE_ANSWERS, ...a };
      return {
        answers,
        ...promote(answers),
        orgId,
        linkId: publicLinkId as string,
        status: "submitted" as const,
        submittedAt: ago(n),
        createdAt: ago(n),
      };
    };
    await tx.insert(intakes).values([
      submitted(1, {
        business_name: "PT Sinar Dunia",
        contact_name: "Dewi Lestari",
        email: "dewi@sinardunia.example",
        whatsapp: "081234567890",
        about_business: "Distributor suku cadang industri dengan 12 tahun pengalaman.",
        vision: "Menjadi pemasok tepercaya di Asia Tenggara.",
        main_goals: ["brand_image", "penjualan"],
        main_problem: "Calon pelanggan sulit menemukan katalog dan kredibilitas kami.",
        success_metrics: ["leads", "traffic"],
        success_target: "100 inquiry per bulan",
        audience_traits: "Pembeli korporat, mengutamakan kualitas dan ketepatan pengiriman.",
        services: ["website", "branding"],
        service_priority: { website: "wajib", branding: "pelengkap" },
        needs_detail: "Website profil dengan katalog, formulir kontak, dan blog sederhana.",
        web_platform: "web",
        key_features: "Katalog produk, formulir penawaran, blog.",
        integrations: ["crm"],
        branding_type: "refresh",
        brand_personality: ["profesional", "modern"],
        assets: { logo: { link: "https://drive.example/sinar-logo" }, photos: { link: "" } },
        target_launch: { flexible: false, date: addDays(utcToday(now), 90) },
        deadline_driver: "event",
        budget: "75_150jt",
        references: "https://contoh-industri.example, karena tampilannya bersih.",
      }),
      submitted(3, {
        business_name: "CV Maju Bersama",
        contact_name: "Anton Wijaya",
        email: "anton@majubersama.example",
        whatsapp: "081298765432",
        about_business: "Jasa logistik armada dan penyewaan kendaraan operasional.",
        vision: "Armada yang terpantau penuh dan minim downtime.",
        main_goals: ["operasional", "lainnya"],
        main_goals_other: "Mengurangi biaya servis tak terjadwal",
        main_problem: "Posisi dan jadwal servis kendaraan masih dicatat manual.",
        success_metrics: ["efisiensi"],
        audience_traits: "Dispatcher dan pengemudi, memakai ponsel di lapangan.",
        services: ["mobile_app", "interior"],
        service_priority: { mobile_app: "wajib", interior: "pelengkap" },
        needs_detail: "Aplikasi pelacakan armada dan penataan ruang kontrol.",
        web_platform: "keduanya",
        key_features: "Peta langsung, riwayat perjalanan, pengingat servis.",
        integrations: ["api_lain"],
        interior_city: "Surabaya",
        interior_area: "80",
        interior_condition: "renovasi",
        target_launch: { flexible: true },
        budget: "150_500jt",
      }),
    ]);

    const { token: inviteToken, hash } = newToken();
    const [invite] = await tx
      .insert(intakeLinks)
      .values({
        orgId,
        kind: "invite",
        tokenHash: hash,
        label: "Undangan Pak Rudi",
        createdBy: RINA.id,
      })
      .returning({ id: intakeLinks.id });
    const draft: Answers = {
      business_name: "PT Rudi Jaya",
      contact_name: "Rudi Hartono",
      email: "rudi@rudijaya.example",
      services: ["website"],
    };
    await tx.insert(intakes).values({
      orgId,
      linkId: (invite as { id: string }).id,
      status: "draft",
      ...promote(draft),
      answers: draft,
    });
    return { publicToken, inviteToken };
  });
}

/** Billing demo on DEMO-01: profile, DP 30/40/30, a paid DP and an issued second term. Once. */
export async function seedBilling(db: Db, orgId: string, today: string): Promise<void> {
  const [demo] = await db
    .select()
    .from(projects)
    .where(and(eq(projects.orgId, orgId), eq(projects.code, "DEMO-01")));
  if (!demo || demo.paymentScheme) return;
  const caller: Caller = {
    userId: RINA.id,
    userName: RINA.name,
    orgId,
    canSeeInternal: true,
    canManage: true,
    canManageIntakes: true,
    scope: "org",
    roleLabel: RINA.role,
    canManageBilling: true,
    orgSlug: null,
    orgName: "Demo",
  };
  const repo = createBillingRepository(db);
  const projectsRepo = createProjectsRepository(db);
  const billing = createBillingService(repo, projectsRepo);
  // No feed entries: the seed rebuilds the demo feed on every run and would drop them.
  const quiet = { record: async () => "" };
  const invoices = createInvoicesService(repo, projectsRepo, quiet);
  if (!(await billing.getProfile(caller))) {
    await billing.putProfile(caller, {
      issuer_name: "PT Contoh Digital",
      issuer_address: "Jl. Contoh No. 1, Jakarta Selatan",
      issuer_npwp: "01.234.567.8-901.000",
      issuer_phone: "021-555-0101",
      issuer_email: "finance@contoh.id",
      bank_name: "Bank Central Asia (BCA)",
      bank_account: "123 456 7890",
      bank_holder: "PT Contoh Digital",
      invoice_prefix: "INV",
      default_due_days: 14,
      footer_note: "Mohon cantumkan nomor invoice pada berita transfer.",
    });
  }
  await billing.putProjectBilling(caller, demo.id, {
    contract_value: 60_000_000,
    ppn_enabled: true,
    pph23_enabled: false,
    billing_name: "PT Budi Makmur",
    billing_address: "Jl. Gatot Subroto Kav. 5, Jakarta",
    billing_npwp: null,
    billing_email: "budi.demo@example.test",
  });
  const { terms } = await billing.applyPreset(caller, demo.id, {
    scheme: "dp_terms",
    percents: [30, 40, 30],
    middle: [{ trigger: "date", due_on: today }],
  });
  const [dp, second] = terms;
  for (const term of [dp, second]) {
    const draft = term && (await invoices.draftFromTerm(orgId, term.id, null));
    if (!draft) continue;
    const issued = await invoices.issue(caller, draft.id, { issue_date: today });
    if (term === dp) {
      await invoices.addPayment(caller, issued.id, {
        paid_on: today,
        amount_received: issued.total - Math.floor(issued.subtotal * 0.02),
        pph23_withheld: Math.floor(issued.subtotal * 0.02),
        reference: "Transfer BCA",
      });
    }
  }
}

export const SEED_CLIENT = { name: BUDI.name, email: "budi.demo@example.test" };

type SeedEnv = Record<string, string | undefined>;

/** CLI entry: guards, then seeds. `db` is injectable for tests. */
export async function runSeed(env: SeedEnv, db?: Db, now?: Date): Promise<void> {
  const report = (r: SeededIntakes) => {
    // The raw tokens exist only now; local testing needs them.
    console.log(`intake invite token: ${r.inviteToken}`);
    console.log(
      r.publicToken
        ? `intake public token: ${r.publicToken}`
        : "intake public link: a live one already exists, left untouched"
    );
  };
  if (env.NODE_ENV === "production") throw new Error("db:seed refuses to run in production");
  const orgId = env.SEED_ORG_ID?.trim();
  const clientUserId = env.SEED_CLIENT_USER_ID?.trim() || undefined;
  if (!orgId) throw new Error("SEED_ORG_ID is required (the id of the demo org in monexa-auth)");
  if (db) return report(await seedDemo(db, orgId, now, clientUserId));
  const url = env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required");
  const { createDb } = await import("../src/db/client.js");
  const handle = createDb(url, 1);
  try {
    report(await seedDemo(handle.db, orgId, now, clientUserId));
    console.log(`seeded demo data into org ${orgId}`);
  } finally {
    await handle.close();
  }
}

/* v8 ignore next 3 -- @preserve CLI entry */
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await runSeed(process.env);
}
