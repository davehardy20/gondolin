/** Pi runtime family metadata for image construction; never evaluates SDK code. */
import fs from "node:fs";
import path from "node:path";

const names = Object.freeze([
  "@earendil-works/pi-coding-agent",
  "@earendil-works/pi-ai",
  "@earendil-works/pi-agent-core",
  "@earendil-works/pi-tui",
]);
const stableVersion = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const fail = () => {
  throw new Error("Pi bundle SDK family identity mismatch");
};

/** Validate captured npm inputs before installation or output replacement. */
export function inspectPiSdkBundleInputs(snapshot) {
  const manifest = JSON.parse(snapshot.packageJson.toString("utf8"));
  const lock = JSON.parse(snapshot.lockfile.toString("utf8"));
  const version = manifest.dependencies?.[names[0]];
  if (
    typeof version !== "string" ||
    !stableVersion.test(version) ||
    ![2, 3].includes(lock.lockfileVersion) ||
    lock.packages?.[""]?.dependencies?.[names[0]] !== version
  )
    fail();
  for (const name of names) {
    if (lock.packages[`node_modules/${name}`]?.version !== version) fail();
  }
  for (const [location, metadata] of Object.entries(lock.packages)) {
    if (
      names.some(
        (name) =>
          location === `node_modules/${name}` ||
          location.endsWith(`/node_modules/${name}`),
      ) &&
      (metadata?.version !== version || metadata?.link === true)
    )
      fail();
  }
  return Object.freeze({ package: names[0], version });
}

/** Return actual installed versions, rather than copying desired manifest labels. */
export function readInstalledPiSdkFamily(nodeModules, version) {
  if (typeof version !== "string" || !stableVersion.test(version)) fail();
  const root = fs.realpathSync(nodeModules);
  const family = {};
  for (const name of names) {
    const dir = path.join(root, name);
    const file = path.join(dir, "package.json");
    if (fs.realpathSync(dir) !== dir || fs.realpathSync(file) !== file) fail();
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size < 2 || stat.size > 262144) fail();
    const metadata = JSON.parse(fs.readFileSync(file, "utf8"));
    if (metadata.name !== name || metadata.version !== version) fail();
    family[name] = metadata.version;
  }
  return Object.freeze(family);
}
