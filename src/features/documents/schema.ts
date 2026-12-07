import { z } from "zod";
import { DOC_TYPES } from "../../db/schema/index.js";
import { letterheadLayoutSchema } from "../billing/schema.js";

export const LETTERHEAD_MAX_BYTES = 2 * 1024 * 1024;
export const LETTERHEAD_TYPES = ["image/jpeg", "image/png"] as const;

export const letterheadPresignBodySchema = z.object({
  filename: z.string().min(1).max(255),
  content_type: z.enum(LETTERHEAD_TYPES),
  size: z.number().int().positive(),
});

export const putLetterheadBodySchema = z.object({
  doc_type: z.enum(DOC_TYPES).nullable(),
  s3_key: z.string().min(1).max(500),
  width: z.number().int().positive().max(20_000),
  height: z.number().int().positive().max(20_000),
  layout: letterheadLayoutSchema,
});
export type PutLetterheadBody = z.infer<typeof putLetterheadBodySchema>;

export const letterheadSchema = z.object({
  id: z.uuid(),
  doc_type: z.enum(DOC_TYPES).nullable(),
  s3_key: z.string(),
  width: z.number(),
  height: z.number(),
  layout: letterheadLayoutSchema,
  /** Short-lived download URL for the settings thumbnail. */
  url: z.string(),
});
export type Letterhead = z.infer<typeof letterheadSchema>;

export const layoutBodySchema = z.object({ layout: letterheadLayoutSchema });
export const previewBodySchema = z.object({
  layout: letterheadLayoutSchema,
  /** A just-uploaded image to try; null uses the saved default (or a plain page). */
  s3_key: z.string().min(1).max(500).nullable(),
});
export const letterheadParamsSchema = z.object({ id: z.uuid() });
