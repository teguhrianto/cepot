import { escapeHtml } from "../telegram/format";

/** User-facing strings (Bahasa Indonesia). */
export const COPY = {
  echo: (text: string) => `Cepot aktif ✅\nKamu menulis: ${escapeHtml(text)}`,
  unsupported: "Maaf, Cepot belum bisa membaca jenis pesan ini. Kirim pesan teks ya 🙏",
};
