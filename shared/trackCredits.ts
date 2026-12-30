// Order of credit roles wherever a track's credits are listed (the track
// menu's credits panel, "Norsona rays from {title}"). Roles not listed follow
// in the order they come.
export const CREDIT_ROLE_ORDER = [
  // The billed artists of the track ("A feat. B"), from its artist tags.
  'artist', 'featured',
  'performer', 'composer', 'conductor', 'lyricist', 'producer', 'remixer',
  'arranger', 'engineer', 'mixer', 'dj-mixer', 'writer', 'original-artist',
] as const;

const CREDIT_ROLE_LABEL: Record<string, string> = { 'dj-mixer': 'DJ mixer', 'original-artist': 'Original artist' };

/** A role slug in words: "composer" → "Composer", "dj-mixer" → "DJ mixer". */
export function creditRoleLabel(role: string): string {
  return CREDIT_ROLE_LABEL[role] || role.charAt(0).toUpperCase() + role.slice(1).replace(/-/g, ' ');
}

export function creditRoleRank(role: string): number {
  const index = (CREDIT_ROLE_ORDER as readonly string[]).indexOf(role);
  return index === -1 ? CREDIT_ROLE_ORDER.length : index;
}
