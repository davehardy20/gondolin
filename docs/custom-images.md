# Building Custom Images

Gondolin supports building custom guest images with your own package selection,
kernel configuration, and init scripts. This is useful for:

- Adding language runtimes (Rust, Go, Ruby, etc.)
- Pre-installing project dependencies
- Customizing the boot process
- Creating minimal images for faster startup

## Quick Start

```bash
# Generate a default configuration
gondolin build --init-config > build-config.json

# Edit the config to add packages, change settings, etc.
# Then build:
gondolin build --config build-config.json --output ./my-assets

# Use your custom image:
GONDOLIN_GUEST_DIR=./my-assets gondolin bash
```

`gondolin build` produces both qemu boot assets and libkrun-compatible boot
artifacts (`krun-kernel` + `krun-empty-initrd`) and records them in
`manifest.json`.

During image builds, Gondolin resolves exact-version prebuilt sandbox helper
binaries (`sandboxd`, `sandboxfs`, `sandboxssh`, and `sandboxingress`) and
caches them locally. Zig is not required for ordinary custom image builds.

Prebuilt example config with `postBuild.commands` (installs `llm` + plugin via pip):

```bash
gondolin build --config host/examples/llm.json --output ./llm-assets
GONDOLIN_GUEST_DIR=./llm-assets gondolin exec -- llm --help
```

Use an OCI image (Docker Hub/GHCR/private registry) as the rootfs base:

```json
{
  "arch": "aarch64",
  "distro": "alpine",
  "oci": {
    "image": "docker.io/library/debian:bookworm-slim"
  }
}
```

```bash
gondolin build --config host/examples/oci-debian.json --output ./oci-assets
```

## Build Requirements

Building custom images normally requires the following host tools:

| Tool | Purpose |
|------|---------|
| **cpio** | Creating initramfs archives |
| **lz4** | Initramfs compression |
| **e2fsprogs** | Creating/extending ext4 rootfs images (mke2fs, debugfs) |
| **Docker or Podman** *(optional)* | Pull/export OCI rootfs images (`oci.image`) |

Gondolin downloads prebuilt sandbox helper binaries automatically. Zig 0.17.0 is
only required for contributors or custom forks that explicitly build sandbox
helpers from source.

### macOS

```bash
brew install lz4 e2fsprogs
```

The build tries to locate `mke2fs` automatically (including common Homebrew
locations). If you still see `mke2fs: command not found`, make sure `mke2fs` is
available on your `PATH` (you can check where Homebrew installed it with
`brew --prefix e2fsprogs`).

### Linux (Debian/Ubuntu)

```bash
sudo apt install lz4 cpio e2fsprogs

# OCI rootfs ownership fixups may also need debugfs (Ubuntu/Debian include it in e2fsprogs)
```

## Configuration Reference

The build configuration is a JSON file. To generate a starting point, run:

```bash
gondolin build --init-config > build-config.json
```

Then pass it to the builder via `--config build-config.json`.

The file has the following structure:

```json
{
  "arch": "aarch64",
  "distro": "alpine",
  "env": {
    "FOO": "bar"
  },
  "alpine": {
    "version": "3.23.7",
    "kernelPackage": "linux-virt",
    "kernelImage": "vmlinuz-virt",
    "rootfsPackages": [
      "linux-virt",
      "rng-tools",
      "bash",
      "ca-certificates",
      "ca-certificates-bundle",
      "curl",
      "e2fsprogs",
      "e2fsprogs-extra",
      "nodejs",
      "npm",
      "uv",
      "python3",
      "openssh"
    ],
    "initramfsPackages": [],
    "krunfwVersion": "v5.2.1"
  },
  "rootfs": {
    "label": "gondolin-root"
  },
  "postBuild": {
    "copy": [
      {
        "src": "./dist/my-tool.tar.gz",
        "dest": "/tmp/my-tool.tar.gz"
      }
    ],
    "commands": [
      "pip3 install llm llm-anthropic"
    ]
  }
}
```

### Top-Level Options

| Field | Type | Description |
|-------|------|-------------|
| `arch` | `"aarch64"` \| `"x86_64"` | Target architecture |
| `distro` | `"alpine"` | Distribution (only Alpine is currently supported) |
| `env` | object \| string[] | Default environment variables baked into the guest image |
| `alpine` | object | Alpine-specific configuration |
| `oci` | object | OCI rootfs source (uses exported container filesystem as rootfs base) |
| `rootfs` | object | Rootfs image settings |
| `init` | object | Custom init script paths |
| `postBuild` | object | Host file copies + post-package commands executed in the rootfs |
| `container` | object | Container build settings (for cross-platform) |
| `sandboxdPath` | string | Path to custom sandboxd binary |
| `sandboxfsPath` | string | Path to custom sandboxfs binary |
| `sandboxsshPath` | string | Path to custom sandboxssh binary |
| `sandboxingressPath` | string | Path to custom sandboxingress binary |

### Sandbox Helper Binaries

By default, `gondolin build` resolves published sandbox helper binaries for the
exact installed package version and target architecture. Advanced users can
override this in two ways:

- Set `GONDOLIN_SANDBOX_HELPERS_DIR` to a directory containing
  `bin/sandboxd`, `bin/sandboxfs`, `bin/sandboxssh`, and `bin/sandboxingress`.
- Set all four build config fields: `sandboxdPath`, `sandboxfsPath`,
  `sandboxsshPath`, and `sandboxingressPath`. Partial overrides are rejected to
  avoid mixing helper versions.

Contributor source builds are opt-in. To build sandbox helpers from a local
checkout instead of using published helpers, install Zig 0.17.0 and set
`GONDOLIN_BUILD_SANDBOX_HELPERS_FROM_SOURCE=1`. If running outside the checkout,
set `GONDOLIN_GUEST_SRC` to the local `guest/` directory.

#### Baked-in environment (`env`)

`env` lets you bake a default environment into the image at build time.
These variables are exported by the guest init script right before `sandboxd`
starts, so they become the default environment for all `exec` commands unless
explicitly overridden.

Because `env` is stored in the image, **do not put real secrets here**.

### Alpine Configuration

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `version` | string | `"3.23.7"` | Alpine Linux version |
| `branch` | string | derived | Alpine branch (e.g., `"v3.23"`) |
| `mirror` | string | official CDN | Custom mirror URL |
| `kernelPackage` | string | `"linux-virt"` | Kernel package name |
| `kernelImage` | string | `"vmlinuz-virt"` | Kernel image filename |
| `rootfsPackages` | string[] | see below | Packages for the root filesystem |
| `initramfsPackages` | string[] | `[]` | Packages for the initramfs |
| `krunfwVersion` | string | `"v5.2.1"` | libkrunfw release tag used to fetch `krun-kernel` |

### OCI Support

When `oci` is set, Gondolin exports the OCI image filesystem and uses it as the rootfs base.
The Alpine minirootfs is still used for initramfs generation and kernel packaging.

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `image` | string | required | OCI image reference (`repo/name[:tag]` or `repo/name@sha256:...`) |
| `runtime` | `"docker" \| "podman"` | auto-detect | Runtime used for pull/create/export |
| `platform` | string | derived from `arch` | Platform passed to runtime (e.g. `linux/arm64`) |
| `pullPolicy` | `"if-not-present" \| "always" \| "never"` | `"if-not-present"` | Pull behavior before export |

Notes:

- `alpine.rootfsPackages` is ignored when `oci` is set
- `alpine.initramfsPackages` automatically includes the configured kernel package when `oci` is set
- The exported rootfs must contain `/bin/sh`, or provide a custom `init.rootfsInit`
- `container.force=true` is currently not supported together with `oci`

OCI support swaps the **root filesystem contents**, not the whole image build pipeline.
Gondolin still assembles boot artifacts from Alpine components, and then layers the
exported OCI filesystem on top as `rootfs.ext4`.

In practice, the build is split into two parts:

- **Boot layer (still Alpine-based):** kernel package selection, kernel image, and initramfs generation
- **Rootfs layer (from OCI):** userspace filesystem exported from `oci.image` (Debian, Ubuntu, etc.)

That is why OCI examples still use:

- `"distro": "alpine"`
- `alpine.kernelPackage` / `alpine.kernelImage`
- `alpine.initramfsPackages`

### Rootfs Configuration

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `label` | string | `"gondolin-root"` | Filesystem volume label |
| `sizeMb` | number | auto | Fixed size in MB (auto-calculated if omitted) |

### Init Configuration

| Field | Type | Description |
|-------|------|-------------|
| `rootfsInit` | string | Path to custom rootfs init script |
| `initramfsInit` | string | Path to custom initramfs init script |
| `rootfsInitExtra` | string | Path to a shell script appended to the rootfs init before sandboxd starts |

### Runtime Defaults

| Field | Type | Description |
|-------|------|-------------|
| `rootfsMode` | `"readonly" \| "memory" \| "cow"` | Default VM rootfs mode baked into `manifest.json` |

Example:

```json
{
  "runtimeDefaults": {
    "rootfsMode": "readonly"
  }
}
```

### Post-Build Configuration

Copy host files into the built rootfs and run shell commands after APK packages
are extracted.

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `copy` | `{ src, dest }[]` | `[]` | Copy host file/dir `src` into absolute guest path `dest` before commands |
| `commands` | string[] | `[]` | Commands executed in order via `/bin/sh -lc` inside chroot |

Notes:

- `postBuild.copy[].src` is resolved relative to the build config file path
- `postBuild.copy[].dest` must be an absolute guest path (for example `/tmp/tool.tgz`)
- Directory copies merge source contents into the destination directory
- `postBuild.copy` runs before `postBuild.commands`
- Commands run in a Linux chroot environment
- Native Linux builds need root privileges for chroot (or use `container.force=true`)
- On macOS, builds with `postBuild.commands` automatically use a container
- The build runtime architecture must match `arch` when using post-build commands

### Container Configuration

Used for the *build environment* (e.g., building Linux images on macOS).
This is separate from `oci`, which controls the guest rootfs source.

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `force` | boolean | `false` | Force container usage even on Linux |
| `image` | string | `"alpine:3.23"` | Container image to use |
| `runtime` | `"docker"` \| `"podman"` | auto-detect | Container runtime |

### Fixed Rootfs Size

By default, the rootfs size is auto-calculated. To set a fixed size:

```json
{
  "rootfs": {
    "sizeMb": 2048
  }
}
```

## Cross-Architecture Builds

Build images for a different architecture:

```bash
# Build for x86_64 on an ARM64 Mac
gondolin build --arch x86_64 --config build-config.json --output ./x64-assets

# Build for ARM64 on an x86_64 Linux host
gondolin build --arch aarch64 --config build-config.json --output ./arm64-assets
```

Cross-architecture builds may use a container (Docker/Podman) automatically
when native tools aren't available.

Note: krun boot artifact extraction falls back to `libkrunfw-<arch>.tgz` when a
prebuilt archive is unavailable; that fallback requires a host matching the
target architecture.

## Verifying Built Assets

After building, verify the assets are valid:

```bash
gondolin build --verify ./my-assets
```

This checks the manifest and file checksums.

## Using Custom Assets

### Environment Variable

```bash
GONDOLIN_GUEST_DIR=./my-assets gondolin bash
```

### Programmatic API

Point `imagePath` at the asset directory (it will use `manifest.json` when present):

```typescript
import { VM } from "@earendil-works/gondolin";

const vm = await VM.create({
  sandbox: {
    imagePath: "./my-assets",
  },
});

const result = await vm.exec("rustc --version");
console.log("exitCode:", result.exitCode);
console.log("stdout:\n", result.stdout);
console.log("stderr:\n", result.stderr);

await vm.close();
```

## Build Output

A successful build creates:

```text
my-assets/
  manifest.json        # Build metadata and checksums
  vmlinuz-virt         # Linux kernel (qemu/default)
  initramfs.cpio.lz4   # Compressed initramfs
  rootfs.ext4          # Root filesystem image
  krun-kernel          # libkrunfw-compatible kernel
  krun-empty-initrd    # Empty initrd for krun boot
```

The `manifest.json` contains the build configuration, timestamps, SHA-256
checksums for verification, and a deterministic `buildId` derived from those
checksums. When `oci.image` is used, it also records `ociSource` metadata
including the resolved image digest used during export.

That `buildId` is used by snapshots/checkpoints to locate the correct guest
assets without embedding absolute host paths.

## Worked Example: A Prepared Bundle Image

`images/pi-node-base.json` builds an Alpine guest with the pinned Pi runtime
and optional pre-installed repository dependency trees. The rootfs includes
`ripgrep` and `fd` for Pi's native `grep` and `find` tools, so those tools do not
need to download binaries when a task starts. Bundle provenance declares both
commands; accepting a built image still requires checking the actual guest
executables and versions. Existing images must be rebuilt to gain `fd`.

Its generated copy sources live under the gitignored `images/pi-bundle/` directory:

```text
images/pi-bundle/
  node_modules/                 # npm dependency tree baked into the image
  bin/<name>                    # symlinks into /usr/local/lib/node_modules/.bin/
  etc/gitconfig                 # system git config for guest-mounted worktrees
  pi-scratch/                   # skeleton HOME directory
  deps/<repoKey>/node_modules/   # per-repo Linux/musl dependency trees
  worker-tools/bin/              # verified Ruff and optional baked Biome link
  worker-tools/licenses/ruff/    # complete upstream license and notices
  worker-tools/provenance.json   # artifact URL, digest, and staged binary digests
  provenance.json               # target, runtime version, and lockfile digests
```

From the repository root, prepare the runtime-only bundle and build the image:

```bash
node scripts/prepare-pi-bundle.mjs --config images/pi-node-base.json --no-deps
node scripts/prepare-pi-worker-tools.mjs --bundle images/pi-bundle
node host/bin/gondolin.ts build --config images/pi-node-base.json --tag pi-node-base:local
```

The runtime bundle now pins Pi **1.10.0**. Preparation checks the captured
manifest and lockfile, then the installed coding-agent, AI, agent-core and TUI
package metadata before publishing the bundle. All four must have the same exact
version; a missing or mismatched family leaves the previous bundle intact.
Fresh provenance uses **schemaVersion 2**, including the Pi-bundle manifest and
lockfile SHA-256 digests and `piBundle.sdkFamily` actual installed versions.
Consumers must explicitly support v2; historical v1 provenance is not converted
or relabelled. No SDK code is imported for these checks.

The `--no-deps` recipe and current Image Release workflow build a runtime-only
image. They cannot qualify a Pi worker image that requires a baked `pi-config`
dependency tree. For that separate, reviewed workflow, use the exact clean merged
Pi source with `--deps pi-config=/absolute/reviewed/pi-source`, then build and
record the resulting rootfs digest and build ID. The consumer must verify actual
guest family versions against provenance and its reviewed target, the repository
lock hash and Node engine compatibility, then perform worker acceptance. A build
or matching version label alone is not worker acceptance.

The Pi worker recipe includes general-purpose Python 3 for scripts, bulk edits,
searches and other project work through the worker's existing shell tool.
`python3` and `python` use the same Alpine interpreter. The image also bakes
`pytest` (`python3 -m pytest`), jq, make and patch for offline work. The separate
worker-tool preparation pins official Ruff **0.17.7** Linux-musl wheels for
arm64/x64, verifies their SHA-256 before extracting the ELF executable, and
retains the complete MIT license and bundled notices at
`/usr/local/share/licenses/ruff/LICENSE`. Alpine's older Ruff package is omitted.
The exact official wheel URLs and digests live in `scripts/prepare-pi-worker-tools.mjs`;
update them through a reviewed recipe change when host tooling changes.
The build host needs `curl` and `unzip`; an optional `--ruff-wheel /path/to/wheel`
uses a previously downloaded artifact with the same mandatory digest check.
No guest pip or runtime download is required. Missing worker-tool preparation
fails the image's required copy step.

When a baked repository includes **Biome 2.6.11**, preparation checks its package
and target-musl executable before exposing it as `/usr/local/bin/biome`. It uses
the existing dependency tree and adds no npm dependency. A `--no-deps` bundle
has no Biome link and declares Biome absent. Run worker-tool preparation after
every runtime/dependency bundle refresh, including builds using `--deps`.
The staged artifact/version/digest record is available in the guest at
`/etc/pi-worker-tool-provenance.json`; image acceptance must still execute
`ruff --version` and, when present, `biome --version` in the actual VM.

These commands run inside the existing
sandbox workspace and network policy; they do not introduce a separate worker
profile or change the available Pi tools. The build provenance declares
`python3`, `python`, `pytest`, `jq`, `make` and `patch` present. Verified tool
preparation then declares `ruff` and the actual Biome availability so image verification checks
that the commands were actually included. Project-specific Python dependencies
still need to be prepared separately; the base image is not a complete Python
package environment for every project.

To bake a repository's dependencies, omit `--no-deps` and add
`--deps example=/absolute/path/to/repo` to the preparation command. Repeat
`--deps` for additional repositories, using keys that are unique ignoring
ASCII case so output directories are portable across build hosts. Each must
contain `package.json` and `package-lock.json`; installation happens in temporary
staging directories, not in those repositories. Only standalone npm inputs are
supported: no workspaces, local directories/tarballs, local dependency overrides,
or linked packages in the lockfile. Registry dependencies, npm aliases, remote
tarballs and qualified remote Git dependencies remain supported. Git inputs need
a URL or a provider prefix such as `github:owner/repo`; unqualified `owner/repo`
shorthand is rejected along with local paths. Unsupported inputs are rejected
before replacing an existing bundle. `--no-deps` overrides any supplied
`--deps` values.

The output must stay inside the checkout without overlapping input files or
repositories. Existing output is replaced only when it carries a matching
bundle ownership marker. Replacements are prepared beside the live bundle;
installation, validation or provenance failures leave the previous bundle intact.
Publication uses renames with rollback if the replacement cannot be moved into
place. If rollback itself fails, the error identifies the preserved backup and
lock: recover the backup before removing that lock. Preparations use a
repository-wide lock; inspect any active run before manually removing a stale
lock. Older generated bundles without a marker are deliberately refused rather
than silently overwritten. After successful publication, a cleanup failure is
reported separately; the completed new bundle remains available.

The Image Release workflow prepares this runtime-only bundle automatically when
`build_config` is `images/pi-node-base.json`. Each matrix job installs Linux/musl
dependencies for its guest CPU (`aarch64` → `arm64`, `x86_64` → `x64`), independent
of the build host. Other image configurations skip bundle preparation.

Two details that are easy to get wrong:

- The default Alpine `PATH` omits `/usr/local/bin`, so baked bin links are
  invisible unless the config also bakes `PATH` in `env`.
- `postBuild.commands` needs a Linux chroot and root, so this config uses
  `postBuild.copy` instead: symlinks, configuration files, and directory
  skeletons are prepared on the host rather than created in chroot.

Dependencies are installed for the guest, not the build host. For this Alpine
aarch64 image the preparation script uses:

```bash
npm ci --os=linux --cpu=arm64 --libc=musl --ignore-scripts \
  --include=prod --include=dev --include=optional --no-audit --no-fund
```

Without `--libc=musl`, npm skips the `*-musl` optional platform packages
(`@rollup/rollup-linux-arm64-musl`, `@ast-grep/napi-linux-arm64-musl`, ...), and
the baked tree fails inside the guest. The script checks required platform
packages and records the target and staged lockfile digests in `provenance.json`.
Explicit inclusion flags retain validation tools even when the host sets
`NODE_ENV=production` or npm omit settings. Provenance describes the staged
inputs actually installed, even if a source checkout changes during preparation.
All manifests and lockfiles are captured and checked before output replacement;
those same bytes are then installed, not reread from the source directories.
Consumers must compare that provenance with their requested dependency state
before relying on a baked tree for zero-install validation.

Lockfiles pin npm package resolution; they do not make the image assets
byte-for-byte reproducible. Preparation timestamps and filesystem metadata can
vary between builds. Verify the exact built image using the asset checksums in
`manifest.json`.

## Troubleshooting

### `mke2fs`: Command Not Found

Install e2fsprogs:

- macOS: `brew install e2fsprogs`
- Linux: `sudo apt install e2fsprogs`

On macOS, ensure `mke2fs` is on your `PATH` (use `brew --prefix e2fsprogs` to find where it was installed).

### `debugfs`: Command Not Found (OCI builds)

OCI rootfs builds run a post-processing pass to preserve tar UID/GID ownership metadata.
That pass needs `debugfs` from e2fsprogs.

- Debian/Ubuntu: included in `e2fsprogs`
- Alpine host: install `e2fsprogs-extra`

### Sandbox Helper Resolution Fails

By default, `gondolin build` downloads published sandbox helpers. If that fails,
set `GONDOLIN_SANDBOX_HELPERS_DIR` to a directory containing the four helper
binaries, or provide all four custom helper paths in the build config.

### `Cannot build sandbox helpers from source`

This contributor path only runs when
`GONDOLIN_BUILD_SANDBOX_HELPERS_FROM_SOURCE=1` is set. Install Zig 0.17.0 and run
from a Gondolin checkout, or set `GONDOLIN_GUEST_SRC` to a local `guest/`
directory. Unset the environment variable to use published helpers instead.

### Build Times Out / VM Doesn't Boot

Ensure the built architecture matches your host:

- Apple Silicon Macs: use `aarch64`
- Intel Macs / x86_64 Linux: use `x86_64`

### Package Not Found

Alpine packages are split across `main` and `community` repositories. Both are
enabled by default. Search for packages at <https://pkgs.alpinelinux.org/packages>

### Image Too Large

- Remove unnecessary packages from `rootfsPackages`
- The `linux-virt` kernel is smaller than `linux-lts`
- Set a fixed `rootfs.sizeMb` to prevent over-allocation
