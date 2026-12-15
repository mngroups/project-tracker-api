import { SERVICE_OPTIONS } from "./discovery-v1.js";
import type { FormSpec, Option, Question } from "./spec.js";

const opts = (...pairs: [string, string][]): Option[] =>
  pairs.map(([value, label]) => ({ value, label }));

/** A short free-text field the site fills silently (attribution, locale, environment). */
const meta = (id: string, label: string): Question => ({
  id,
  label,
  type: "text",
  maxLength: 100,
});

/**
 * The short lead form on the public Flowkind Labs site (ecommerce and kontak pages). One step;
 * the site renders its own UI and posts these answers to a public intake link.
 */
export const WEBSITE_LEAD_V1: FormSpec = {
  id: "website-lead-v1",
  title: "Pengajuan dari website Flowkind Labs",
  description: "Formulir singkat dari website: kontak dan kebutuhan awal calon klien.",
  estimatedMinutes: 2,
  steps: [
    {
      id: "lead",
      title: "Data calon klien",
      questions: [
        { id: "contact_name", label: "Nama", type: "text", required: true, maxLength: 100 },
        { id: "whatsapp", label: "WhatsApp", type: "tel", maxLength: 30 },
        { id: "email", label: "Email", type: "email" },
        { id: "business_name", label: "Nama bisnis / brand", type: "text", maxLength: 150 },
        {
          id: "services",
          label: "Layanan yang dibutuhkan",
          type: "multi",
          required: true,
          options: SERVICE_OPTIONS,
        },
        {
          id: "project_type",
          label: "Jenis project",
          type: "single",
          options: opts(
            ["toko_online", "Toko online"],
            ["company_profile", "Company profile"],
            ["landing_page", "Landing page"],
            ["lainnya", "Lainnya"]
          ),
        },
        {
          id: "product_type",
          label: "Jenis produk",
          type: "single",
          options: opts(
            ["fashion", "Fashion"],
            ["fnb", "Makanan & minuman"],
            ["kecantikan", "Kecantikan"],
            ["kerajinan", "Kerajinan"],
            ["lainnya", "Lainnya"]
          ),
        },
        {
          id: "stage",
          label: "Tahap bisnis saat ini",
          type: "single",
          options: opts(
            ["belum_punya", "Belum punya toko online"],
            ["marketplace", "Jualan di marketplace"],
            ["punya_website", "Sudah punya website"]
          ),
        },
        {
          id: "platform",
          label: "Platform yang diminati",
          type: "single",
          options: opts(["shopify", "Shopify"], ["omza", "Omza"], ["belum_tahu", "Belum tahu"]),
        },
        { id: "message", label: "Pesan", type: "textarea", maxLength: 2000 },
        meta("source", "Sumber halaman"),
        meta("locale", "Bahasa"),
        meta("environment", "Lingkungan"),
        meta("utm_source", "UTM source"),
        meta("utm_medium", "UTM medium"),
        meta("utm_campaign", "UTM campaign"),
      ],
    },
  ],
};
