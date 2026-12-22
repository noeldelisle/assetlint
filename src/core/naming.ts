/** Names exporters and AI generators emit when nobody chose one. Matched case-insensitively. */
const DEFAULT_NAMES = [
  /^(mesh|node|object|geometry|geom|group|model|primitive|polysurface|part)([_\-. ]?\d+)*$/,
  /^(scene|sketchfab_scene|rootnode|root|world|untitled|output|export|default|asset|temp|test)([_\-. ]?\d+)*$/,
  /^(cube|sphere|icosphere|uv_?sphere|cylinder|cone|plane|torus|suzanne|circle|grid|empty|text|curve)([_\-. ]?\d+)*$/,
  /^(tripo|meshy|rodin|hunyuan3?d?|trellis|luma|csm|shap[_-]?e|triposr|instantmesh|genie)([_\-. ].*)?$/,
  /^[0-9a-f]{8}-?([0-9a-f]{4}-?){3}[0-9a-f]{12}$/,
];

export function isDefaultName(name: string): boolean {
  const lower = name.trim().toLowerCase();
  return DEFAULT_NAMES.some((pattern) => pattern.test(lower));
}

/** `Material`, `Material.001`, `mat_0`, `lambert1`: names that change on every re-export. */
export function isUnstableMaterialName(name: string): boolean {
  return /^(default[_\- ]?)?(material|mat|lambert|phong|blinn|principled[_ ]?bsdf|standardsurface|default|none)([_\-. ]?\d+)*$/i.test(
    name.trim(),
  ) || /\.\d{3}$/.test(name);
}

/** A portable identifier-style version of a name, for use in fix hints. */
export function suggestName(name: string): string {
  const clean = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^A-Za-z0-9_-]+/g, "_")
    .replace(/_{2,}/g, "_")
    .replace(/^[_-]+|[_-]+$/g, "");
  return clean || "asset";
}
