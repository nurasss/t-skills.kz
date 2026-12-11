/**
 * Font sources for the PDF generators. PDFs are rendered in the browser (font
 * subsetting costs hundreds of ms of CPU, far above the Workers Free 10 ms
 * limit), so the fonts are served as static assets from /public/fonts.
 * Node tests and fixture scripts pass the raw TTF bytes instead.
 *
 * Lora covers Cyrillic and embeds correctly; Newsreader (no Cyrillic) and
 * PT Serif (loses glyphs when subset by pdf-lib) are deliberately not used.
 */
export type PdfFontSource = Uint8Array | string;
export type PdfFontSources = { sans: PdfFontSource; sansBold: PdfFontSource; serif: PdfFontSource };

export const PDF_FONT_URLS: PdfFontSources = {
  sans: "/fonts/Roboto_400Regular.ttf",
  sansBold: "/fonts/Roboto_700Bold.ttf",
  serif: "/fonts/Lora_400Regular.ttf",
};

function decodeDataUrl(value: string) {
  const base64 = value.includes(",") ? value.slice(value.indexOf(",") + 1) : value;
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

/** Resolves raw bytes, a data: URL or a fetchable URL to font bytes. */
export async function pdfFontBytes(data: PdfFontSource, errorCode = "PDF_FONT_UNAVAILABLE") {
  if (data instanceof Uint8Array) return data;
  if (data.startsWith("data:")) return decodeDataUrl(data);
  const response = await fetch(data);
  if (!response.ok) throw new Error(errorCode);
  return new Uint8Array(await response.arrayBuffer());
}
