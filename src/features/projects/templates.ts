/**
 * Built-in milestone templates, picked when a project is created so a PM does not
 * retype the same milestones and tasks for every project. Changing one is a deploy.
 * Copied milestones start `pending` with no due date; copied tasks start `todo`
 * with no assignee or due date.
 */
export type TemplateTask = { title: string; internal?: boolean };
export type TemplateMilestone = { title: string; description: string; tasks: TemplateTask[] };
export type ProjectTemplate = {
  id: string;
  name: string;
  description: string;
  milestones: TemplateMilestone[];
};

export const PROJECT_TEMPLATES = [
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
] as const satisfies readonly ProjectTemplate[];

export type ProjectTemplateId = (typeof PROJECT_TEMPLATES)[number]["id"];
export const PROJECT_TEMPLATE_IDS = PROJECT_TEMPLATES.map((t) => t.id) as [
  ProjectTemplateId,
  ...ProjectTemplateId[],
];

export function findTemplate(id: string): ProjectTemplate | undefined {
  return PROJECT_TEMPLATES.find((t) => t.id === id);
}
