import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { imageSize } from "image-size";
import { errorMessage } from "../core/errors.js";
import type { TextureInfo } from "../core/types.js";
import type { AssetLoader } from "./types.js";

type ImageFacts = Pick<TextureInfo, "width" | "height" | "format" | "bytes" | "error">;

/** Reads dimensions from an image header. Never throws: failures come back as `error`. */
export function inspectImage(bytes: Uint8Array): ImageFacts {
  try {
    const { width, height, type } = imageSize(bytes);
    if (!width || !height) throw new Error("image has no dimensions");
    return { width, height, bytes: bytes.byteLength, ...(type && { format: type }) };
  } catch (error) {
    return { bytes: bytes.byteLength, error: errorMessage(error) };
  }
}

export const textureLoader: AssetLoader = {
  id: "texture",
  extensions: [".png", ".jpg", ".jpeg", ".webp", ".ktx2"],
  async load(path, file) {
    const bytes = await readFile(path);
    const facts = inspectImage(bytes);
    if (facts.error) throw new Error(`not a readable image (${facts.error})`);
    return {
      kind: "texture",
      path,
      file,
      fileBytes: bytes.byteLength,
      totalBytes: bytes.byteLength,
      dependencies: [],
      textures: [{ name: basename(path), path, missing: false, ...facts }],
      notes: [],
    };
  },
};
