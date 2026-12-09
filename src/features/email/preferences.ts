import { AppError } from "@mono/server-kit";
import type { EmailRepository } from "./repository.js";
import type { Preference } from "./schema.js";
import { verifyPreferenceToken } from "./token.js";

export const MESSAGES = { badLink: "Tautan tidak valid atau sudah kedaluwarsa" } as const;

/** `jane@klien.id` → `j***@klien.id`: enough to recognise, not enough to harvest. */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf("@");
  return `${email.slice(0, 1)}***${email.slice(at)}`;
}

/** The weekly-summary switch behind an unsubscribe link: the signed token is the credential. */
export function createEmailPreferencesService(repo: EmailRepository, secret: string | undefined) {
  function who(token: string) {
    const id = secret ? verifyPreferenceToken(secret, token) : null;
    if (!id) throw new AppError(422, MESSAGES.badLink);
    return id;
  }
  const present = (email: string, on: boolean): Preference => ({
    email: maskEmail(email),
    weekly_summary: on,
  });

  return {
    async get(token: string): Promise<Preference> {
      const { orgId, email } = who(token);
      return present(email, await repo.weeklySummary(orgId, email));
    },
    async set(token: string, on: boolean): Promise<Preference> {
      const { orgId, email } = who(token);
      await repo.setWeeklySummary(orgId, email, on);
      return present(email, on);
    },
  };
}

export type EmailPreferencesService = ReturnType<typeof createEmailPreferencesService>;
