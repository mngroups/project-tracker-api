import { systemCaller } from "../../auth-context.js";
import type { HomeRepository } from "../home/repository.js";
import { addDays, forecast } from "../insights/forecast.js";
import { utcToday } from "../insights/snapshots.js";
import { progressOf } from "../projects/progress.js";
import type { ReportsRepository } from "./repository.js";
import type { BusinessReport } from "./schema.js";

const iso = (at: Date | null) => at?.toISOString() ?? null;

/** Business logic: no Fastify, no SQL. `now` is injectable for tests. */
export function createReportsService(
  repo: ReportsRepository,
  home: HomeRepository,
  now: () => Date = () => new Date()
) {
  return {
    async business(orgId: string): Promise<BusinessReport> {
      const caller = systemCaller(orgId);
      const at = now();
      const [projects, counts, snaps, nexts, awaiting, invoices, payments, intakes] =
        await Promise.all([
          repo.projects(orgId),
          // Progress is the client's number, as on every tracker screen.
          home.taskCounts(caller, false),
          home.snapshotsSince(caller, addDays(utcToday(at), -14), false),
          home.nextMilestones(caller),
          home.awaiting(caller),
          repo.invoices(orgId),
          repo.payments(orgId),
          repo.intakes(orgId),
        ]);
      return {
        schema_version: 1,
        generated_at: at.toISOString(),
        projects: projects.map((p) => {
          const c = counts.get(p.id);
          const next = nexts.get(p.id);
          return {
            id: p.id,
            code: p.code,
            name: p.name,
            kind: p.kind,
            status: p.status,
            health: p.health,
            progress: progressOf(c?.done ?? 0, c?.total ?? 0),
            start_date: p.startDate,
            target_date: p.targetDate,
            completed_at: iso(p.completedAt),
            archived: p.archivedAt !== null,
            contract_value: p.contractValue,
            payment_scheme: p.paymentScheme,
            retainer_amount: p.retainerAmount,
            retainer_day: p.retainerDay,
            forecast: forecast(
              snaps.filter((s) => s.projectId === p.id),
              p.targetDate,
              p.status
            ),
            next_milestone: next ? { title: next.title, due_date: next.dueDate } : null,
          };
        }),
        awaiting_milestones: awaiting.map((a) => ({
          project_id: a.milestone.projectId,
          title: a.milestone.title,
          submitted_at: a.submittedAt.toISOString(),
        })),
        invoices,
        payments,
        intakes: intakes.map((i) => ({
          id: i.id,
          status: i.status,
          project_title: i.projectTitle,
          company_name: i.companyName,
          submitted_at: iso(i.submittedAt),
          decided_at: iso(i.decidedAt),
          project_id: i.projectId,
        })),
      };
    },
  };
}

export type ReportsService = ReturnType<typeof createReportsService>;
