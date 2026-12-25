# PC Monitor for an Android tablet

Turn a spare Android tablet into a live performance dashboard for your Windows PC. The tablet connects over its USB cable, so it needs no Wi-Fi and no network setup. The dashboard shows CPU, per-thread load, memory, the NVIDIA GPU, frame rate, disk, network and drive space, ten times a second.

## See it in action

These recordings show the real dashboard with made-up data.

### General work

The everyday layout, with the **Top apps** tile as a small task manager.

![General work: a build starts, and its process climbs to the top of the Top apps tile](docs/general-work.gif)

### Agent mode

While [T3 Code](#t3-code) runs, its tile takes the place of Top apps. It shows the coding-agent threads that wait on you, and how much is left of your AI usage limits. When the CPU gets busy, Top apps opens below it to show what is responsible.

![Agent mode: T3 Code opens, its tile shows waiting threads and usage limits, and Top apps opens below it when the CPU fills up](docs/agent-mode.gif)

### Gaming

When an app draws a high frame rate for 5 seconds, the dashboard takes it for a game and switches to your games layout. When the game closes, it switches back.

![Gaming: a game starts, and the dashboard switches to the Gaming layout](docs/gaming.gif)

### Games list

Games are added to the list by themselves. If the agent takes another app for a game, tap **Not a game**, and it is never added again.

![Games list: a video player is moved to the Not games list](docs/games-list.gif)

### Layouts

Save as many layouts as you like, and switch between them with a tap.

![Layouts: switching between saved layouts](docs/layouts.gif)

### Chart settings

Choose how far back the network and disk charts go, and drag the handles to size their zones.

![Chart settings: the time span changes to an hour, and the zones are resized](docs/chart-settings.gif)

### Layout editor

Drag, remove and add tiles, with a live preview of each tile. Every open dashboard changes with it.

![Layout editor: a tile is moved, one is removed and one is added](docs/layout-editor.gif)

### Portrait

Turn the tablet, and the tiles arrange themselves for portrait.

<img src="docs/portrait.png" alt="The dashboard in portrait" width="360">

## Features

- Live charts of the last 30 seconds, ten samples a second, with a solid 3-second average over the raw samples. The network and disk charts also show the last 15 minutes, 30 minutes or hour, compressed.
- CPU load and clock, with a bar for each thread and a dot that holds each thread's peak for 5 seconds.
- GPU load, temperature, power, VRAM, clocks and each fan's speed in % and RPM, with fan icons that turn at the fan's speed.
- Frame rate of the game you play, through Intel's PresentMon. Games are found by themselves, and the tile shows only while a game is open.
- Disk read, write and active time, network speeds, and the space on each drive.
- Orange highlights on any value that stays over its limit, such as a percentage over 90%.
- A layout editor: drag, add, remove and pin tiles, on the tablet or in a browser on the PC. Pins are kept separately for landscape and portrait.
- Saved layouts: keep several named layouts and switch between them.
- Optional T3 Code tiles: the coding-agent threads waiting on you and your AI usage limits, shown while T3 Code runs.
- A Top apps tile: the apps that use the most CPU, with their memory, like a small Task Manager. It shows while T3 Code is closed, so it can take the T3 Code tile's place.
- The tablet's screen stays on while it charges, and the dashboard opens by itself when you plug the tablet in.
- A tray icon on the PC shows the connection status.

## How it works

There are two parts:

- **The agent** (`agent/`) runs on the PC. It is a Node.js server with no dependencies. It reads the Windows performance counters, `nvidia-smi` and PresentMon, and it serves the dashboard on `127.0.0.1:8642`, which only the PC itself can reach. It runs `adb reverse` for each connected tablet, so the tablet can reach that port over the USB cable. When a tablet connects, the agent wakes its screen and opens the app.
- **The app** (`android/`) runs on the tablet. It shows the dashboard full screen and keeps the screen on while the tablet charges. The power button still turns the screen off. On battery, the normal screen timeout applies.

A small tray app (`tray/`) starts the agent, restarts it if it stops, and shows its status.

## Requirements

- Windows 10 or 11.
- [Node.js](https://nodejs.org/) on your `PATH`. It was tested with Node.js 24. The T3 Code tiles need Node.js 22.13 or later.
- `adb` from the [Android SDK Platform-Tools](https://developer.android.com/tools/releases/platform-tools), on your `PATH` or at `%LOCALAPPDATA%\Android\Sdk\platform-tools` (where Android Studio installs it).
- An Android tablet with Android 8.0 or later, [USB debugging](https://developer.android.com/studio/debug/dev-options) turned on, and an up-to-date Android System WebView (version 98 or later). The dashboard fits itself to the screen's size and shape. It was tested on one 8-inch Android 15 tablet. An iPad does not work, because the connection uses Android's `adb`.
- To build the app: JDK 17 and the Android SDK (platform 35). [Android Studio](https://developer.android.com/studio) installs both.
- Optional: an NVIDIA GPU for the GPU tiles, and PresentMon for the frame rate.

The repo has no binaries. You build the small Windows helpers and the Android app yourself, as described below.

## Set it up

### 1. Get the code and build the Windows helpers

```powershell
git clone https://github.com/jasbanza/pc-monitor-tablet.git
cd pc-monitor-tablet
.\tray\build.cmd
```

`build.cmd` uses the C# compiler that ships with Windows, so it needs no other tools. It builds the tray app and four helpers for the agent:

- `agent\sampler.exe` reads the Windows performance counters.
- `agent\foreground.exe` reports which app is in the foreground.
- `agent\tasks.exe` reports each running app's CPU and memory.
- `agent\gpufans.exe` reads each GPU fan's speed in RPM, which `nvidia-smi` does not report.

### 2. Add PresentMon for the frame rate (optional)

The **Frame rate** tile needs Intel's [PresentMon](https://github.com/GameTechDev/PresentMon). Download its console app to `tools\presentmon\PresentMon.exe`:

```powershell
New-Item -ItemType Directory -Force tools\presentmon
Invoke-WebRequest https://github.com/GameTechDev/PresentMon/releases/download/v2.6.1/PresentMon-2.6.1-x64.exe -OutFile tools\presentmon\PresentMon.exe
```

PresentMon needs your account to be in the Windows group "Performance Log Users". Run this once in a PowerShell window opened with **Run as administrator**:

```powershell
Add-LocalGroupMember -SID 'S-1-5-32-559' -Member "$env:USERDOMAIN\$env:USERNAME"
```

If the administrator window runs as a different account, put your own account name after `-Member`. Sign out of Windows and back in for the group to take effect. Until then, the tile shows "Sign out and in to enable".

Without PresentMon, the agent finds no games, so the Frame rate tile stays hidden.

### 3. Build and install the app on the tablet

Tell Gradle where the Android SDK is. Either set `ANDROID_HOME`, or create `android\local.properties` with your SDK path:

```properties
sdk.dir=C:/Users/YOUR_NAME/AppData/Local/Android/Sdk
```

Then build the app with JDK 17 and install it. Connect the tablet and accept the "Allow USB debugging?" prompt on it first.

```powershell
$env:JAVA_HOME = "C:\path\to\jdk-17"
cd android
.\gradlew.bat assembleDebug
adb install -r app\build\outputs\apk\debug\app-debug.apk
cd ..
```

You can also open the `android` folder in Android Studio and run the app from there.

The app stays installed like any other app. You only need to install it again after you change `android/`.

### 4. Start the tray app

```powershell
.\tray\PcMonitorTray.exe
```

The tray icon turns green when the tablet shows the dashboard. To start the tray app each time you log in, run this from the repo folder:

```powershell
New-ItemProperty -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' -Name 'PC Monitor' -Value "`"$PWD\tray\PcMonitorTray.exe`"" -PropertyType String -Force
```

You can turn it off again in Task Manager under Startup apps, or remove it:

```powershell
Remove-ItemProperty -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' -Name 'PC Monitor'
```

## Use it

The tray icon shows the connection status:

| Icon | Meaning |
|---|---|
| Green | The tablet is showing the dashboard. |
| Amber | The tablet is connected but the dashboard is not open, or the tablet needs attention (see the tooltip). |
| Gray | Waiting for the tablet, or the agent is starting. |
| Red | The agent stopped. The tray app restarts it by itself. |

Right-click the icon for **Reconnect tablet** (forward the port again and reopen the app), **Edit layout** and **Quit**.

Reconnecting is automatic. The agent checks for the tablet every 3 seconds, and the app reconnects to the agent by itself.

## Change the layout

Tap **Edit** at the top of the dashboard, or choose **Edit layout** in the tray menu to edit in a browser on the PC. In edit mode:

- Drag a tile onto another to move it.
- Tap **Pin** on a tile to fix it where it is, at its current width. The other tiles flow and stretch around pinned tiles. You cannot drag a pinned tile; tap **Unpin** to free it. A pin holds only in the orientation you made it in, because landscape and portrait use different grids.
- Tap **Remove** on a tile to take it off the dashboard.
- Tap **Add tile** to put back a removed tile or add an alternative one. The panel shows a live preview of each tile. **CPU with threads** and **GPU with graphics card** combine two tiles in one wide tile, and their **tall** versions stack the same parts in a narrow tile two rows high. **Disk with drives** puts the drive space beside the disk chart, and **CPU threads, small** shows the thread bars at half the width. The T3 Code tiles are described [below](#t3-code). **Top apps** shows the busiest apps, and it shows while T3 Code is closed, or while the [CPU is busy](#busy-cpu). **T3 Code with AI usage** and **Top apps** also come in tall versions, two rows high: the tall T3 Code tile adds the reset time of each usage limit, and the tall Top apps tile lists more apps.
- Tap **Reset layout** to restore the default tiles and remove all pins.

Some tiles show only at some times: Frame rate while a game is open, the T3 Code tiles while T3 Code runs, and Top apps while T3 Code is closed or the CPU is busy. A hidden tile stays in the layout, and the other tiles close the gap. In edit mode, hidden tiles show dimmed, with a note that says when they show, so that you can still move or remove them. To have Top apps take the T3 Code tile's place, put it right after the T3 Code tile.

Every open dashboard updates as you edit, so you can edit on the PC and watch the tablet change. When there are more tiles than fit, the dashboard scrolls.

### Saved layouts

Tap **Layouts** at the top of the dashboard to see your saved layouts:

- Tap a layout to switch to it. Every open dashboard switches with it.
- Type a name and tap **Save a copy** to save the layout in use under that name, and switch to the copy. Then change the copy in edit mode.
- Tap **Delete** to delete a layout. You cannot delete the last one.
- Under **While a game is open, use**, pick a layout for games. The dashboard switches to it while a game is open, and back to the layout in use when the game closes. To edit the games layout, open a game, or switch to the games layout for a moment.

Edits always change the layout in use. The agent saves all the layouts, and the chart settings, in `agent/layout.json`.

## Update rate and highlights

The dashboard updates ten times a second, and each chart shows the last 30 seconds. The network and disk charts also show [the time before that](#the-network-and-disk-charts). The agent sends each reading as soon as it reads the counters, so it skips no reading and sends none twice. GPU power is the driver's instant reading, not its 1-second average; the driver updates it about four times a second.

Three things keep the fast values readable without slowing them down:

- Each chart draws the average of the last 3 seconds as a solid line, over the samples at 75% opacity in the same color. The memory chart has no average, and its scale is fixed at 0 to 100%. The other charts scale to the highest value in view.
- A white dot on each CPU thread bar marks the thread's peak. It holds for 5 seconds or until a higher peak.
- The busiest-thread %, the CPU clock, the network speeds and the disk Read, Write and Active values show the highest value of the last 300 ms.

### The network and disk charts

These charts have three zones, with the time compressed more the further back it goes. Tap **Charts** at the top of the dashboard to set them:

- Under **Go back**, pick 15 minutes, 30 minutes or 1 hour.
- Drag the two handles under the preview to set how much of the chart each zone takes. A compressed zone takes at least 10%, and the last 30 seconds take at least 20%.

Below the handles, the panel shows the time that each zone covers and how much time one point stands for. That size follows from the zone's width: a wider zone gets finer points, from 5 seconds up to 5 minutes. With the starting widths, the zones are:

| Go back | Left, 15% | Middle, 25% | Right, 60% |
|---|---|---|---|
| 15 minutes, the starting value | 5 to 15 minutes ago, 1 point = 30 s | 30 s to 5 minutes ago, 1 point = 10 s | Last 30 s, 1 point = 0.1 s |
| 30 minutes | 5 to 30 minutes ago, 1 point = 1 min | 30 s to 5 minutes ago, 1 point = 10 s | Last 30 s, 1 point = 0.1 s |
| 1 hour | 10 minutes to 1 hour ago, 1 point = 2 min | 30 s to 10 minutes ago, 1 point = 15 s | Last 30 s, 1 point = 0.1 s |

In the two compressed zones, the fainter line is the highest value in each point's time, and the solid line is the average. These two zones share a scale of their own, with its highest value at the top, so that a big download 10 minutes ago does not flatten the last 30 seconds.

The settings hold for both charts, in every layout and on every open dashboard. The agent always keeps the last hour in memory, so a longer span shows at once. The hour starts again when the agent restarts.

### Highlights

A value is over its limit when its average over the last 3 seconds is above that limit. It counts as over until the average has stayed under the limit for 10 seconds. The limits are:

- 80% for CPU.
- 90% for any other percentage: a single CPU thread, memory, GPU, VRAM, GPU power against its limit, the fans and disk Active.
- Less than 10% left of an AI usage limit.
- 65 °C for GPU temperature.
- 100 Mbps for network speed, down or up.

While a value is over its limit, its tile gets an orange border, and the value, its chart or its meter turn orange. Two cases keep the normal border: a single busy CPU thread turns only its number orange, and a drive more than 90% full turns only its meter orange.

![Orange highlights](docs/highlights.png)

*Made-up values that put several limits over at once: the GPU's load, temperature, power and VRAM, the busiest CPU thread, the download speed, and drive C:.*

The fan icons turn a small step with each sample, not in a smooth animation. The test tablet stalls for about 66 ms after each sample, so a smooth spin would stutter.

On the test tablet (an 8-inch Android 15 tablet with a Unisoc SC9863A), the dashboard uses about 135% of one core, out of eight. That is more than 100% because the work runs on several threads at once, each on its own core: the page, the WebView's GPU thread, which draws the charts, and Android's render thread.

## Frame rate and games

The **Frame rate** tile shows the FPS of the game you play, with its name. The FPS is the number of frames the game presented in the last second. The tile shows only while a game is open, because the frame rate of other apps tells you little.

The agent finds games by itself. When an app in the foreground draws 30 frames a second or more for 5 seconds in a row, the agent puts it on the games list. A game counts as open from its first frame until no process of its name runs, so the tile stays when you switch away from the game. It then shows 0 fps if the game stops drawing. When two games are open, the tile shows the one in the foreground.

Tap **Games** at the top of the dashboard to see the list:

- Tap **Not a game** next to an app that the agent took for a game by mistake, such as a video player. It moves to the **Not games** list, folded away below the games, and the agent does not add it again.
- Open **Not games** and tap **Is a game** to move an app back.

The Not games list starts with apps that often draw fast but are not games, such as web browsers, Discord, Steam's overlay, Unreal Editor and T3 Code. The agent saves both lists in `agent/games.json`.

## T3 Code

If you use T3 Code, a desktop app for AI coding agents, three tiles show what needs you:

- **T3 Code** shows how many threads are waiting on you, with their titles, and then the threads that are working.
- **AI usage** shows how much is left of each provider's usage limits, for example Claude's 5-hour and 7-day limits, with the time until each resets. Each bar starts full and runs down as you use the limit. A white mark on the bar shows how much of the window's time is left: when the bar ends to the right of the mark, you are using the limit more slowly than the window passes. Claude, Codex and Gemini show their logos instead of their names.
- **T3 Code with AI usage** shows both in one wide tile, with one line for each provider and no reset times.

A thread waits on you when its agent asks you a question, or when its latest run ended (Done, Failed or Stopped) after you last opened the thread. Settled, snoozed and archived threads are left out, and so are subagent threads, because their parent thread reports them.

The agent reads T3 Code's thread database and its usage caches in `%USERPROFILE%\.t3` every 2 seconds. It only reads them and never writes to them. The tiles are hidden while T3 Code is not running, and the other tiles close the gap. The tiles stay in the layout, so they come back when T3 Code starts.

These files are T3 Code's own, not a public interface, so a T3 Code update can change them. If the agent cannot read the threads, the T3 Code tile says so, and the usage still works.

### Busy CPU

While the CPU is [over its limit](#highlights) of 80%, Top apps opens below T3 Code so that you can see which app is responsible. The tall T3 Code tile shrinks to the upper half of its place, and Top apps takes the lower half, so no other tile moves. It closes again when the CPU has stayed under the limit for 10 seconds.

This needs a layout with **T3 Code with AI usage, tall** and either Top apps tile. It does not happen while a game is open.

## Troubleshooting

The tray icon's tooltip says what is wrong.

- **The tray says "Tablet not responding: change its USB mode".** Sometimes the tablet's debugging link stalls while the cable stays connected: Windows still lists the tablet, but adb gets no answer. Open the tablet's USB notification and pick a different USB mode, which restarts the link. Any USB mode works while USB debugging is on.
- **"Allow USB debugging on the tablet".** Accept the "Allow USB debugging?" prompt on the tablet.
- **"Waiting for the tablet" does not change.** Run `adb devices`. If the tablet is not listed, check the cable and make sure USB debugging is on.
- **"adb not found".** Install the Android SDK Platform-Tools, and put `adb` on your `PATH`.
- **To see the agent's log**, quit the tray app and run `start-agent.cmd`.

## Change the code

- The dashboard (`agent/public/`) is plain HTML, CSS and JavaScript, and the agent serves it. The tablet reloads the page each time the agent starts, so to see your changes there, quit the tray app and start it again.
- After you change `tray/PcMonitorTray.cs` or a helper in `agent/`, quit the tray app and run `tray\build.cmd` again.
- After you change `android/`, rebuild and reinstall the app.
- To record the pictures in this README again, run `node tools/demo/record.js`. It plays made-up data through the real dashboard in Microsoft Edge, and takes about half a minute. Add names to record only some, for example `gaming portrait`. The GIFs need Python with Pillow (`pip install pillow`). The scenes are in `tools/demo/stage.js`.
- To use a different port, set `PC_MONITOR_PORT` for the agent and change `DASHBOARD_URL` in `MainActivity.kt`.

## Notes

- CPU temperature is not shown. Windows does not expose a real CPU temperature without a kernel driver such as LibreHardwareMonitor's.
- GPU figures come from `nvidia-smi` and the NVIDIA driver, so the dashboard shows only NVIDIA cards. The card's maker (for example ASUS) comes from its PCI subsystem ID.
- `android/gradle/wrapper/gradle-wrapper.jar` is the standard Gradle wrapper, which downloads Gradle for the build.
- The provider logos come from [Simple Icons](https://simpleicons.org/) (CC0). Each logo is a trademark of its owner.

## License

[MIT](LICENSE)
