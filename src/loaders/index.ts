import { extname } from "node:path";
import { gltfLoader } from "./gltf-loader.js";
import { textureLoader } from "./texture-loader.js";
import type { AssetLoader } from "./types.js";

export const builtinLoaders: readonly AssetLoader[] = [gltfLoader, textureLoader];

/** Asset formats we recognise but cannot check yet. Reported as skipped rather than ignored. */
const UNSUPPORTED = new Set([
  ".fbx", ".obj", ".blend", ".usd", ".usda", ".usdc", ".usdz", ".udatasmith", ".uasset",
  ".dae", ".stl", ".ply", ".tga", ".psd", ".exr", ".hdr", ".tif", ".tiff", ".dds", ".wav", ".ogg", ".mp3",
]);

export function findLoader(path: string, loaders: readonly AssetLoader[]): AssetLoader | undefined {
  const ext = extname(path).toLowerCase();
  return loaders.find((loader) => loader.extensions.includes(ext));
}

export function isKnownUnsupported(path: string): boolean {
  return UNSUPPORTED.has(extname(path).toLowerCase());
}
