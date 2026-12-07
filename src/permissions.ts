/**
 * This app's permission strings, used with `app.requirePermission(...)`. They are
 * granted per client in the central auth service; add new ones here first.
 */
export const PERMISSIONS = {
  view: "project:view",
  manage: "project:manage",
  taskUpdate: "project.task:update",
  milestoneApprove: "project.milestone:approve",
  attachmentUpload: "project.attachment:upload",
  internalView: "project.internal:view",
  intakeManage: "project.intake:manage",
  intakeApprove: "project.intake:approve",
  /** Payment schedules, invoices, billing profile and letterheads. */
  billingManage: "project.billing:manage",
} as const;
