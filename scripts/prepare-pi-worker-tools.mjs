#!/usr/bin/env node
/** Build-time pinned worker tools; never install or fetch from the guest. */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { spawnSync } from "node:child_process";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";

export const RUFF_VERSION = "0.17.7";
export const BIOME_VERSION = "2.6.11";
export const RUFF_ARTIFACTS = Object.freeze({
  arm64: Object.freeze({
    url: "https://files.pythonhosted.org/packages/c3/19/a2d8296cc45e6544333f93338daffc3dede0b9a1bebadeb1abddb7467dc7/ruff-0.17.7-py3-none-musllinux_1_2_aarch64.whl",
    sha256: "9277cff36ca5b733e9a20d5ab6c72728477f11215d44c68fec033bd9bf42a4e4",
  }),
  x64: Object.freeze({
    url: "https://files.pythonhosted.org/packages/a5/81/c26f110ed57b624e7f4037de497091a4e298166c4c545fd63665fd5f3a30/ruff-0.17.7-py3-none-musllinux_1_2_x86_64.whl",
    sha256: "92210232f44599ec0eebe5ab3464064f73a4c0472ecc40b7e6d5c7cc2a7542fe",
  }),
});
const sha256 = (data) => crypto.createHash("sha256").update(data).digest("hex");
const MARKER = ".gondolin-pi-worker-tools";
const marker = `${JSON.stringify({ tool: "prepare-pi-worker-tools", schemaVersion: 1 })}\n`;

function run(command, args, maxBuffer = 64 * 1024 * 1024) {
  const result = spawnSync(command, args, { maxBuffer });
  if (result.error || result.status !== 0)
    throw new Error(`${command} failed while preparing worker tools`);
  return result.stdout;
}

/** ELF64 little-endian target check; dynamic executables must use musl. */
export function assertMuslElf(data, cpu) {
  const machine = { arm64: 183, x64: 62 }[cpu];
  if (
    !machine ||
    data.length < 64 ||
    !data.subarray(0, 6).equals(Buffer.from([127, 69, 76, 70, 2, 1])) ||
    ![2, 3].includes(data.readUInt16LE(16)) ||
    data.readUInt16LE(18) !== machine
  )
    throw new Error(`worker tool is not a Linux/${cpu} ELF64 executable`);
  const offset = Number(data.readBigUInt64LE(32));
  const size = data.readUInt16LE(54),
    count = data.readUInt16LE(56);
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    (count && size < 56) ||
    offset + size * count > data.length
  )
    throw new Error("worker tool ELF program headers are invalid");
  for (let i = 0; i < count; i++) {
    const header = offset + i * size;
    if (data.readUInt32LE(header) !== 3) continue;
    const start = Number(data.readBigUInt64LE(header + 8));
    const length = Number(data.readBigUInt64LE(header + 32));
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(length) ||
      start < 0 ||
      length < 1 ||
      start + length > data.length
    )
      throw new Error("worker tool ELF interpreter is invalid");
    const expected =
      cpu === "arm64"
        ? "/lib/ld-musl-aarch64.so.1\0"
        : "/lib/ld-musl-x86_64.so.1\0";
    if (!data.subarray(start, start + length).equals(Buffer.from(expected)))
      throw new Error("worker tool requires a non-musl interpreter");
  }
}

/** Verify before extracting only the fixed binary, metadata and license entries. */
export function stageRuffArchive(
  archive,
  artifact,
  cpu,
  output,
  readEntry = (entry) => run("unzip", ["-p", archive, entry]),
) {
  if (sha256(fs.readFileSync(archive)) !== artifact.sha256)
    throw new Error("Ruff wheel SHA-256 mismatch");
  const prefix = `ruff-${RUFF_VERSION}`;
  const metadata = readEntry(`${prefix}.dist-info/METADATA`).toString("utf8");
  if (
    !/^Name: ruff$/m.test(metadata) ||
    !new RegExp(`^Version: ${RUFF_VERSION.replaceAll(".", "\\.")}$`, "m").test(
      metadata,
    ) ||
    !/^License-Expression: MIT$/m.test(metadata)
  )
    throw new Error("Ruff wheel metadata mismatch");
  const binary = readEntry(`${prefix}.data/scripts/ruff`);
  assertMuslElf(binary, cpu);
  const license = readEntry(`${prefix}.dist-info/licenses/LICENSE`);
  if (!license.length) throw new Error("Ruff wheel license is missing");
  fs.mkdirSync(path.join(output, "bin"), { recursive: true });
  fs.mkdirSync(path.join(output, "licenses", "ruff"), { recursive: true });
  fs.writeFileSync(path.join(output, "bin", "ruff"), binary, { mode: 0o755 });
  fs.writeFileSync(path.join(output, "licenses", "ruff", "LICENSE"), license, {
    mode: 0o644,
  });
  return {
    version: RUFF_VERSION,
    url: artifact.url,
    archiveSha256: artifact.sha256,
    binarySha256: sha256(binary),
    license: "MIT",
    licenseSha256: sha256(license),
  };
}

/** Expose one existing dependency CLI; no dependency or link when it was not baked. */
export function exposeBiome(bundle, provenance, output) {
  const { cpu } = provenance.target;
  const packageName = `@biomejs/cli-linux-${cpu}-musl`;
  for (const repo of provenance.bakedRepos) {
    const modules = path.join(bundle, "deps", repo.repoKey, "node_modules");
    const manifest = path.join(modules, "@biomejs", "biome", "package.json");
    if (!fs.existsSync(manifest)) continue;
    const biome = JSON.parse(fs.readFileSync(manifest, "utf8"));
    const cli = JSON.parse(
      fs.readFileSync(path.join(modules, packageName, "package.json"), "utf8"),
    );
    if (
      biome.name !== "@biomejs/biome" ||
      biome.version !== BIOME_VERSION ||
      cli.name !== packageName ||
      cli.version !== BIOME_VERSION
    )
      throw new Error("baked Biome package or target version mismatch");
    const binaryPath = path.join(modules, packageName, "biome");
    const stat = fs.lstatSync(binaryPath);
    if (!stat.isFile() || !(stat.mode & 0o111))
      throw new Error("baked Biome executable is missing");
    const binary = fs.readFileSync(binaryPath);
    assertMuslElf(binary, cpu);
    fs.mkdirSync(path.join(output, "bin"), { recursive: true });
    fs.symlinkSync(
      `/pi-deps/${repo.repoKey}/node_modules/${packageName}/biome`,
      path.join(output, "bin", "biome"),
    );
    return {
      version: BIOME_VERSION,
      repoKey: repo.repoKey,
      package: packageName,
      binarySha256: sha256(binary),
    };
  }
  return undefined;
}

/** Finish an owned Pi bundle before image build; preserve it on preparation failure. */
export function preparePiWorkerTools(options) {
  const requested = path.resolve(options.bundle ?? "images/pi-bundle");
  if (!fs.lstatSync(requested).isDirectory())
    throw new Error("worker tools require a regular bundle directory");
  const bundle = fs.realpathSync(requested);
  const ownerPath = path.join(bundle, ".gondolin-pi-bundle");
  if (!fs.lstatSync(ownerPath).isFile())
    throw new Error("Pi bundle ownership marker is missing");
  const owner = JSON.parse(fs.readFileSync(ownerPath, "utf8"));
  if (
    owner.tool !== "prepare-pi-bundle" ||
    owner.schemaVersion !== 1 ||
    owner.outDir !== bundle ||
    typeof owner.repoRoot !== "string"
  )
    throw new Error("Pi bundle ownership marker is invalid");
  // Share the runtime preparer's lock, so a refresh cannot replace our inputs.
  const lock = path.join(owner.repoRoot, ".gondolin-pi-bundle.lock");
  try {
    fs.mkdirSync(lock);
  } catch (error) {
    if (error.code === "EEXIST")
      throw new Error(
        "bundle preparation lock exists; finish that preparation first",
      );
    throw error;
  }
  let preserveLock = false;
  try {
    return prepareOwnedWorkerTools(bundle, options);
  } catch (error) {
    // The sole AggregateError path preserves a backup after failed rollback.
    preserveLock = error instanceof AggregateError;
    throw error;
  } finally {
    if (!preserveLock) fs.rmdirSync(lock);
  }
}

function prepareOwnedWorkerTools(bundle, options) {
  const provenancePath = path.join(bundle, "provenance.json");
  if (!fs.lstatSync(provenancePath).isFile())
    throw new Error("Pi image provenance must be a regular file");
  const provenance = JSON.parse(fs.readFileSync(provenancePath, "utf8"));
  const { target } = provenance;
  const artifact = RUFF_ARTIFACTS[target?.cpu];
  if (
    provenance.schemaVersion !== 2 ||
    target?.os !== "linux" ||
    target?.libc !== "musl" ||
    !artifact
  )
    throw new Error("worker tools require a Linux arm64/x64 musl Pi bundle");
  const destination = path.join(bundle, "worker-tools");
  if (
    fs.existsSync(destination) &&
    (!fs.lstatSync(destination).isDirectory() ||
      fs.readFileSync(path.join(destination, MARKER), "utf8") !== marker)
  )
    throw new Error("worker tools output is not owned; refusing to replace it");
  const transaction = fs.mkdtempSync(path.join(bundle, ".worker-tools-"));
  const candidate = path.join(transaction, "candidate"),
    previous = path.join(transaction, "previous");
  let replaced = false,
    published = false,
    preserveRecovery = false;
  try {
    const archive = options.ruffWheel
      ? path.resolve(options.ruffWheel)
      : path.join(transaction, "ruff.whl");
    if (!options.ruffWheel)
      run("curl", [
        "--fail",
        "--location",
        "--proto",
        "=https",
        "--tlsv1.2",
        "--silent",
        "--show-error",
        "--output",
        archive,
        artifact.url,
      ]);
    const ruff = stageRuffArchive(archive, artifact, target.cpu, candidate);
    const biome = exposeBiome(bundle, provenance, candidate);
    const tools = {
      schemaVersion: 1,
      target,
      ruff,
      ...(biome ? { biome } : {}),
    };
    fs.writeFileSync(path.join(candidate, MARKER), marker, { mode: 0o600 });
    fs.writeFileSync(
      path.join(candidate, "provenance.json"),
      `${JSON.stringify(tools, null, 2)}\n`,
    );
    const present = provenance.expectedToolchain.present.filter(
      (name) => name !== "ruff" && name !== "biome",
    );
    const absent = provenance.expectedToolchain.absent.filter(
      (name) => name !== "ruff" && name !== "biome",
    );
    present.push("ruff");
    if (biome) present.push("biome");
    else absent.push("biome");
    provenance.expectedToolchain = { present, absent };
    const nextProvenance = path.join(transaction, "image-provenance.json");
    fs.writeFileSync(
      nextProvenance,
      `${JSON.stringify(provenance, null, 2)}\n`,
      { mode: fs.statSync(provenancePath).mode & 0o777 },
    );
    if (fs.existsSync(destination)) {
      fs.renameSync(destination, previous);
      replaced = true;
    }
    fs.renameSync(candidate, destination);
    published = true;
    fs.renameSync(nextProvenance, provenancePath);
    return tools;
  } catch (error) {
    try {
      if (published) fs.rmSync(destination, { recursive: true, force: true });
      if (replaced) fs.renameSync(previous, destination);
    } catch (rollback) {
      preserveRecovery = true;
      throw new AggregateError(
        [error, rollback],
        `worker tool rollback incomplete; preserve ${transaction}`,
      );
    }
    throw error;
  } finally {
    if (!preserveRecovery)
      fs.rmSync(transaction, { recursive: true, force: true });
  }
}

function main() {
  const { values } = parseArgs({
    options: {
      bundle: { type: "string" },
      "ruff-wheel": { type: "string" },
      help: { type: "boolean" },
    },
  });
  if (values.help) {
    console.log(
      "Usage: node scripts/prepare-pi-worker-tools.mjs [--bundle images/pi-bundle] [--ruff-wheel verified-local.whl]",
    );
    return;
  }
  const tools = preparePiWorkerTools({
    bundle: values.bundle,
    ruffWheel: values["ruff-wheel"],
  });
  console.log(
    `worker tools: ruff ${tools.ruff.version}; biome ${tools.biome?.version ?? "not baked"}`,
  );
}
if (
  process.argv[1] &&
  fs.existsSync(process.argv[1]) &&
  import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href
)
  main();
