/** Bad input from the caller (path, preset, config), as opposed to a bad asset. */
export class AssetlintUsageError extends Error {
  override name = "AssetlintUsageError";
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
