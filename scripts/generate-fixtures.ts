import { fileURLToPath } from "node:url";
import { brokenAssets, brokenGame, writeAssets } from "./fixtures.js";

for (const [name, assets] of Object.entries({ "broken-assets": brokenAssets, "broken-game": brokenGame })) {
  const target = fileURLToPath(new URL(`../examples/${name}`, import.meta.url));
  await writeAssets(target, assets);
  console.log(`Wrote ${Object.keys(assets).length} fixtures to ${target}`);
}
