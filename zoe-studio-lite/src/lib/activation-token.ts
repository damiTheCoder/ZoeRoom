/** Read the `hours` field from a credit token for display only. */
export function readTokenHours(token: string): number | null {
  try {
    const cleaned = token.replace(/\s+/g, "");
    let base64 = cleaned.replace(/-/g, "+").replace(/_/g, "/");
    while (base64.length % 4 !== 0) base64 += "=";
    const binary = atob(base64);
    const bytes = Uint8Array.from(binary, (character) =>
      character.charCodeAt(0),
    );
    const payload = JSON.parse(new TextDecoder().decode(bytes)) as {
      hours?: number;
    };
    return typeof payload.hours === "number" && payload.hours > 0
      ? Math.floor(payload.hours)
      : null;
  } catch {
    return null;
  }
}
