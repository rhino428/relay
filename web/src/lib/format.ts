export function formatResolution(width: number, height: number): string {
  return `${width} × ${height}`;
}

export function padCount(value: number): string {
  return String(value).padStart(2, "0");
}

export function deviceTone(id: string): "ember" | "tide" | "moss" {
  let hash = 0;
  for (let index = 0; index < id.length; index += 1) {
    hash = (hash * 31 + id.charCodeAt(index)) >>> 0;
  }
  const tones = ["ember", "tide", "moss"] as const;
  return tones[hash % tones.length];
}

export function deviceInitials(name: string): string {
  const parts = name
    .trim()
    .split(/[\s_.-]+/)
    .filter(Boolean);
  if (parts.length === 0) return "PC";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}
