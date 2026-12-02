/** A complete, valid set of Discovery answers (one service: website). */
export const FULL_ANSWERS = {
  business_name: "PT Maju",
  contact_name: "Pak Budi",
  email: "budi@maju.id",
  whatsapp: "08123456789",
  decision_makers: "Direktur",
  meeting_days: ["senin"],
  meeting_times: ["pagi"],
  meeting_media: "zoom",
  about_business: "Toko daring",
  vision: "Pelanggan bisa memantau pesanan",
  main_goals: ["penjualan"],
  main_problem: "Pesanan sulit dilacak",
  success_metrics: ["omzet"],
  audience_traits: "Pelanggan B2B",
  services: ["website"],
  service_priority: { website: "wajib" },
  needs_detail: "Login, daftar pesanan",
  web_platform: "web",
  content_owner: "kami",
  target_launch: { flexible: false, date: "2027-03-31" },
  budget: "25_75jt",
  references: "https://contoh.id",
};

export const submitBody = (overrides: Record<string, unknown> = {}) => ({
  answers: { ...FULL_ANSWERS, ...overrides },
});
