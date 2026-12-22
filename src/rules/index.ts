import { unityRules } from "../packs/unity/index.js";
import { unrealRules } from "../packs/unreal/index.js";
import type { Rule } from "./types.js";
import { universalRules } from "./universal.js";

export const builtinRules: readonly Rule[] = [...universalRules, ...unrealRules, ...unityRules];
