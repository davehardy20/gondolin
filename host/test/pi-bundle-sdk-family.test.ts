import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import {
  inspectPiSdkBundleInputs,
  readInstalledPiSdkFamily,
  // biome-ignore lint/correctness/useImportExtensions: Biome resolves .d.mts and suggests .mjs.mts; Node requires the runtime .mjs
} from "../../scripts/pi-bundle-sdk-family.mjs";

const names = [
  "@earendil-works/pi-coding-agent",
  "@earendil-works/pi-ai",
  "@earendil-works/pi-agent-core",
  "@earendil-works/pi-tui",
];
const version = "1.10.0";
function inputs() {
  return {
    packageJson: Buffer.from(
      JSON.stringify({ dependencies: { [names[0]]: version } }),
    ),
    lockfile: Buffer.from(
      JSON.stringify({
        lockfileVersion: 3,
        packages: {
          "": { dependencies: { [names[0]]: version } },
          ...Object.fromEntries(
            names.map((name) => [`node_modules/${name}`, { version }]),
          ),
        },
      }),
    ),
  };
}
interface InputDocument {
  dependencies: Record<string, string>;
  packages: Record<
    string,
    { version: string; dependencies: Record<string, string> }
  >;
}
function changed(
  field: "packageJson" | "lockfile",
  mutate: (value: InputDocument) => void,
) {
  const value = inputs();
  const data: InputDocument = JSON.parse(value[field].toString());
  mutate(data);
  value[field] = Buffer.from(JSON.stringify(data));
  return value;
}
function installed(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-sdk-family-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const name of names) {
    const dir = path.join(root, name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({ name, version }),
    );
  }
  return root;
}
test("Pi bundle inputs bind an exact four-package family before npm runs", () => {
  assert.equal(inspectPiSdkBundleInputs(inputs()).version, version);
});
for (const range of [
  "^1.10.0",
  "latest",
  "npm:other@1.10.0",
  "file:../pi",
  "1.10.0-beta.1",
]) {
  test(`rejects a nonexact Pi runtime target ${range}`, () => {
    assert.throws(() =>
      inspectPiSdkBundleInputs(
        changed("packageJson", (m) => {
          m.dependencies[names[0]] = range;
        }),
      ),
    );
  });
}
for (const name of names) {
  test(`refuses missing lock entry for ${name}`, () => {
    assert.throws(() =>
      inspectPiSdkBundleInputs(
        changed("lockfile", (l) => {
          delete l.packages[`node_modules/${name}`];
        }),
      ),
    );
  });
  test(`refuses drift in lock entry for ${name}`, () => {
    assert.throws(() =>
      inspectPiSdkBundleInputs(
        changed("lockfile", (l) => {
          l.packages[`node_modules/${name}`].version = "1.3.0";
        }),
      ),
    );
  });
}
test("refuses a root lock dependency that disagrees with the manifest", () => {
  assert.throws(() =>
    inspectPiSdkBundleInputs(
      changed("lockfile", (l) => {
        l.packages[""].dependencies[names[0]] = "1.3.0";
      }),
    ),
  );
});
test("refuses a nested SDK family at another version", () => {
  assert.throws(() =>
    inspectPiSdkBundleInputs(
      changed("lockfile", (l) => {
        l.packages[`node_modules/other/node_modules/${names[1]}`] = {
          version: "1.3.0",
          dependencies: {},
        };
      }),
    ),
  );
});
test("records installed package metadata without importing SDK code", (t) => {
  const root = installed(t);
  for (const name of names)
    fs.writeFileSync(
      path.join(root, name, "index.js"),
      "throw Error('must not import');",
    );
  const family = readInstalledPiSdkFamily(root, version);
  assert.deepEqual(
    family,
    Object.fromEntries(names.map((name) => [name, version])),
  );
  assert.equal(Object.isFrozen(family), true);
});
for (const name of names) {
  test(`refuses installed version drift for ${name}`, (t) => {
    const root = installed(t);
    fs.writeFileSync(
      path.join(root, name, "package.json"),
      JSON.stringify({ name, version: "1.7.0" }),
    );
    assert.throws(() => readInstalledPiSdkFamily(root, version));
  });
}
test("refuses relabelled installed package identity", (t) => {
  const root = installed(t);
  fs.writeFileSync(
    path.join(root, names[0], "package.json"),
    JSON.stringify({ name: "other", version }),
  );
  assert.throws(() => readInstalledPiSdkFamily(root, version));
});
test("refuses a symlinked package metadata escape", (t) => {
  const root = installed(t);
  const metadata = path.join(root, names[0], "package.json");
  const other = path.join(root, "other.json");
  fs.renameSync(metadata, other);
  fs.symlinkSync(other, metadata);
  assert.throws(() => readInstalledPiSdkFamily(root, version));
});
test("the canonical Pi bundle pins reviewed 1.10.0 and its complete locked family", () => {
  const source = {
    packageJson: fs.readFileSync(
      new URL("../../images/pi-node-base.bundle/package.json", import.meta.url),
    ),
    lockfile: fs.readFileSync(
      new URL(
        "../../images/pi-node-base.bundle/package-lock.json",
        import.meta.url,
      ),
    ),
  };
  assert.equal(inspectPiSdkBundleInputs(source).version, version);
});
