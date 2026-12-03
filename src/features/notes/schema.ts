import { z } from "zod";

export const noteSchema = z.object({
  id: z.string(),
  author_name: z.string(),
  author_role: z.string(),
  body: z.string(),
  created_at: z.string(),
  updated_at: z.string(),
  can_edit: z.boolean(),
});
export const noteListSchema = z.object({ items: z.array(noteSchema) });

export const noteBodySchema = z.object({ body: z.string().trim().min(1).max(1000) });
export const listQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(5),
});
export const noteParamsSchema = z.object({ id: z.uuid(), nid: z.uuid() });

export type NoteItem = z.infer<typeof noteSchema>;
