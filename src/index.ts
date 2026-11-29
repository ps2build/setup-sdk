import * as core from "@actions/core";
import * as tc from "@actions/tool-cache";
import * as cache from "@actions/cache";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { spawn } from "node:child_process";

interface Inputs {
  installDir: string;
  version: string;
  force: boolean;
  components: string[];
}

interface ReleaseAsset {
  name: string;
  browser_download_url: string;
  digest?: string | null;
}

interface Release {
  tag_name: string;
  assets: ReleaseAsset[];
}

interface ManifestAsset {
  name: string;
  url: string;
  sha256?: string;
}

interface Manifest {
  version: number;
  components: Record<string, { tag: string; assets: ManifestAsset[] }>;
}

interface ResolvedRelease {
  tag: string;
  assetName: string;
  url: string;
  // Lowercase hex. Not set if the source of the release gave no hash.
  sha256?: string;
}

const MANIFEST_URL =
  "https://raw.githubusercontent.com/ps2build/manifest/main/latest.json";

const LATEST_RELEASE_URL =
  "https://api.github.com/repos/ps2build/ps2build/releases/latest";

const DIGEST_PREFIX = "sha256:";

const IS_WINDOWS = process.platform === "win32";

// The steps after the action read the SDK folder from this environment variable.
const SDK_PATH_VARIABLE = "PS2BUILD_SDK";

async function main(): Promise<void> {
  const inputs = readInputs();

  core.info(`Resolving ps2build release: ${inputs.version}`);
  const release = await resolveRelease(inputs.version);

  const cachedExecutable = await fetchPs2build(release, inputs.force);
  const executable = installPs2build(cachedExecutable, inputs.installDir);

  if (inputs.components.length === 0) {
    await updateAll(executable, inputs.force);
  } else {
    await updateComponents(executable, cachedExecutable, release.tag, inputs);
  }

  core.setOutput("version", release.tag);
  core.info(`setup-sdk completed successfully using ps2build ${release.tag}`);
}

function readInputs(): Inputs {
  return {
    installDir: sdkDirectory(),
    version: core.getInput("version") || "latest",
    force: core.getInput("force").toLowerCase() === "true",
    components: parseComponents(core.getInput("components")),
  };
}

// The SDK goes into the tool directory of the runner, where setup actions put their tools.
function sdkDirectory(): string {
  const toolDirectory = process.env.RUNNER_TOOL_CACHE;

  if (!toolDirectory) {
    throw new Error("RUNNER_TOOL_CACHE is not set.");
  }

  return path.join(toolDirectory, "ps2build-sdk", process.arch);
}

function parseComponents(raw: string): string[] {
  return raw
    .split(/[,\n]/)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

// The GitHub API limits requests that have no token. Use the API only if the manifest gives no result.
async function resolveRelease(version: string): Promise<ResolvedRelease> {
  if (version !== "latest") {
    return releaseForTag(version);
  }

  const fromManifest = await latestFromManifest();

  if (fromManifest) {
    return fromManifest;
  }

  core.info("The release manifest has no usable ps2build entry - asking the GitHub API.");
  return latestFromApi();
}

function releaseForTag(tag: string): ResolvedRelease {
  const assetName = assetNameFor(tag);
  const url = `https://github.com/ps2build/ps2build/releases/download/${tag}/${assetName}`;

  return { tag, assetName, url };
}

function assetNameFor(tag: string): string {
  if (IS_WINDOWS && process.arch === "x64") {
    return `ps2build-${tag}-windows-amd64.exe`;
  }

  if (process.platform === "linux" && process.arch === "x64") {
    return `ps2build-${tag}-linux-amd64`;
  }

  throw new Error(`Unsupported platform: ${process.platform}/${process.arch}`);
}

async function latestFromManifest(): Promise<ResolvedRelease | undefined> {
  const manifest = await fetchManifest();
  const entry = manifest?.version === 1 ? manifest.components?.ps2build : undefined;

  if (!entry?.tag) {
    return undefined;
  }

  const assetName = assetNameFor(entry.tag);
  const asset = entry.assets?.find((candidate) => candidate.name === assetName);

  if (!asset) {
    return undefined;
  }

  return { tag: entry.tag, assetName, url: asset.url, sha256: asset.sha256 };
}

async function fetchManifest(): Promise<Manifest | undefined> {
  try {
    const response = await fetch(MANIFEST_URL);

    if (!response.ok) {
      return undefined;
    }

    return (await response.json()) as Manifest;
  } catch {
    return undefined;
  }
}

async function latestFromApi(): Promise<ResolvedRelease> {
  const response = await fetch(LATEST_RELEASE_URL);

  if (!response.ok) {
    throw new Error(
      `Failed to query ps2build release: HTTP ${response.status} ${response.statusText}`,
    );
  }

  const release = (await response.json()) as Release;
  const tag = release.tag_name;

  if (!tag) {
    throw new Error("Release did not contain tag_name");
  }

  const assetName = assetNameFor(tag);
  const asset = release.assets.find((candidate) => candidate.name === assetName);

  if (!asset) {
    const available = release.assets
      .map((candidate) => candidate.name)
      .join(", ");

    throw new Error(
      `No ps2build asset '${assetName}' found in release ${tag}.` +
        (available ? ` Available assets: ${available}` : ""),
    );
  }

  const sha256 = asset.digest?.startsWith(DIGEST_PREFIX)
    ? asset.digest.slice(DIGEST_PREFIX.length)
    : undefined;

  return { tag, assetName, url: asset.browser_download_url, sha256 };
}

// Returns the path of the ps2build executable in the tool cache.
async function fetchPs2build(release: ResolvedRelease, force: boolean): Promise<string> {
  const { tag, assetName } = release;
  const expectedHash = await expectedSha256(release);
  let cachedDirectory = force ? "" : tc.find("ps2build", tag);

  if (cachedDirectory && sha256Of(path.join(cachedDirectory, assetName)) !== expectedHash) {
    core.warning(`The cached ps2build ${tag} does not have the expected SHA-256. Downloading it again.`);
    cachedDirectory = "";
  }

  if (cachedDirectory) {
    core.info(`Found ps2build ${tag} in tool cache.`);
  } else {
    cachedDirectory = await downloadToToolCache(release, expectedHash);
  }

  // `tc.find` and `tc.cacheFile` return the cache directory, not the file.
  return path.join(cachedDirectory, assetName);
}

async function downloadToToolCache(release: ResolvedRelease, expectedHash: string): Promise<string> {
  const { tag, assetName, url } = release;

  core.info(`Downloading ps2build ${tag}...`);

  const downloadedPath = await tc.downloadTool(url).catch((error) => {
    throw new Error(
      `Failed to download '${assetName}' from ps2build release ${tag}: ${errorMessage(error)}`,
    );
  });

  verifySha256(downloadedPath, assetName, expectedHash);
  makeExecutable(downloadedPath);

  const cachedDirectory = await tc.cacheFile(downloadedPath, assetName, "ps2build", tag);
  core.info(`Cached ps2build ${tag} at ${cachedDirectory}`);

  return cachedDirectory;
}

// A release that is given by tag has no hash from the manifest. Its SHA256SUMS file gives the hash without a GitHub API request.
async function expectedSha256(release: ResolvedRelease): Promise<string> {
  const hash = (release.sha256 || (await sha256FromChecksumFile(release))).toLowerCase();

  if (!/^[0-9a-f]{64}$/.test(hash)) {
    throw new Error(
      `ps2build release ${release.tag} publishes no valid SHA-256 for '${release.assetName}', so the download cannot be verified.`,
    );
  }

  return hash;
}

async function sha256FromChecksumFile(release: ResolvedRelease): Promise<string> {
  const { tag, assetName } = release;
  const url = `https://github.com/ps2build/ps2build/releases/download/${tag}/SHA256SUMS`;
  const response = await fetch(url);

  if (!response.ok) {
    throw new Error(
      `Failed to download SHA256SUMS of ps2build release ${tag}: HTTP ${response.status} ${response.statusText}`,
    );
  }

  return sha256InChecksumFile(await response.text(), assetName);
}

// Each line is "<hash>  <name>". A "*" before the name marks binary mode.
function sha256InChecksumFile(content: string, assetName: string): string {
  for (const line of content.split(/\r?\n/)) {
    const [hash, name] = line.trim().split(/\s+/);

    if (name === assetName || name === `*${assetName}`) {
      return hash;
    }
  }

  return "";
}

// Returns "" if the file cannot be read.
function sha256Of(file: string): string {
  try {
    return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  } catch {
    return "";
  }
}

function verifySha256(file: string, assetName: string, expected: string): void {
  const actual = sha256Of(file);

  if (actual !== expected) {
    fs.rmSync(file, { force: true });

    throw new Error(
      `'${assetName}' failed verification: the release publishes SHA-256 ${expected}, the download has ${actual}.`,
    );
  }

  core.info(`Verified sha256 ${actual}`);
}

// ps2build finds the SDK root from its own directory. Put the executable in `installDir`, not in `installDir`/bin.
function installPs2build(cachedExecutable: string, installDir: string): string {
  const executable = path.join(installDir, IS_WINDOWS ? "ps2build.exe" : "ps2build");

  fs.mkdirSync(installDir, { recursive: true });
  copyExecutable(cachedExecutable, executable);
  core.info(`Installed ps2build to ${executable}`);

  core.addPath(installDir);
  core.setOutput("sdk-path", installDir);
  core.exportVariable(SDK_PATH_VARIABLE, installDir);

  return executable;
}

// The tool directory can stay between jobs, and a different job can run the executable at this time.
// Linux does not let a process write a file that runs, so do not copy a file that is already correct.
function copyExecutable(from: string, to: string): void {
  if (hasSameContent(from, to)) {
    return;
  }

  fs.copyFileSync(from, to);
  makeExecutable(to);
}

function hasSameContent(file: string, other: string): boolean {
  if (!fs.existsSync(other)) {
    return false;
  }

  return fs.readFileSync(file).equals(fs.readFileSync(other));
}

function makeExecutable(file: string): void {
  if (!IS_WINDOWS) {
    fs.chmodSync(file, 0o755);
  }
}

async function updateAll(executable: string, force: boolean): Promise<void> {
  core.info(
    force ? "Running ps2build update --force..." : "Running ps2build update...",
  );

  await run(executable, force ? ["update", "--force"] : ["update"]);
}

async function updateComponents(
  executable: string,
  cachedExecutable: string,
  tag: string,
  inputs: Inputs,
): Promise<void> {
  const { installDir, components, force } = inputs;
  const sortedComponents = [...components].sort();
  const cachePrefix = `setup-sdk-${process.platform}-${process.arch}-${sortedComponents.join("_")}`;
  const cacheKey = `${cachePrefix}-${process.env.GITHUB_RUN_ID ?? Date.now()}`;
  const cacheEnabled = cache.isFeatureAvailable();

  if (!cacheEnabled) {
    core.info("Actions cache is not available on this runner - skipping component cache, updating everything unconditionally.");
  } else if (!force && (await restoreComponentCache(installDir, cacheKey, cachePrefix))) {
    // The restored directory can contain an older ps2build.
    copyExecutable(cachedExecutable, executable);
    core.info(`Reinstalled ps2build ${tag} over the restored cache`);
  }

  for (const component of components) {
    await updateComponent(executable, component, force);
  }

  if (cacheEnabled) {
    await saveComponentCache(installDir, cacheKey);
  }
}

async function restoreComponentCache(
  installDir: string,
  cacheKey: string,
  cachePrefix: string,
): Promise<boolean> {
  core.info(`Restoring component cache (prefix: ${cachePrefix})...`);

  const restoredKey = await cache.restoreCache([installDir], cacheKey, [cachePrefix]);

  if (!restoredKey) {
    core.info("No matching component cache found - installing from scratch.");
    return false;
  }

  core.info(`Restored component cache from key: ${restoredKey}`);

  return true;
}

async function saveComponentCache(installDir: string, cacheKey: string): Promise<void> {
  core.info(`Saving component cache (key: ${cacheKey})...`);

  try {
    await cache.saveCache([installDir], cacheKey);
  } catch (error) {
    core.warning(`Failed to save component cache: ${errorMessage(error)}`);
  }
}

async function updateComponent(
  executable: string,
  component: string,
  force: boolean,
): Promise<void> {
  const checkOutput = await run(executable, ["update", component, "--check"], true);

  if (!force && isComponentCurrent(checkOutput, component)) {
    core.info(`${component} is already up to date - skipping.`);
    return;
  }

  if (!isComponentInstalled(checkOutput, component) && (await hasComponentAdd(executable))) {
    core.info(`Running ps2build component add ${component}...`);
    await run(executable, ["component", "add", component]);
    return;
  }

  const args = force ? ["update", component, "--force"] : ["update", component];

  core.info(`Running ps2build ${args.join(" ")}...`);
  await run(executable, args);
}

// A ps2build release before 1.0 has no "component add" command. Those releases install a component with "update".
async function hasComponentAdd(executable: string): Promise<boolean> {
  try {
    await run(executable, ["component", "add", "--help"], true);
    return true;
  } catch {
    return false;
  }
}

function isComponentInstalled(checkOutput: string, component: string): boolean {
  for (const line of checkOutput.split("\n")) {
    const trimmed = line.trim();

    if (trimmed.startsWith(component) && trimmed.includes("(not installed)")) {
      return false;
    }
  }

  return true;
}

function isComponentCurrent(checkOutput: string, component: string): boolean {
  for (const line of checkOutput.split("\n")) {
    const trimmed = line.trim();

    if (!trimmed.startsWith(component)) {
      continue;
    }

    if (/^\S+\s+up to date:\s*\S+\s*$/.test(trimmed)) {
      return true;
    }

    if (/^\S+\s+installed:\s*.+?\s+available:\s*\S+\s*$/.test(trimmed)) {
      return false;
    }
  }

  return false;
}

// If `capture` is true, the result is the standard output of the command. If not, the result is empty and the
// output goes to the log of the runner.
function run(command: string, args: string[], capture = false): Promise<string> {
  return new Promise((resolve, reject) => {
    let stdout = "";

    const child = spawn(command, args, { stdio: capture ? "pipe" : "inherit" });

    child.stdout?.on("data", (chunk) => {
      stdout += chunk.toString();
    });

    child.on("error", (error) => {
      reject(new Error(`Failed to execute ${command}: ${error.message}`));
    });

    child.on("close", (code) => {
      if (code === 0) {
        resolve(stdout);
        return;
      }

      reject(
        new Error(
          `${path.basename(command)} ${args.join(" ")} ` +
            `failed with exit code ${code ?? "unknown"}`,
        ),
      );
    });
  });
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

main().catch((error) => {
  core.setFailed(errorMessage(error));
});
