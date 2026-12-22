import { fileURLToPath } from "node:url";
import { brokenAssets, writeAssets } from "./fixtures.js";

const target = fileURLToPath(new URL("../examples/broken-assets", import.meta.url));
await writeAssets(target, brokenAssets);
console.log(`Wrote ${Object.keys(brokenAssets).length} fixtures to ${target}`);
