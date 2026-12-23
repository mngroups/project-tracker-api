import type { FormSpec, Option } from "./spec.js";

const opts = (...pairs: [string, string][]): Option[] =>
  pairs.map(([value, label]) => ({ value, label }));

export const SERVICE_OPTIONS = opts(
  ["website", "Website / Platform digital"],
  ["mobile_app", "Mobile app"],
  ["branding", "Branding / Visual identity"],
  ["interior", "Interior / Physical space"]
);

export const BUDGET_OPTIONS = opts(
  ["lt_25jt", "Kurang dari Rp 25 juta"],
  ["25_75jt", "Rp 25 - 75 juta"],
  ["75_150jt", "Rp 75 - 150 juta"],
  ["150_500jt", "Rp 150 - 500 juta"],
  ["gt_500jt", "Lebih dari Rp 500 juta"],
  ["belum_tahu", "Belum tahu"]
);

export const PRIORITY_OPTIONS = opts(["wajib", "Wajib"], ["pelengkap", "Pelengkap"]);

/** Flowkind Project Discovery, enhanced. Six steps, about 10 to 15 minutes. */
export const DISCOVERY_V1: FormSpec = {
  id: "discovery-v1",
  title: "Flowkind Project Discovery",
  description:
    "Ceritakan kebutuhan Anda sebelum sesi discovery. Sekitar 10-15 menit, draf bisa disimpan.",
  estimatedMinutes: 12,
  steps: [
    {
      id: "basic",
      title: "Informasi dasar",
      questions: [
        {
          id: "business_name",
          label: "Nama bisnis / brand",
          type: "text",
          required: true,
          maxLength: 150,
          placeholder: "Contoh: PT Maju Bersama",
        },
        {
          id: "contact_name",
          label: "Nama PIC",
          type: "text",
          required: true,
          maxLength: 100,
          placeholder: "Contoh: Budi Santoso",
        },
        {
          id: "email",
          label: "Email",
          type: "email",
          required: true,
          placeholder: "nama@perusahaan.com",
        },
        {
          id: "whatsapp",
          label: "WhatsApp",
          type: "tel",
          required: true,
          placeholder: "Contoh: 081234567890",
        },
        {
          id: "job_title",
          label: "Jabatan (opsional)",
          type: "text",
          maxLength: 100,
          placeholder: "Contoh: Marketing Manager",
        },
        {
          id: "decision_makers",
          label: "Pengambil keputusan & pihak yang terlibat",
          type: "textarea",
          required: true,
          maxLength: 500,
          help: "Siapa yang memutuskan, dan siapa saja yang akan ikut memberi masukan?",
          placeholder: "Contoh: Direktur (keputusan akhir), tim marketing (konten)",
        },
        {
          id: "meeting_days",
          label: "Hari terbaik untuk sesi discovery",
          type: "multi",
          required: true,
          options: opts(
            ["senin", "Senin"],
            ["selasa", "Selasa"],
            ["rabu", "Rabu"],
            ["kamis", "Kamis"],
            ["jumat", "Jumat"],
            ["sabtu", "Sabtu"]
          ),
        },
        {
          id: "meeting_times",
          label: "Waktu terbaik untuk sesi discovery",
          type: "multi",
          required: true,
          options: opts(["pagi", "Pagi"], ["siang", "Siang"], ["sore", "Sore"]),
        },
        {
          id: "meeting_media",
          label: "Media sesi discovery",
          type: "single",
          required: true,
          options: opts(
            ["whatsapp", "WhatsApp"],
            ["email", "Email"],
            ["google_meet", "Google Meet"],
            ["zoom", "Zoom"]
          ),
        },
        {
          id: "how_found",
          label: "Dari mana Anda mengenal Flowkind? (opsional)",
          type: "single",
          allowOther: true,
          options: opts(
            ["instagram", "Instagram"],
            ["threads", "Threads"],
            ["tiktok", "TikTok"],
            ["komunitas", "Komunitas"],
            ["google", "Google"],
            ["referral", "Referral"],
            ["event", "Event"]
          ),
        },
      ],
    },
    {
      id: "business",
      title: "Bisnis & tujuan",
      questions: [
        {
          id: "about_business",
          label: "Tentang bisnis Anda",
          type: "textarea",
          required: true,
          help: "Apa yang dijual atau dikerjakan, sejak kapan, dan untuk siapa.",
          placeholder: "Contoh: Kami toko kopi spesialti dengan 3 cabang di Bandung sejak 2019.",
        },
        {
          id: "vision",
          label: "Visi & tujuan bisnis",
          type: "textarea",
          required: true,
          placeholder: "Contoh: Menjadi merek kopi lokal pilihan di Jawa Barat dalam 3 tahun.",
        },
        {
          id: "competitors",
          label: "Sebutkan 2-3 kompetitor atau brand pembanding, dan apa pembeda Anda (opsional)",
          type: "textarea",
          placeholder: "Contoh: Kopi A dan Kopi B. Kami unggul di biji kopi single origin.",
        },
        {
          id: "main_goals",
          label: "Tujuan utama proyek ini",
          type: "multi",
          required: true,
          allowOther: true,
          options: opts(
            ["penjualan", "Meningkatkan penjualan"],
            ["brand_image", "Memperkuat brand image"],
            ["ux", "Memperbaiki pengalaman pengguna"],
            ["operasional", "Merapikan operasional"]
          ),
        },
        {
          id: "main_problem",
          label: "Masalah utama yang ingin diselesaikan",
          type: "textarea",
          required: true,
          placeholder: "Contoh: Pelanggan sulit memesan online dan tim kewalahan membalas chat.",
        },
        {
          id: "success_metrics",
          label: "Ukuran keberhasilan dalam 6-12 bulan",
          type: "multi",
          required: true,
          allowOther: true,
          options: opts(
            ["omzet", "Omzet"],
            ["leads", "Leads / inquiry"],
            ["traffic", "Traffic"],
            ["retensi", "Retensi pelanggan"],
            ["brand_awareness", "Brand awareness"],
            ["efisiensi", "Efisiensi operasional"]
          ),
        },
        {
          id: "success_target",
          label: "Target angka (opsional)",
          type: "text",
          placeholder: "Contoh: 200 inquiry per bulan",
        },
      ],
    },
    {
      id: "audience",
      title: "Target audience",
      questions: [
        {
          id: "audience_age",
          label: "Usia (opsional)",
          type: "text",
          placeholder: "Contoh: 25-40 tahun",
        },
        {
          id: "audience_location",
          label: "Lokasi (opsional)",
          type: "text",
          placeholder: "Contoh: Jabodetabek dan Bandung",
        },
        {
          id: "audience_occupation",
          label: "Pekerjaan / lifestyle (opsional)",
          type: "text",
          placeholder: "Contoh: Pekerja kantoran, suka nongkrong",
        },
        {
          id: "audience_traits",
          label: "Karakteristik audiens",
          type: "textarea",
          required: true,
          placeholder: "Contoh: Melek digital, sensitif harga, menghargai kualitas.",
        },
        {
          id: "audience_needs",
          label: "Kendala / kebutuhan audiens (opsional)",
          type: "textarea",
          placeholder: "Contoh: Ingin pesan cepat tanpa antre.",
        },
      ],
    },
    {
      id: "needs",
      title: "Kebutuhan & arah brand",
      questions: [
        {
          id: "services",
          label: "Layanan yang dibutuhkan",
          type: "multi",
          required: true,
          allowOther: true,
          options: SERVICE_OPTIONS,
        },
        {
          id: "service_priority",
          label: "Prioritas tiap layanan",
          type: "priority_per_choice",
          required: true,
          priorityOf: "services",
          options: PRIORITY_OPTIONS,
          help: "Tandai mana yang wajib dan mana yang pelengkap.",
        },
        {
          id: "needs_detail",
          label: "Penjelasan kebutuhan",
          type: "textarea",
          required: true,
          placeholder: "Contoh: Website katalog dengan pemesanan lewat WhatsApp.",
        },
        {
          id: "web_platform",
          label: "Platform",
          type: "single",
          required: true,
          showIf: { question: "services", values: ["website", "mobile_app"] },
          options: opts(
            ["web", "Web"],
            ["ios", "iOS"],
            ["android", "Android"],
            ["keduanya", "iOS dan Android"]
          ),
        },
        {
          id: "key_features",
          label: "Fitur utama (opsional)",
          type: "textarea",
          showIf: { question: "services", values: ["website", "mobile_app"] },
          placeholder: "Contoh: Katalog produk, keranjang, pembayaran, dasbor admin.",
        },
        {
          id: "integrations",
          label: "Integrasi (opsional)",
          type: "multi",
          showIf: { question: "services", values: ["website", "mobile_app"] },
          options: opts(["pembayaran", "Pembayaran"], ["crm", "CRM"], ["api_lain", "API lain"]),
        },
        {
          id: "interior_city",
          label: "Kota / lokasi (opsional)",
          type: "text",
          showIf: { question: "services", values: ["interior"] },
          placeholder: "Contoh: Surabaya",
        },
        {
          id: "interior_area",
          label: "Luas area, m2 (opsional)",
          type: "text",
          maxLength: 20,
          showIf: { question: "services", values: ["interior"] },
          placeholder: "Contoh: 120",
        },
        {
          id: "interior_condition",
          label: "Kondisi ruangan",
          type: "single",
          required: true,
          showIf: { question: "services", values: ["interior"] },
          options: opts(["baru", "Baru"], ["renovasi", "Renovasi"]),
        },
        {
          id: "branding_type",
          label: "Branding",
          type: "single",
          required: true,
          showIf: { question: "services", values: ["branding"] },
          options: opts(["baru", "Brand baru"], ["refresh", "Refresh brand yang ada"]),
        },
        {
          id: "brand_personality",
          label: "Kepribadian brand (opsional)",
          type: "multi",
          allowOther: true,
          options: opts(
            ["modern", "Modern"],
            ["minimalis", "Minimalis"],
            ["premium", "Premium"],
            ["friendly", "Friendly"],
            ["profesional", "Profesional"]
          ),
        },
        {
          id: "desired_experience",
          label: "Pengalaman yang ingin dirasakan pengguna (opsional)",
          type: "textarea",
          placeholder: "Contoh: Hangat, cepat, dan terasa dipercaya.",
        },
      ],
    },
    {
      id: "assets",
      title: "Aset & konten",
      questions: [
        {
          id: "assets",
          label: "Aset yang sudah Anda miliki (opsional)",
          type: "checklist_assets",
          maxLength: 500,
          help: "Centang yang ada, lalu tempel tautan (Google Drive dsb.).",
          options: opts(
            ["logo", "Logo"],
            ["brand_guideline", "Brand guideline"],
            ["existing_site", "Website / platform yang sudah ada"],
            ["photos", "Foto / produk"],
            ["copy", "Copy / teks"],
            ["design_refs", "Referensi desain"]
          ),
        },
        {
          id: "content_owner",
          label: "Siapa yang menyiapkan konten?",
          type: "single",
          required: true,
          options: opts(["kami", "Kami"], ["flowkind", "Flowkind"], ["belum_tahu", "Belum tahu"]),
        },
        {
          id: "constraints",
          label: "Kendala teknis atau legal (opsional)",
          type: "textarea",
          placeholder: "Contoh: Domain dikelola vendor lama, ada kewajiban izin merek.",
        },
      ],
    },
    {
      id: "timeline",
      title: "Timeline, budget & referensi",
      questions: [
        {
          id: "target_launch",
          label: "Target launch",
          type: "date_or_flexible",
          required: true,
        },
        {
          id: "deadline_driver",
          label: "Pendorong tenggat (opsional)",
          type: "single",
          allowOther: true,
          options: opts(
            ["peluncuran", "Peluncuran produk"],
            ["event", "Event"],
            ["musim", "Musim"]
          ),
        },
        {
          id: "budget",
          label: "Rentang budget",
          type: "single",
          required: true,
          options: BUDGET_OPTIONS,
        },
        {
          id: "references",
          label: "Referensi & inspirasi (opsional)",
          type: "textarea",
          help: "Tautan situs, akun, atau contoh yang Anda suka, beserta alasannya.",
          placeholder: "Contoh: https://contoh.com, karena tampilannya bersih.",
        },
        {
          id: "avoid",
          label: "Hal yang ingin dihindari (opsional)",
          type: "textarea",
          placeholder: "Contoh: Warna merah, gaya terlalu ramai.",
        },
      ],
    },
  ],
};
