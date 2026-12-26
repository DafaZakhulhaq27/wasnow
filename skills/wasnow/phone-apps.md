# Before/after image of a phone or desktop app

`wasnow` cannot start these apps, so you take the two screenshots and it does the rest. Take the old one before you edit anything: the app still shows the old version then, and nothing has to be built twice.

The commands below use `settings` as the name of the screen. Use the real name, because the image gets it too. Keep the screenshots in `/tmp/wasnow`, outside the repository.

## 1. Before your first edit

Find the device:

```sh
adb devices                        # Android emulator or phone
xcrun simctl list devices booted   # iOS simulator
```

- **Nothing is running, or the app is not open:** ask the user to start the app in development mode, so your edits show up by themselves.
- **More than one device:** ask which one. Then use `adb -s <serial>`, or the UDID instead of `booted`.
- **A real iPhone:** these commands cannot reach it. Ask the user for both screenshots.
- **A desktop app:** skip the commands for phones. Take both screenshots with any tool, with the window at the same size.

Set the clock in the status bar to a fixed time, because it counts as a change:

```sh
# Android
adb shell settings put global sysui_demo_allowed 1
adb shell am broadcast -a com.android.systemui.demo -e command enter
adb shell am broadcast -a com.android.systemui.demo -e command clock -e hhmm 1200

# iOS simulator
xcrun simctl status_bar booted override --time 12:00
```

Open the screen you are going to change. If the app has deep links, use one. If not, ask the user to open the screen:

```sh
adb shell am start -W -a android.intent.action.VIEW -d "myapp://settings"   # Android
xcrun simctl openurl booted "myapp://settings"                              # iOS simulator
```

Take the screenshot:

```sh
mkdir -p /tmp/wasnow
adb exec-out screencap -p > /tmp/wasnow/settings-old.png                # Android
xcrun simctl io booted screenshot /tmp/wasnow/settings-old.png          # iOS simulator
```

Open it. It has to show the right screen, fully loaded, without a keyboard or a developer menu on top.

## 2. After your change

Wait for the app to reload. The same screen usually stays open. If the app went back to its first screen, open the screen again. A change in native code needs a new build with the command of the project.

Take the second screenshot the same way, as `/tmp/wasnow/settings.png`, with the same scroll position and the same data. Then run this from the folder of the app:

```sh
npx --yes wasnow --before-image /tmp/wasnow/settings-old.png --after-image /tmp/wasnow/settings.png
```

"no visible change" often means that the app still runs the old code. Reload it and take the second screenshot again.

At the end, give the user the normal status bar back:

```sh
adb shell am broadcast -a com.android.systemui.demo -e command exit   # Android
xcrun simctl status_bar booted clear                                  # iOS simulator
```

Continue with step 2 of [SKILL.md](SKILL.md): look at the image, then hand it over.

## The code was already changed

Take the new screenshot first. The old version then has to run once more. That can take several minutes and replaces the app on the device for a moment, so ask the user first. Put the old code in a folder of its own, and never use `git stash` or `git checkout` for this, because the user may have work that is not committed:

```sh
git worktree add --detach /tmp/wasnow/old "$(git merge-base origin/main HEAD)"
```

1. In that folder, install the packages and copy the `.env` files that git ignores.
2. Start the app from there. React Native and Expo need no new build if the native packages are the same: stop the development server, start it in the old folder and reload the app.
3. Take the old screenshot.
4. Start the app from the original folder again, and clean up with `git worktree remove --force /tmp/wasnow/old`.
