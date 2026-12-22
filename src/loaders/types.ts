import type { AssetModel } from "../core/types.js";

/**
 * Turns one file on disk into an engine-neutral `AssetModel`.
 *
 * Contract:
 * - Throw when the file is unreadable or malformed; the engine reports it as `AL000-asset-load`.
 * - Never touch the network and never execute anything found in the asset.
 * - If something cannot be verified, leave the field undefined and say so in `notes`.
 */
export interface AssetLoader {
  id: string;
  /** Lower-case extensions including the dot. */
  extensions: string[];
  /**
   * @param path absolute path to read
   * @param file path relative to the lint root, used in reports
   */
  load(path: string, file: string): Promise<AssetModel>;
}
