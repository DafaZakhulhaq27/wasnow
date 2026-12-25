# wasnow

**One command turns your UI change into a before/after image for the pull request.**

```sh
npx github:DafaZakhulhaq27/wasnow /settings
```

![Before: a long email address runs under the Editor badge. After: the address is cut off with an ellipsis.](docs/example.png)

You changed some CSS. The reviewer sees a diff and has to guess what it looks like. Taking the two screenshots yourself means stashing your work, starting the old version, finding the same spot twice and cropping both images the same way.

`wasnow` does that for you, on your own computer. No AI, no account, no config file, and nothing to install in the repository. That makes it handy for open source, where you cannot add a bot to someone else's project.

## What it does

1. Checks out the commit your branch started from in a temporary folder. Your files and your uncommitted changes stay as they are.
2. Starts the old and the new version next to each other with your own `dev` script.
3. Takes the same screenshot of both, with the same clock and with animations off.
4. Finds what changed and crops both images to it. Content that only moved down does not count as changed.
5. Saves one image in `.wasnow/`, a folder that git ignores. Drag it into your pull request.

If nothing changed, it says so. That is a useful answer for a refactor.

## Usage

`wasnow` is not on npm yet. Until it is, type `npx github:DafaZakhulhaq27/wasnow` where it says `wasnow` below.

```sh
wasnow                            # the home page
wasnow /settings /billing         # several pages
wasnow --mobile --dark            # phone size, dark theme
wasnow / --click "text=Log in"    # open a dialog or a menu first
wasnow --base v2.1.0              # compare with a tag, branch or commit
wasnow --after-url http://localhost:3000   # use the dev server you already have open
wasnow --before-url https://example.com    # compare with production
```

| Option | |
| --- | --- |
| `--base <ref>` | What to compare with. Default: where your branch left the main branch |
| `--cmd <command>` | How to start the app. `{port}` becomes a free port |
| `--before-url`, `--after-url` | Use a site that is already running |
| `--click <selector>` | Click this before the screenshot. Can be repeated |
| `--wait <selector>` | Wait until this is visible |
| `--mobile`, `--viewport <WxH>` | 390×844, or any size. Default: 1280×800 |
| `--dark` | Ask for the dark theme |
| `--full` | Keep the whole page instead of cropping |
| `--out <folder>` | Where to save. Default: `.wasnow` |
| `--timeout <seconds>` | How long the app may take to start. Default: 120 |

Selectors are [Playwright selectors](https://playwright.dev/docs/other-locators), so both `#menu` and `text=Log in` work.

## Requirements

- Node.js 22.13 or later, and git
- Chrome or Edge. The one you have is used, nothing is downloaded
- An app that starts with a `dev`, `start` or `serve` script, or a folder with an `index.html`

Works on macOS and Linux. Tried with Vite and Next.js. Windows is not supported yet.

## Good to know

- **Installed packages** are copied from your `node_modules`. If the lockfile changed, the old versions are installed instead.
- **`.env` files** that git ignores are copied to the temporary folder, so the old version can start. The folder is deleted at the end, also after Ctrl+C.
- **Both versions use the same database** and other services your `.env` points to.
- **Pages behind a login** are not supported yet, unless `--click` is enough to get in.
- **Random content**, such as a shuffled list, shows up as a change.
- **Next.js** allows one dev server per folder. If yours is already running, pass it with `--after-url`.

## Development

```sh
npm install
npm test
npm run build
```

## License

MIT
