import type { Buffer } from "node:buffer";
export interface PiBundleInputs {
  packageJson: Buffer;
  lockfile: Buffer;
}
export function inspectPiSdkBundleInputs(snapshot: PiBundleInputs): Readonly<{ package: string; version: string }>;
export function readInstalledPiSdkFamily(nodeModules: string, version: string): Readonly<Record<string, string>>;
