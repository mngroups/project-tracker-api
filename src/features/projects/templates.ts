/**
 * Built-in milestone templates, picked when a project is created so a PM does not
 * retype the same milestones and tasks for every project. Changing one is a deploy.
 * Copied milestones start `pending` with no due date; copied tasks start `todo`
 * with no assignee or due date.
 */
import { PLAYBOOK_TEMPLATES } from "./templates.generated.js";

export type TemplateTask = { title: string; internal?: boolean };
export type TemplateMilestone = { title: string; description: string; tasks: TemplateTask[] };
export type ProjectTemplate = {
  id: string;
  name: string;
  description: string;
  milestones: TemplateMilestone[];
};

export const HAND_WRITTEN_TEMPLATES = [
  {
    id: "pengembangan-aplikasi",
    name: "Pengembangan aplikasi",
    description: "Aplikasi web atau mobile, dari kebutuhan sampai peluncuran.",
    milestones: [
      {
        title: "Discovery",
        description: "Memahami kebutuhan dan menyepakati ruang lingkup.",
        tasks: [
          { title: "Kickoff meeting dengan klien" },
          { title: "Analisis kebutuhan" },
          { title: "Dokumen ruang lingkup disetujui" },
          { title: "Estimasi dan rencana kerja", internal: true },
        ],
      },
      {
        title: "Desain UI & Prototipe",
        description: "Rancangan tampilan dan alur yang bisa dicoba klien.",
        tasks: [
          { title: "Wireframe" },
          { title: "Desain UI" },
          { title: "Prototipe interaktif" },
          { title: "Review desain bersama klien" },
        ],
      },
      {
        title: "Pengembangan",
        description: "Membangun fitur sesuai desain yang disetujui.",
        tasks: [
          { title: "Setup repositori dan lingkungan", internal: true },
          { title: "Pengembangan fitur utama" },
          { title: "Integrasi API" },
          { title: "Code review", internal: true },
        ],
      },
      {
        title: "Uji & Peluncuran",
        description: "Pengujian bersama klien, lalu rilis ke produksi.",
        tasks: [
          { title: "Pengujian internal (QA)", internal: true },
          { title: "Uji coba bersama klien" },
          { title: "Perbaikan hasil uji coba" },
          { title: "Rilis ke produksi" },
          { title: "Serah terima dan dokumentasi" },
        ],
      },
    ],
  },
  {
    id: "website",
    name: "Website",
    description: "Website profil perusahaan atau landing page.",
    milestones: [
      {
        title: "Perencanaan",
        description: "Tujuan, struktur halaman, dan kebutuhan konten.",
        tasks: [
          { title: "Kickoff meeting dengan klien" },
          { title: "Sitemap dan struktur halaman" },
          { title: "Daftar kebutuhan konten" },
        ],
      },
      {
        title: "Desain",
        description: "Tampilan halaman utama dan halaman turunan.",
        tasks: [
          { title: "Desain halaman utama" },
          { title: "Desain halaman turunan" },
          { title: "Revisi desain" },
        ],
      },
      {
        title: "Pengembangan & Konten",
        description: "Membangun halaman dan mengisi konten.",
        tasks: [
          { title: "Pengembangan halaman" },
          { title: "Input konten" },
          { title: "Optimasi SEO dasar" },
          { title: "Uji kecepatan dan tampilan mobile", internal: true },
        ],
      },
      {
        title: "Peluncuran",
        description: "Rilis ke domain klien dan serah terima.",
        tasks: [
          { title: "Review akhir bersama klien" },
          { title: "Pemasangan domain dan hosting", internal: true },
          { title: "Website online" },
          { title: "Pelatihan pengelolaan konten" },
        ],
      },
    ],
  },
  {
    id: "implementasi-sistem",
    name: "Implementasi sistem",
    description: "Penerapan sistem yang sudah ada di lingkungan klien.",
    milestones: [
      {
        title: "Persiapan",
        description: "Rencana implementasi dan kesiapan data.",
        tasks: [
          { title: "Kickoff meeting dengan klien" },
          { title: "Rencana implementasi disetujui" },
          { title: "Pengumpulan data awal" },
        ],
      },
      {
        title: "Konfigurasi",
        description: "Sistem disesuaikan dengan proses klien.",
        tasks: [
          { title: "Konfigurasi sistem", internal: true },
          { title: "Migrasi data" },
          { title: "Validasi data bersama klien" },
        ],
      },
      {
        title: "Pelatihan",
        description: "Pengguna klien siap memakai sistem.",
        tasks: [{ title: "Pelatihan pengguna" }, { title: "Panduan pengguna" }],
      },
      {
        title: "Go-live & Pendampingan",
        description: "Sistem dipakai penuh, dengan pendampingan awal.",
        tasks: [
          { title: "Sistem mulai dipakai" },
          { title: "Pendampingan pasca go-live" },
          { title: "Berita acara serah terima" },
        ],
      },
    ],
  },
  {
    id: "branding",
    name: "Branding",
    description: "Identitas visual brand, dari riset sampai brand guideline.",
    milestones: [
      {
        title: "Discovery & riset",
        description: "Memahami brand, audiens, dan pembandingnya.",
        tasks: [
          { title: "Kickoff meeting dengan klien" },
          { title: "Workshop brand bersama klien" },
          { title: "Riset kompetitor dan audiens", internal: true },
          { title: "Ringkasan riset disetujui" },
        ],
      },
      {
        title: "Konsep & moodboard",
        description: "Arah visual yang dipilih sebelum desain dikerjakan.",
        tasks: [
          { title: "Moodboard dan arah kreatif" },
          { title: "Presentasi konsep" },
          { title: "Revisi konsep" },
        ],
      },
      {
        title: "Desain identitas",
        description: "Logo, warna, tipografi, dan elemen visual pendukung.",
        tasks: [
          { title: "Desain logo" },
          { title: "Palet warna dan tipografi" },
          { title: "Aplikasi identitas pada media" },
          { title: "Revisi desain" },
        ],
      },
      {
        title: "Brand guideline & serah terima",
        description: "Panduan pemakaian brand dan berkas akhir.",
        tasks: [
          { title: "Penyusunan brand guideline" },
          { title: "Penyiapan berkas akhir", internal: true },
          { title: "Serah terima aset brand" },
        ],
      },
    ],
  },
  {
    id: "interior",
    name: "Interior",
    description: "Desain dan pelaksanaan ruang fisik, dari survei sampai serah terima.",
    milestones: [
      {
        title: "Survei & brief",
        description: "Kondisi ruang dan kebutuhan klien.",
        tasks: [
          { title: "Kickoff meeting dengan klien" },
          { title: "Survei lokasi dan pengukuran" },
          { title: "Brief kebutuhan disetujui" },
        ],
      },
      {
        title: "Konsep & layout",
        description: "Konsep desain dan tata letak ruang.",
        tasks: [
          { title: "Moodboard dan konsep desain" },
          { title: "Denah layout" },
          { title: "Revisi konsep dan layout" },
        ],
      },
      {
        title: "Desain detail & RAB",
        description: "Gambar kerja, material, dan rincian biaya.",
        tasks: [
          { title: "Gambar kerja dan visual 3D" },
          { title: "Pemilihan material" },
          { title: "Rencana anggaran biaya (RAB)", internal: true },
          { title: "Persetujuan desain dan RAB" },
        ],
      },
      {
        title: "Pelaksanaan",
        description: "Pekerjaan di lokasi sesuai desain yang disetujui.",
        tasks: [
          { title: "Jadwal pelaksanaan disetujui" },
          { title: "Koordinasi kontraktor dan pemasok", internal: true },
          { title: "Pengerjaan struktur dan finishing" },
          { title: "Kunjungan progres bersama klien" },
        ],
      },
      {
        title: "Serah terima",
        description: "Pemeriksaan akhir dan penyerahan ruang.",
        tasks: [
          { title: "Daftar perbaikan (punch list)" },
          { title: "Pemeriksaan akhir bersama klien" },
          { title: "Berita acara serah terima" },
        ],
      },
    ],
  },
] as const satisfies readonly ProjectTemplate[];

/** The hand-written templates, then the e-commerce setups generated from the F.Labs playbook. */
export const PROJECT_TEMPLATES = [...HAND_WRITTEN_TEMPLATES, ...PLAYBOOK_TEMPLATES] as const;

export type ProjectTemplateId = (typeof PROJECT_TEMPLATES)[number]["id"];
export const PROJECT_TEMPLATE_IDS = PROJECT_TEMPLATES.map((t) => t.id) as [
  ProjectTemplateId,
  ...ProjectTemplateId[],
];

export function findTemplate(id: string): ProjectTemplate | undefined {
  return PROJECT_TEMPLATES.find((t) => t.id === id);
}
