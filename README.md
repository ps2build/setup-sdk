<p align="center"><img src="branding/icon.png" alt="ps2build" width="120"></p>

<h1 align="center">setup-sdk</h1>

`setup-sdk` is a GitHub Action. It prepares a runner to build a PlayStation 2 program.

The action does these steps:

1. It downloads [ps2build](https://github.com/ps2build/ps2build) into the install directory.
2. It adds the install directory to `PATH`.
3. It runs `ps2build update`. This command installs the toolchain, the build tools, and the `sdk-core` and `sdk-world` packages from their releases.

## Usage

```yaml
- uses: ps2build/setup-sdk@v1
```

### Build the SDK packages from source

To build `sdk-core` or `sdk-world` from source, do not install the prebuilt SDK packages. Set `components` to the toolchain and the tools only:

```yaml
- uses: ps2build/setup-sdk@v1
  with:
    components: toolchain,tools,ninja
```

## Inputs

| Input | Default | Description |
|---|---|---|
| `version` | `latest` | The ps2build release tag to download, or `latest`. |
| `components` | all | The component names to install. Use commas or new lines between the names. Example: `toolchain,tools,ninja`. |
| `force` | `false` | If the value is `true`, the action installs the components again. |

## Install directory

The action installs into the tool directory of the runner. Other setup actions put their tools in the same directory.

| Runner | Directory |
|---|---|
| Linux, GitHub-hosted | `/opt/hostedtoolcache/ps2build-sdk/x64` |
| Windows, GitHub-hosted | `C:\hostedtoolcache\windows\ps2build-sdk\x64` |
| Self-hosted | `ps2build-sdk/x64` in the directory that `RUNNER_TOOL_CACHE` gives |

On a self-hosted runner, the directory stays between jobs. Then the action updates only the components that have a new release.

## Outputs

| Output | Description |
|---|---|
| `version` | The ps2build release tag that the action installed. |

## Runners

The action operates on Linux x64 and Windows x64 runners. It stops with an error on other runners.

## Cache

- The action keeps the ps2build executable in the tool cache of the runner.
- If you set `components`, the action also keeps the install directory in the Actions cache. On the next run, the action updates only the components that have a new release.
- If `force` is `true`, the action does not use these caches.

## Development

1. Run `npm ci`.
2. Change the code in `src/`.
3. Run `npm run build`.
4. Commit `dist/` together with the change to `src/`.

## License

[CC0 1.0](LICENSE).
