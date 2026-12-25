/** Names a workspace's folder in the home: its real path as a slug, then the first 7 hex characters of its SHA-256. */
export function projectFolder(real: string): string {
  let s = real.toLowerCase().replace(/[^a-z0-9.]+/g, "-").replace(/^[-.]+|[-.]+$/g, "");
  if (s.length > 80) s = s.slice(-80).replace(/^[-.]+/, "");
  return (s || "root") + "-" + new Bun.CryptoHasher("sha256").update(real).digest("hex").slice(0, 7);
}
