/**
 * F4.11: the upload rules the admin gallery checks in the browser for a quick message. The API
 * checks the real content again (signature, decoder, size, dimensions); these never replace that.
 */
export const uploadRules = {
  types: ["image/jpeg", "image/png", "image/webp"],
  maxBytes: 15 * 1024 * 1024,
};

/** A first check in the browser for a quick message; the API checks the real content again. */
export function precheckFile(file: File): string | null {
  if (!uploadRules.types.includes(file.type)) {
    return "Kies een JPEG-, PNG- of WebP-foto. Andere bestanden (zoals SVG of PDF) worden niet aanvaard.";
  }
  if (file.size > uploadRules.maxBytes) return "Deze foto is groter dan 15 MB. Verklein ze eerst.";
  if (file.size === 0) return "Dit bestand is leeg.";
  return null;
}
