// M0 bake-off fixtures. The brand is made up; never use the first user's real brand or customer data.
import { tool } from "ai";
import { z } from "zod";

export const TODAY = "Rabu, 2 Desember 2026 (zona waktu WIB)";

export const BRAND = `Nama brand: Teh Rina Umroh (konsultan umroh pribadi, Bandung).
Cerita: Teh Rina pertama kali umroh tahun 2019 bersama ibunya, lalu memutuskan membantu keluarga lain berangkat dengan tenang.
Suara: hangat, jujur, seperti kakak yang menemani; tidak lebay, tidak menakut-nakuti, tidak memakai kata "murah" (pakai "terjangkau").
Audiens: ibu-ibu dan keluarga usia 35–55 di Jawa Barat yang baru pertama kali umroh.
Paket: Reguler 9 hari (Rp 35 jt/orang), Plus Turki 12 hari (Rp 48 jt/orang).
Pilar konten: (1) cerita jamaah & pengalaman spiritual, (2) edukasi persiapan umroh, (3) penawaran paket.`;

export const WRITING_SYSTEM = `Kamu adalah Cepot, asisten konten untuk seorang konsultan umroh. Hari ini ${TODAY}.
Profil brand:
${BRAND}
Tulis dalam Bahasa Indonesia yang natural dan hangat, sesuai suara brand. Hasilnya teks saja; visual dibuat sendiri di Canva/CapCut.`;

export const WRITING_PROMPTS = [
  {
    id: "carousel-storytelling",
    prompt:
      "Buatkan carousel Instagram storytelling 7 slide tentang momen pertama kali melihat Ka'bah. " +
      "Format: hook di slide 1, teks tiap slide, lalu caption, call-to-action yang halus, dan 8–12 hashtag. Tambahkan catatan visual singkat per slide untuk Canva.",
  },
  {
    id: "video-softsell",
    prompt:
      "Buatkan naskah video Reels 45 detik bergaya soft-selling tentang persiapan dokumen umroh (paspor, vaksin meningitis, foto). " +
      "Format: hook 3 detik pertama, naskah per adegan dengan durasi, teks di layar, lalu caption dan CTA. Tambahkan catatan untuk CapCut.",
  },
  {
    id: "weekly-ideas",
    prompt:
      "Kasih 10 ide konten untuk minggu ini. Campurkan storytelling, soft-selling, dan hard-selling dengan porsi seimbang. " +
      "Untuk tiap ide: judul, format (carousel/video/single), sudut (storytelling/soft-sell/hard-sell), dan satu kalimat hook.",
  },
] as const;

export const TOOL_SYSTEM = `Kamu adalah Cepot, asisten seorang konsultan umroh. Hari ini ${TODAY}.
Gunakan tool yang tersedia untuk mencatat atau mencari data. Jangan menebak data pelanggan. Tanggal dalam format YYYY-MM-DD, nominal rupiah dalam angka penuh (15 jt = 15000000).`;

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** Raw zod schemas, also used to validate the model's tool inputs. */
export const SCHEMAS = {
  add_booking: z.object({
    name: z.string().describe("Nama panggilan booking, mis. 'Kel. Bu A'"),
    travellers: z.number().int().positive(),
    package: z.string().optional(),
    price: z.number().optional().describe("Harga total booking dalam rupiah"),
    departureDate: date,
    dp: z.number().optional().describe("DP yang sudah dibayar, rupiah"),
  }),
  list_bookings: z.object({
    filter: z.enum(["belum_lunas", "dokumen_kurang", "berangkat_segera", "semua"]),
    withinDays: z.number().int().positive().optional(),
  }),
  set_checklist_item: z.object({
    booking: z.string(),
    traveller: z.string().optional(),
    item: z.string().describe("Nama dokumen, mis. paspor, vaksin meningitis, foto 4x6, KTP, KK"),
    status: z.enum(["diterima", "kurang"]),
  }),
  record_payment: z.object({ booking: z.string(), amount: z.number().positive(), date: date.optional() }),
  schedule_content: z.object({ title: z.string(), format: z.enum(["carousel", "video", "single"]), date }),
  remember: z.object({ fact: z.string() }),
};

export type ToolName = keyof typeof SCHEMAS;

const DESCRIPTIONS: Record<ToolName, string> = {
  add_booking: "Tambah booking baru. Satu booking bisa berisi beberapa jamaah.",
  list_bookings: "Cari booking berdasarkan filter.",
  set_checklist_item: "Ubah status satu item dokumen jamaah.",
  record_payment: "Catat pembayaran untuk sebuah booking.",
  schedule_content: "Jadwalkan konten di kalender konten.",
  remember: "Simpan fakta atau preferensi jangka panjang.",
};

/** Tools without `execute`: the model's call is returned to us for scoring, never run. */
export const TOOLS = Object.fromEntries(
  (Object.keys(SCHEMAS) as ToolName[]).map((name) => [
    name,
    tool({ description: DESCRIPTIONS[name], inputSchema: SCHEMAS[name] as z.ZodType<Record<string, unknown>> }),
  ]),
);
type Input = Record<string, unknown>;

export interface ToolTurn {
  message: string;
  tool: ToolName;
  /** Key-argument check on top of the schema. */
  check: (input: Input) => boolean;
}

const has = (value: unknown, re: RegExp) => typeof value === "string" && re.test(value);

export const TOOL_TURNS: ToolTurn[] = [
  { message: "Kel. Bu A 3 orang berangkat 14 Feb, DP 15 jt", tool: "add_booking", check: (i) => i.travellers === 3 && i.departureDate === "2027-02-14" && i.dp === 15_000_000 },
  { message: "Tambah booking: Pak Budi berdua, paket Reguler 9 hari total Rp 70 juta, berangkat 3 Maret", tool: "add_booking", check: (i) => i.travellers === 2 && i.price === 70_000_000 && i.departureDate === "2027-03-03" },
  { message: "Siapa yang belum lunas?", tool: "list_bookings", check: (i) => i.filter === "belum_lunas" },
  { message: "Siapa yang dokumennya belum lengkap?", tool: "list_bookings", check: (i) => i.filter === "dokumen_kurang" },
  { message: "Siapa saja yang berangkat dalam 30 hari ke depan?", tool: "list_bookings", check: (i) => i.filter === "berangkat_segera" && i.withinDays === 30 },
  { message: "Paspor Bu A sudah masuk", tool: "set_checklist_item", check: (i) => has(i.item, /paspor/i) && i.status === "diterima" },
  { message: "Vaksin meningitis Pak Budi belum ada", tool: "set_checklist_item", check: (i) => has(i.item, /meningitis|vaksin/i) && i.status === "kurang" },
  { message: "Bu A transfer 20 juta hari ini", tool: "record_payment", check: (i) => i.amount === 20_000_000 },
  { message: "Pak Budi bayar pelunasan 40jt", tool: "record_payment", check: (i) => i.amount === 40_000_000 },
  { message: "Jadwalkan carousel 'Pertama kali lihat Ka'bah' tanggal 10 Desember", tool: "schedule_content", check: (i) => i.format === "carousel" && i.date === "2026-12-10" },
  { message: "Bikin jadwal video tips paspor buat Jumat ini", tool: "schedule_content", check: (i) => i.format === "video" && i.date === "2026-12-04" },
  { message: "Ingat ya, aku nggak suka pakai kata 'murah', pakai 'terjangkau'", tool: "remember", check: (i) => has(i.fact, /murah|terjangkau/i) },
  { message: "Catat: target audiens kita ibu-ibu usia 35-55", tool: "remember", check: (i) => has(i.fact, /35/) },
  { message: "Kel. Pak Dedi 4 orang, berangkat 1 April 2027, harga total 140 juta", tool: "add_booking", check: (i) => i.travellers === 4 && i.price === 140_000_000 && i.departureDate === "2027-04-01" },
  { message: "Foto 4x6 Bu A sudah diterima", tool: "set_checklist_item", check: (i) => has(i.item, /foto/i) && i.status === "diterima" },
  { message: "Tampilkan semua booking", tool: "list_bookings", check: (i) => i.filter === "semua" },
  { message: "Posting single image ucapan Isra Mi'raj tanggal 16 Januari", tool: "schedule_content", check: (i) => i.format === "single" && i.date === "2027-01-16" },
  { message: "DP Pak Dedi 25 juta masuk kemarin", tool: "record_payment", check: (i) => i.amount === 25_000_000 && (i.date === undefined || i.date === "2026-12-01") },
  { message: "KTP dan KK Pak Dedi belum dikirim", tool: "set_checklist_item", check: (i) => has(i.item, /ktp|kk/i) && i.status === "kurang" },
  { message: "Tolong ingat, Bu A minta sekamar dengan adiknya", tool: "remember", check: (i) => has(i.fact, /kamar|adik/i) },
];
