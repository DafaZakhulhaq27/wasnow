---
name: wasnow
description: Makes one before/after image of a UI change with the wasnow command, for websites and for phone and desktop apps. Use after changing how a web page looks (CSS, layout, components, text), when opening or updating a pull request with a visible change, or when the user asks for a before/after screenshot or wants to check that a refactor changed nothing visually. For an app that is not a website (React Native, Expo, Flutter, Android, iOS, desktop), use it BEFORE the first edit to the UI, because the old screenshot has to be taken then.
---

# Before/after image with wasnow

`wasnow` starts the old and the new version of the app, takes the same screenshot of both, and saves one image cropped to what changed. It leaves the user's files and uncommitted changes alone.

**Is it a phone or desktop app, not a website?** Follow [phone-apps.md](phone-apps.md) instead of step 1, starting before your first edit.

## 1. Run it

Work out which pages the change is visible on, then run this from the folder of the app (in a monorepo, the package with the `dev` script):

```sh
npx --yes wasnow /settings
```

Several pages can be given at once. Allow up to three minutes, because it starts two dev servers.

| Situation | Add |
| --- | --- |
| The change is in a dialog, menu or tab | `--click "text=Log in"` (repeatable, Playwright selectors) |
| The page loads its data late | `--wait "#chart"` |
| The change is for phones | `--mobile` |
| The change is in the dark theme | `--dark` |
| The dev server is already running, and the app is Next.js | `--after-url http://localhost:3000` |
| The app does not start with `dev`, `start` or `serve` | `--cmd "npm run web -- --port {port}"` |
| Compare with something else than the start of the branch | `--base <branch, tag or commit>` |

`npx --yes wasnow --help` lists the rest.

If it cannot open a port, reach npm or start the browser, a sandbox is probably blocking it. Ask the user to allow the command instead of working around it.

## 2. Look at the image

The command prints where it saved each image, such as `.wasnow/settings.png`. Open it and check that it shows the change you meant to make and nothing you did not expect.

- **"no visible change"** is a good result for a refactor. Otherwise you have the wrong page, or the change needs `--click`, `--wait`, `--mobile` or `--dark`.
- **A change you did not expect** may be a bug in your work, or content that is random on every load. Find out which, and tell the user.

## 3. Hand it over

Tell the user where the image is and what it shows. Do not commit it: git ignores `.wasnow/` on purpose.

Uploading publishes the image, and it can contain private data from the user's local database. Add it to a pull request only if the user asked for that or agrees. With GitHub CLI 2.99 or later:

```sh
gh pr comment --attach '.wasnow/settings.png#Before and after: the settings page'
```

With an older version, ask the user to drag the image into the pull request.
