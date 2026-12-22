import { type Dirent } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import packageJson from "../../package.json" with { type: "json" };
import { builtinLoaders, findLoader, isKnownUnsupported } from "../loaders/index.js";
import type { AssetLoader } from "../loaders/types.js";
import { DEFAULT_PRESET, getPreset } from "../presets/index.js";
import { builtinRules } from "../rules/index.js";
import type { Rule, RuleContext, RuleFinding } from "../rules/types.js";
import { parseConfig, type AssetlintConfig, type Preset, type RuleSetting } from "./config.js";
import { AssetlintUsageError, errorMessage } from "./errors.js";
import { cleanText } from "./text.js";
import type { AssetModel, AssetReport, Finding, PackName, Report, Severity, Status } from "./types.js";

export const version: string = packageJson.version;

/** Not in the rule tables: loading is a precondition for every rule, so it cannot be turned off. */
export const LOAD_RULE_ID = "AL000-asset-load";

export interface LintOptions extends AssetlintConfig {
  /** Extra loaders, tried before the built-in ones. */
  loaders?: readonly AssetLoader[];
  /** Extra rules, run after the built-in ones. */
  extraRules?: readonly Rule[];
}

interface Session {
  preset: Preset;
  packs: PackName[];
  strict: boolean;
  context: RuleContext;
  rules: Rule[];
  settings: Map<string, RuleSetting>;
  loaders: readonly AssetLoader[];
  ignore: RegExp[];
}

function createSession(options: LintOptions): Session {
  const { loaders = [], extraRules = [], ...rest } = options;
  const config = parseConfig(rest, "options");
  const preset = getPreset(config.preset ?? DEFAULT_PRESET);
  const budgets = { ...preset.budgets, ...withoutUndefined(config.budgets ?? {}) };
  const packs = [...new Set(config.packs ?? [])];
  const all = [...builtinRules, ...extraRules];

  const settings = new Map<string, RuleSetting>();
  for (const [key, setting] of Object.entries(config.rules ?? {})) {
    const rule = all.find(({ id }) => id === key || id.split("-")[0] === key);
    // A typo here would silently leave the rule on (or off), so refuse it.
    if (!rule) throw new AssetlintUsageError(`Unknown rule "${key}" in config.`);
    settings.set(rule.id, setting);
  }
  return {
    preset,
    packs,
    strict: config.strict ?? false,
    context: { preset, budgets, linted: new Set() },
    rules: all.filter((rule) => (!rule.pack || packs.includes(rule.pack)) && settings.get(rule.id) !== "off"),
    settings,
    loaders: [...loaders, ...builtinLoaders],
    ignore: (config.ignore ?? []).map(globToRegExp),
  };
}

function withoutUndefined<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;
}

/** Supports `*`, `**` and `?`. A pattern without a slash matches at any depth. */
export function globToRegExp(glob: string): RegExp {
  const pattern = glob.replace(/^\.\//, "").replace(/\/$/, "/**");
  const body = pattern.replace(/\*\*\/|\*\*|\*|\?|[.+^${}()|[\]\\]/g, (token) => {
    if (token === "**/") return "(?:.*/)?";
    if (token === "**") return ".*";
    if (token === "*") return "[^/]*";
    if (token === "?") return "[^/]";
    return `\\${token}`;
  });
  return new RegExp(`^${pattern.includes("/") ? "" : "(?:.*/)?"}${body}$`);
}

function toFinding(session: Session, file: string, rule: Pick<Rule, "id" | "severity">, raw: RuleFinding): Finding {
  const setting = session.settings.get(rule.id);
  return {
    file: cleanText(file, 1024),
    ruleId: rule.id,
    severity: (setting as Severity | undefined) ?? raw.severity ?? rule.severity,
    actual: cleanText(raw.actual),
    expected: cleanText(raw.expected),
    fixHint: cleanText(raw.fixHint, 800),
  };
}

function runRules(session: Session, asset: AssetModel): Finding[] {
  const notes = asset.notes.map((note) =>
    toFinding(session, asset.file, { id: LOAD_RULE_ID, severity: "info" }, {
      actual: note,
      expected: "every check can run",
      fixHint: "No change is required; treat a pass on this file as partial.",
    }),
  );
  const found = session.rules.flatMap((rule) =>
    (rule.check?.(asset, session.context) ?? []).map((raw) => toFinding(session, asset.file, rule, raw)),
  );
  return [...found, ...notes];
}

export function statusOf(findings: readonly Finding[]): Status {
  if (findings.some(({ severity }) => severity === "error")) return "fail";
  return findings.some(({ severity }) => severity === "warn") ? "warn" : "pass";
}

function buildReport(session: Session, assets: AssetReport[], findings: Finding[], skipped: string[]): Report {
  const count = (severity: Severity) => findings.filter((finding) => finding.severity === severity).length;
  return {
    tool: "assetlint",
    version,
    preset: session.preset.name,
    packs: session.packs,
    strict: session.strict,
    status: statusOf(findings),
    summary: {
      files: assets.length,
      errors: count("error"),
      warnings: count("warn"),
      infos: count("info"),
      skipped: skipped.length,
    },
    assets,
    findings,
    skipped,
  };
}

function assetReport(asset: AssetModel, findings: Finding[]): AssetReport {
  return {
    file: cleanText(asset.file, 1024),
    kind: asset.kind,
    status: statusOf(findings),
    ...(asset.fileBytes !== undefined && { fileBytes: asset.fileBytes }),
    ...(asset.scene && { stats: asset.scene.stats }),
  };
}

function loadFailure(file: string, reason: string, fixHint: string): Finding {
  return {
    file: cleanText(file, 1024),
    ruleId: LOAD_RULE_ID,
    severity: "error",
    actual: cleanText(reason),
    expected: "a readable asset in a supported format",
    fixHint,
  };
}

async function walk(directory: string): Promise<string[]> {
  const entries: Dirent[] = await readdir(directory, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...(await walk(path)));
    else if (entry.isFile()) files.push(path);
    // Follow links to files, not to directories, which could form a cycle.
    else if (entry.isSymbolicLink() && (await stat(path).catch(() => undefined))?.isFile()) files.push(path);
  }
  return files;
}

/**
 * Lints one file or every supported asset under a directory.
 * Throws `AssetlintUsageError` for a missing path or invalid options; broken assets never throw.
 */
export async function lintPath(target: string, options: LintOptions = {}): Promise<Report> {
  const session = createSession(options);
  const root = resolve(target);
  const info = await stat(root).catch((error) => {
    throw new AssetlintUsageError(`Cannot read ${target}: ${errorMessage(error)}`);
  });
  const isDirectory = info.isDirectory();
  const base = isDirectory ? root : dirname(root);
  const display = (path: string) => relative(base, path).split(sep).join("/");
  const candidates = (isDirectory ? await walk(root) : [root]).filter(
    (path) => !session.ignore.some((pattern) => pattern.test(display(path))),
  );

  const supported = candidates.filter((path) => findLoader(path, session.loaders));
  const skipped = candidates.filter((path) => !findLoader(path, session.loaders) && isKnownUnsupported(path)).map(display);
  session.context = { ...session.context, linted: new Set(supported) };

  const assets: AssetReport[] = [];
  const findings: Finding[] = [];
  const sizes = new Map<string, number>();

  // One at a time: a decoded asset can be hundreds of MB, and only its report outlives the loop.
  for (const path of supported) {
    const file = display(path);
    const fileBytes = (await stat(path).catch(() => undefined))?.size;
    if (fileBytes !== undefined) sizes.set(path, fileBytes);
    let asset: AssetModel;
    try {
      asset = await findLoader(path, session.loaders)!.load(path, file);
    } catch (error) {
      findings.push(
        loadFailure(file, `could not be loaded: ${errorMessage(error)}`, "Re-export the asset from its source application; the file is corrupt, truncated or missing a dependency."),
      );
      assets.push({ file: cleanText(file, 1024), kind: "unknown", status: "fail", ...(fileBytes !== undefined && { fileBytes }) });
      continue;
    }
    for (const dependency of asset.dependencies) {
      const size = (await stat(dependency).catch(() => undefined))?.size;
      if (size !== undefined) sizes.set(dependency, size);
    }
    const own = runRules(session, asset);
    findings.push(...own);
    assets.push(assetReport(asset, own));
  }

  if (!isDirectory && !supported.length && candidates.length) {
    // The caller asked about this exact file, so "nothing to check" must not read as a pass.
    findings.push(
      loadFailure(basename(root), "unsupported file type", "Export the asset as .glb (Blender, Unity and Unreal can all read it) and lint that file."),
    );
    assets.push({ file: basename(root), kind: "unknown", status: "fail", fileBytes: info.size });
  }
  if (isDirectory) {
    const totals = { bytes: [...sizes.values()].reduce((sum, size) => sum + size, 0), files: sizes.size };
    for (const rule of session.rules) {
      for (const raw of rule.checkFolder?.(totals, session.context) ?? []) findings.push(toFinding(session, ".", rule, raw));
    }
  }
  return buildReport(session, assets, findings, skipped);
}

/** Lints an asset that was described rather than loaded. Rules skip whatever is undefined. */
export function lintModel(asset: AssetModel, options: LintOptions = {}): Report {
  const session = createSession(options);
  const findings = runRules(session, asset);
  return buildReport(session, [assetReport(asset, findings)], findings, []);
}

/** `0` pass, `1` errors, `2` warnings under `--strict`. */
export function exitCodeFor(report: Report): 0 | 1 | 2 {
  if (report.status === "fail") return 1;
  return report.status === "warn" && report.strict ? 2 : 0;
}

export function isBlocking(report: Report): boolean {
  return exitCodeFor(report) !== 0;
}
