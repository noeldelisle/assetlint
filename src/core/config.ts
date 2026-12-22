import { readFile } from "node:fs/promises";
import { z } from "zod";
import { AssetlintUsageError, errorMessage } from "./errors.js";

export const budgetsSchema = z.strictObject({
  maxTriangles: z.number().positive(),
  /** Per asset, including the external buffers and textures it references. */
  maxFileBytes: z.number().positive(),
  maxFolderBytes: z.number().positive(),
  /** Longest texture edge, in pixels. */
  maxTextureSize: z.number().positive(),
  /** Estimated GPU memory for all textures of one asset, mipmaps included. */
  maxTextureVramBytes: z.number().positive(),
  maxMaterials: z.number().int().positive(),
  maxDrawCalls: z.number().int().positive(),
  maxBones: z.number().int().positive(),
  /** Accepted range for an asset's longest dimension. */
  minSizeMeters: z.number().nonnegative(),
  maxSizeMeters: z.number().positive(),
});

export const presetSchema = z.strictObject({
  name: z.string(),
  description: z.string(),
  engine: z.enum(["webgl", "unity", "unreal"]),
  /** Whether static meshes are expected to be built as Nanite. */
  nanite: z.boolean(),
  budgets: budgetsSchema,
});

export const ruleSettingSchema = z.enum(["off", "info", "warn", "error"]);

export const configSchema = z.strictObject({
  $schema: z.string().optional(),
  preset: z.string().optional(),
  packs: z.array(z.enum(["unity", "unreal"])).optional(),
  strict: z.boolean().optional(),
  /** Overrides merged over the preset's budgets. */
  budgets: budgetsSchema.partial().optional(),
  /** Turn a rule off, or force every finding it makes to one severity. */
  rules: z.record(z.string(), ruleSettingSchema).optional(),
  /** Globs (`*`, `**`, `?`) matched against paths relative to the lint root. */
  ignore: z.array(z.string()).optional(),
});

export type Budgets = z.infer<typeof budgetsSchema>;
export type Preset = z.infer<typeof presetSchema>;
export type RuleSetting = z.infer<typeof ruleSettingSchema>;
export type AssetlintConfig = z.infer<typeof configSchema>;

export function parseConfig(value: unknown, source = "config"): AssetlintConfig {
  const result = configSchema.safeParse(value);
  if (!result.success) {
    throw new AssetlintUsageError(`Invalid ${source}:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}

export async function loadConfigFile(path: string): Promise<AssetlintConfig> {
  let json: unknown;
  try {
    json = JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    throw new AssetlintUsageError(`Cannot read config ${path}: ${errorMessage(error)}`);
  }
  return parseConfig(json, path);
}
