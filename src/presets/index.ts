import { presetSchema, type Preset } from "../core/config.js";
import { AssetlintUsageError } from "../core/errors.js";
import type { PresetName } from "../core/types.js";
import unityMobile from "./unity-mobile.json" with { type: "json" };
import unityPc from "./unity-pc.json" with { type: "json" };
import unrealMobile from "./unreal-mobile.json" with { type: "json" };
import unrealNanite from "./unreal-nanite.json" with { type: "json" };
import webgl from "./webgl.json" with { type: "json" };

export const DEFAULT_PRESET: PresetName = "webgl";

const presets = new Map<string, Preset>(
  [webgl, unityMobile, unityPc, unrealNanite, unrealMobile].map((json) => {
    const preset = presetSchema.parse(json);
    return [preset.name, preset];
  }),
);

export function listPresets(): Preset[] {
  return structuredClone([...presets.values()]);
}

export function getPreset(name: string): Preset {
  const preset = presets.get(name);
  if (!preset) {
    throw new AssetlintUsageError(`Unknown preset "${name}". Available: ${[...presets.keys()].join(", ")}.`);
  }
  return structuredClone(preset);
}
