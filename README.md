<p align="center"><img src="branding/icon.png" alt="ps2build" width="120"></p>

<h1 align="center">setup-sdk</h1>

This action sets up a PlayStation 2 build environment for use in GitHub Actions. It does these steps:

- It downloads [ps2build](https://github.com/ps2build/ps2build) and adds it to `PATH`.
- It installs the toolchain, the build tools, and the `sdk-core` and `sdk-world` packages from their releases.
- It keeps the downloads in a cache.
- It gives the SDK folder to the steps that follow, as the `sdk-path` output and the `PS2BUILD_SDK` environment variable.

The action operates on Linux x64 and Windows x64 runners.

## Usage

See [action.yml](action.yml).

```yaml
- uses: ps2build/setup-sdk@v1
  with:
    # The ps2build release tag to download, or "latest".
    # Default: latest
    version: 'latest'

    # The component names to install. Use commas or new lines between the names.
    # Default: all components
    components: 'toolchain,tools,ninja'

    # Set this option to "true" to install the components again.
    # Default: false
    force: false
```

**Basic:**

```yaml
steps:
  - uses: actions/checkout@v7
  - uses: ps2build/setup-sdk@v1
  - run: ps2build build
```

**A specified ps2build release:**

```yaml
steps:
  - uses: actions/checkout@v7
  - uses: ps2build/setup-sdk@v1
    with:
      version: 'v2026.11.11'
  - run: ps2build build
```

## Build the SDK packages from source

To build `sdk-core` or `sdk-world` from source, do not install the prebuilt SDK packages. Set `components` to the toolchain and the tools only:

```yaml
steps:
  - uses: actions/checkout@v7
  - uses: ps2build/setup-sdk@v1
    with:
      components: toolchain,tools,ninja
  - run: ps2build install
```

## Outputs

| Output | Description |
|---|---|
| `version` | The ps2build release tag that the action installed. |
| `sdk-path` | The folder that contains ps2build and the installed components. |

The action also sets the `PS2BUILD_SDK` environment variable to the same folder for the steps that follow.

## Use the SDK folder

The SDK folder is in the tool directory of the runner. Do not write its path into a workflow. Read it from `PS2BUILD_SDK`:

```yaml
steps:
  - uses: actions/checkout@v7
  - uses: ps2build/setup-sdk@v1
  - run: cmake -S . -B build -G Ninja -DCMAKE_TOOLCHAIN_FILE="$PS2BUILD_SDK/cmake/ps2-ee-gcc.cmake"
  - run: cmake --build build
```

## Caching

- The action keeps the ps2build executable in the tool cache of the runner.
- If you set `components`, the action also keeps the installed components in the Actions cache. On the next run, the action updates only the components that have a new release.
- If `force` is `true`, the action does not use these caches.

## License

The scripts and documentation in this project are released under [CC0 1.0](LICENSE).

## Contributions

Contributions are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md).
