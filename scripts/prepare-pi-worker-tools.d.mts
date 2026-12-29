import type { ImageProvenance } from "./prepare-pi-bundle.mjs";

export const RUFF_VERSION: "0.17.7";
export const BIOME_VERSION: "2.6.11";
export interface RuffArtifact {
  /** Exact official PyPI musllinux wheel URL */
  url: string;
  /** Expected archive SHA-256, lowercase hex */
  sha256: string;
}
export const RUFF_ARTIFACTS: Readonly<Record<"arm64" | "x64", Readonly<RuffArtifact>>>;
export interface RuffProvenance {
  version: string;
  url: string;
  archiveSha256: string;
  binarySha256: string;
  license: string;
  licenseSha256: string;
}
export interface BiomeProvenance {
  version: string;
  repoKey: string;
  package: string;
  binarySha256: string;
}
export function assertMuslElf(data: Buffer, cpu: string): void;
export function stageRuffArchive(
  archive: string,
  artifact: RuffArtifact,
  cpu: string,
  output: string,
  readEntry?: (entry: string) => Buffer,
): RuffProvenance;
export function exposeBiome(bundle: string, provenance: ImageProvenance, output: string): BiomeProvenance | undefined;
export function preparePiWorkerTools(options: {
  /** Owned output of prepare-pi-bundle */
  bundle?: string;
  /** Optional local wheel; the same official digest is always verified */
  ruffWheel?: string;
}): {
  schemaVersion: 1;
  target: ImageProvenance["target"];
  ruff: RuffProvenance;
  biome?: BiomeProvenance;
};
