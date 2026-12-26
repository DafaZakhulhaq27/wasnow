# wasnow

**One command turns your UI change into a before/after image for the pull request.**

```sh
npx wasnow /settings
```

![Before: a long email address runs under the Editor badge. After: the address is cut off with an ellipsis.](https://raw.githubusercontent.com/DafaZakhulhaq27/wasnow/main/docs/example.png)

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

```sh
npx wasnow                            # the home page
npx wasnow /settings /billing         # several pages
npx wasnow --mobile --dark            # phone size, dark theme
npx wasnow / --click "text=Log in"    # open a dialog or a menu first
npx wasnow --base v2.1.0              # compare with a tag, branch or commit
npx wasnow --after-url http://localhost:3000   # use the dev server you already have open
npx wasnow --before-url https://example.com    # compare with production
```

| Option | |
| --- | --- |
| `--base <ref>` | What to compare with. Default: where your branch left the main branch |
| `--cmd <command>` | How to start the app. `{port}` becomes a free port |
| `--before-url`, `--after-url` | Use a site that is already running |
| `--before-image`, `--after-image` | Use two PNG screenshots you already have. Works with `--full` and `--out` only |
| `--click <selector>` | Click this before the screenshot. Can be repeated |
| `--wait <selector>` | Wait until this is visible |
| `--mobile`, `--viewport <WxH>` | 390×844, or any size. Default: 1280×800 |
| `--dark` | Ask for the dark theme |
| `--full` | Keep the whole page instead of cropping |
| `--out <folder>` | Where to save. Default: `.wasnow` |
| `--timeout <seconds>` | How long the app may take to start. Default: 120 |

Selectors are [Playwright selectors](https://playwright.dev/docs/other-locators), so both `#menu` and `text=Log in` work.

## Phone and desktop apps

`wasnow` cannot start these for you. Take the two screenshots yourself, or let [your AI agent](#use-it-with-your-ai-agent) take them. It finds the change, crops both and puts them in one image:

```sh
npx wasnow --before-image old.png --after-image new.png
```

Take both on the same device or simulator. The clock in the status bar counts as a change, so set it to a fixed time first:

```sh
# Android
adb shell settings put global sysui_demo_allowed 1
adb shell am broadcast -a com.android.systemui.demo -e command enter
adb shell am broadcast -a com.android.systemui.demo -e command clock -e hhmm 1200
adb exec-out screencap -p > new.png

# iOS simulator
xcrun simctl status_bar booted override --time 12:00
xcrun simctl io booted screenshot new.png
```

To get the normal status bar back, run `adb shell am broadcast -a com.android.systemui.demo -e command exit` or `xcrun simctl status_bar booted clear`.

## Use it with your AI agent

`wasnow` has no AI in it, but a coding agent can run it for you. This adds a [skill](skills/wasnow/SKILL.md) that tells the agent when to make the image, to look at it, and to ask you before uploading it:

```sh
npx skills add DafaZakhulhaq27/wasnow --global
```

It works in all your projects and adds nothing to the repository. To share it with your team instead, leave out `--global` and commit the files.

The installer finds the agents you have. To pick one yourself, add its option:

| Agent | Option | Call it by name |
| --- | --- | --- |
| Claude Code | `--agent claude-code` | `/wasnow` |
| GitHub Copilot (CLI, VS Code) | `--agent github-copilot` | `/wasnow` |
| Cursor | `--agent cursor` | `/wasnow` |
| Codex | `--agent codex` | `$wasnow` |
| Gemini CLI | `--agent gemini-cli` | "use the wasnow skill" |

[Many other agents](https://github.com/vercel-labs/skills/blob/main/docs/agents.md) work the same way. Then ask in your own words:

> Make the sidebar narrower on phones and show me a before/after image.

This also works for a phone app that runs in an emulator, in the iOS simulator or on an Android phone. The agent takes one screenshot before its first edit and one after it. Start the app in development mode first, and open the screen if the app has no deep links.

**Your agent has no skills?** Put this in its instructions file, such as `AGENTS.md` or `.github/copilot-instructions.md`:

```md
After a visible UI change, run `npx --yes wasnow <path of the page>` and look at
the image it saves in `.wasnow/`. Ask me before uploading it anywhere.

In a phone app, take a screenshot with adb or simctl before your first edit and one after it. Then run
`npx --yes wasnow --before-image old.png --after-image new.png`.
```

**The command is blocked?** Some agents, such as Codex, run commands without network access. `wasnow` starts your app and a browser, so allow the command when the agent asks.

## Use it in GitHub Actions

The action runs `wasnow` on every pull request and shows the images in a comment. The next push updates that comment. Without a visible change it does not comment.

Save this as `.github/workflows/wasnow.yml`, and list your pages in `args`:

```yaml
name: wasnow

on: pull_request

permissions:
  contents: write # to store the images
  pull-requests: write # to comment

concurrency:
  group: wasnow-${{ github.ref }}
  cancel-in-progress: true

jobs:
  wasnow:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: actions/setup-node@v7
        with:
          node-version: 24
      - run: npm ci
      - uses: DafaZakhulhaq27/wasnow@v0
        with:
          args: /settings /billing --mobile
```

| Input | |
| --- | --- |
| `args` | Pages and options, the same as on the command line. Default: `/` |
| `working-directory` | Folder of the app in a monorepo. Default: `.` |

- **Environment variables** your app needs have to be set in the workflow, because `.env` files are not in the repository.
- **The images** are stored in your repository under `refs/wasnow/`. They do not show up as a branch and are not downloaded by `git clone`. In a public repository they are public.
- **Pull requests from forks** get no comment, because GitHub gives them a token that cannot write. Their images are in the artifacts of the run. Do not switch to `pull_request_target` to get around this: it would run the code of a stranger with a token that can change your repository.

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
