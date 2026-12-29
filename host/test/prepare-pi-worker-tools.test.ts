import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import {
  assertMuslElf,
  BIOME_VERSION,
  exposeBiome,
  preparePiWorkerTools,
  RUFF_ARTIFACTS,
  RUFF_VERSION,
  stageRuffArchive,
  // biome-ignore lint/correctness/useImportExtensions: Node requires the runtime .mjs, not its .d.mts declaration
} from "../../scripts/prepare-pi-worker-tools.mjs";
// biome-ignore lint/correctness/useImportExtensions: Node requires the runtime .mjs, not its .d.mts declaration
import type { ImageProvenance } from "../../scripts/prepare-pi-bundle.mjs";

const digest = (bytes: Buffer) =>
  crypto.createHash("sha256").update(bytes).digest("hex");
function fixture(t: TestContext, cpu = "arm64") {
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "pi-worker-tools-")),
  );
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const provenance = {
    schemaVersion: 2,
    target: { os: "linux", cpu, libc: "musl" },
    bakedRepos: [],
    expectedToolchain: { present: ["python"], absent: [] },
  } as unknown as ImageProvenance;
  fs.writeFileSync(
    path.join(root, ".gondolin-pi-bundle"),
    JSON.stringify({
      tool: "prepare-pi-bundle",
      schemaVersion: 1,
      outDir: root,
      repoRoot: root,
    }),
  );
  fs.writeFileSync(
    path.join(root, "provenance.json"),
    JSON.stringify(provenance),
  );
  return { root, provenance };
}
function elf(cpu = "arm64") {
  const bytes = Buffer.alloc(64);
  Buffer.from([127, 69, 76, 70, 2, 1]).copy(bytes);
  bytes.writeUInt16LE(2, 16);
  bytes.writeUInt16LE(cpu === "arm64" ? 183 : 62, 18);
  return bytes;
}

test("worker tools pin official Ruff musllinux wheels for both recipe targets", () => {
  assert.equal(RUFF_VERSION, "0.17.7");
  assert.equal(BIOME_VERSION, "2.6.11");
  assert.equal(
    RUFF_ARTIFACTS.arm64.sha256,
    "9277cff36ca5b733e9a20d5ab6c72728477f11215d44c68fec033bd9bf42a4e4",
  );
  assert.equal(
    RUFF_ARTIFACTS.x64.sha256,
    "92210232f44599ec0eebe5ab3464064f73a4c0472ecc40b7e6d5c7cc2a7542fe",
  );
  assert.match(
    RUFF_ARTIFACTS.arm64.url,
    /^https:\/\/files\.pythonhosted\.org\/packages\/.*ruff-0\.17\.7-py3-none-musllinux_1_2_aarch64\.whl$/,
  );
  assert.match(RUFF_ARTIFACTS.x64.url, /musllinux_1_2_x86_64\.whl$/);
});
for (const cpu of ["arm64", "x64"]) {
  test(`worker tools stage a checksum-verified ${cpu} executable and full license`, (t) => {
    const { root } = fixture(t, cpu),
      archive = path.join(root, "fixture.whl"),
      out = path.join(root, "tools");
    const data = Buffer.from("local archive fixture"),
      binary = elf(cpu),
      license = Buffer.from("MIT License with bundled notices");
    fs.writeFileSync(archive, data);
    const read = (entry: string) =>
      entry.endsWith("METADATA")
        ? Buffer.from("Name: ruff\nVersion: 0.17.7\nLicense-Expression: MIT\n")
        : entry.endsWith("LICENSE")
          ? license
          : binary;
    const result = stageRuffArchive(
      archive,
      { url: "local-fixture", sha256: digest(data) },
      cpu,
      out,
      read,
    );
    assert.deepEqual(fs.readFileSync(path.join(out, "bin", "ruff")), binary);
    assert.equal(
      fs.statSync(path.join(out, "bin", "ruff")).mode & 0o777,
      0o755,
    );
    assert.deepEqual(
      fs.readFileSync(path.join(out, "licenses", "ruff", "LICENSE")),
      license,
    );
    assert.equal(result.binarySha256, digest(binary));
    assert.equal(result.licenseSha256, digest(license));
  });
}
test("worker tools verify the checksum before any wheel extraction", (t) => {
  const { root } = fixture(t),
    archive = path.join(root, "wrong.whl");
  fs.writeFileSync(archive, "wrong");
  let extracts = 0;
  assert.throws(
    () =>
      stageRuffArchive(
        archive,
        RUFF_ARTIFACTS.arm64,
        "arm64",
        path.join(root, "tools"),
        () => {
          extracts++;
          return Buffer.alloc(0);
        },
      ),
    /SHA-256 mismatch/,
  );
  assert.equal(extracts, 0);
  assert.ok(!fs.existsSync(path.join(root, "tools")));
});
for (const failure of ["metadata", "binary", "license"]) {
  test(`worker tools reject invalid Ruff ${failure} before publishing`, (t) => {
    const { root } = fixture(t),
      archive = path.join(root, "fixture.whl"),
      data = Buffer.from("fixture");
    fs.writeFileSync(archive, data);
    const read = (entry: string) =>
      entry.endsWith("METADATA")
        ? Buffer.from(
            `Name: ruff\nVersion: ${failure === "metadata" ? "0.1.0" : "0.17.7"}\nLicense-Expression: MIT\n`,
          )
        : entry.endsWith("LICENSE")
          ? Buffer.from(failure === "license" ? "" : "MIT License")
          : elf(failure === "binary" ? "x64" : "arm64");
    assert.throws(() =>
      stageRuffArchive(
        archive,
        { url: "local", sha256: digest(data) },
        "arm64",
        path.join(root, "tools"),
        read,
      ),
    );
    assert.ok(!fs.existsSync(path.join(root, "tools")));
  });
}
function biomeDependency(
  root: string,
  cpu: string,
  version: string = BIOME_VERSION,
) {
  const modules = path.join(root, "deps", "pi-config", "node_modules");
  for (const name of ["@biomejs/biome", `@biomejs/cli-linux-${cpu}-musl`]) {
    fs.mkdirSync(path.join(modules, name), { recursive: true });
    fs.writeFileSync(
      path.join(modules, name, "package.json"),
      JSON.stringify({ name, version }),
    );
  }
  const binary = path.join(modules, `@biomejs/cli-linux-${cpu}-musl`, "biome");
  fs.writeFileSync(binary, elf(cpu), { mode: 0o755 });
  return binary;
}
for (const cpu of ["arm64", "x64"]) {
  test(`worker tools expose only a verified baked Biome ${cpu} target`, (t) => {
    const { root, provenance } = fixture(t, cpu),
      out = path.join(root, "tools");
    const binary = biomeDependency(root, cpu);
    provenance.bakedRepos = [
      {
        repoKey: "pi-config",
        lockfileSha256: "a".repeat(64),
        packageCount: 2,
        platformPackages: 1,
      },
    ];
    const result = exposeBiome(root, provenance, out);
    assert.equal(result?.version, BIOME_VERSION);
    assert.equal(result?.binarySha256, digest(fs.readFileSync(binary)));
    assert.equal(
      fs.readlinkSync(path.join(out, "bin", "biome")),
      `/pi-deps/pi-config/node_modules/@biomejs/cli-linux-${cpu}-musl/biome`,
    );
  });
}
test("worker tools leave Biome absent for a --no-deps bundle", (t) => {
  const { root, provenance } = fixture(t),
    out = path.join(root, "tools");
  assert.equal(exposeBiome(root, provenance, out), undefined);
  assert.equal(
    fs.lstatSync(path.join(out, "bin", "biome"), { throwIfNoEntry: false }),
    undefined,
  );
});
for (const failure of ["version", "architecture", "executable", "target"]) {
  test(`worker tools reject a baked Biome with wrong ${failure}`, (t) => {
    const { root, provenance } = fixture(t),
      out = path.join(root, "tools");
    const binary = biomeDependency(
      root,
      "arm64",
      failure === "version" ? "2.0.0" : BIOME_VERSION,
    );
    provenance.bakedRepos = [
      {
        repoKey: "pi-config",
        lockfileSha256: "a".repeat(64),
        packageCount: 2,
        platformPackages: 1,
      },
    ];
    if (failure === "architecture") fs.writeFileSync(binary, elf("x64"));
    if (failure === "executable") fs.chmodSync(binary, 0o644);
    if (failure === "target")
      fs.rmSync(path.dirname(binary), { recursive: true });
    assert.throws(() => exposeBiome(root, provenance, out));
    assert.equal(
      fs.lstatSync(path.join(out, "bin", "biome"), { throwIfNoEntry: false }),
      undefined,
    );
  });
}
test("worker tools preserve the existing owned bundle on artifact failure", (t) => {
  const { root } = fixture(t),
    archive = path.join(root, "bad.whl"),
    tools = path.join(root, "worker-tools");
  fs.writeFileSync(archive, "bad");
  fs.mkdirSync(tools);
  fs.writeFileSync(
    path.join(tools, ".gondolin-pi-worker-tools"),
    `${JSON.stringify({ tool: "prepare-pi-worker-tools", schemaVersion: 1 })}\n`,
  );
  fs.writeFileSync(path.join(tools, "sentinel"), "previous tools");
  const before = fs.readFileSync(path.join(root, "provenance.json"));
  assert.throws(
    () => preparePiWorkerTools({ bundle: root, ruffWheel: archive }),
    /SHA-256 mismatch/,
  );
  assert.equal(
    fs.readFileSync(path.join(tools, "sentinel"), "utf8"),
    "previous tools",
  );
  assert.deepEqual(fs.readFileSync(path.join(root, "provenance.json")), before);
  assert.ok(
    !fs.readdirSync(root).some((name) => name.startsWith(".worker-tools-")),
  );
});

test("worker tools respect the runtime bundle preparation lock", (t) => {
  const { root } = fixture(t);
  fs.mkdirSync(path.join(root, ".gondolin-pi-bundle.lock"));
  assert.throws(
    () => preparePiWorkerTools({ bundle: root }),
    /preparation lock exists/,
  );
  assert.ok(!fs.existsSync(path.join(root, "worker-tools")));
});
test("worker tool ELF checks reject a GNU interpreter and malformed headers", () => {
  const binary = Buffer.alloc(256);
  elf().copy(binary);
  binary.writeBigUInt64LE(64n, 32);
  binary.writeUInt16LE(56, 54);
  binary.writeUInt16LE(1, 56);
  binary.writeUInt32LE(3, 64);
  binary.writeBigUInt64LE(128n, 72);
  const interpreter = Buffer.from("/lib/ld-linux-aarch64.so.1\0");
  binary.writeBigUInt64LE(BigInt(interpreter.length), 96);
  interpreter.copy(binary, 128);
  assert.throws(() => assertMuslElf(binary, "arm64"), /non-musl/);
  binary.writeBigUInt64LE(9999n, 32);
  assert.throws(() => assertMuslElf(binary, "arm64"), /program headers/);
});
