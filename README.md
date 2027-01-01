# Director

Director is a desktop app for people who work with Claude Code and Codex. You tell one agent, the Director, what you want. It splits the work between other agents. You see all of them on a map, and the work itself on a checklist.

Director runs your own Claude Code and Codex, with your own accounts, on your own computer.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/director/window-dark.png">
  <img src="docs/assets/director/window-light.png" alt="The Director window: a chat on the left, the agent map in the middle, the checklist on the right, and the computer and limits below">
</picture>

The pictures on this page show a made-up project.

**Install:** [Windows](#install-on-windows) · [Linux](#linux) · [Mac](#mac)

## What it does

### The map

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/director/map-dark.png">
  <img src="docs/assets/director/map-light.png" alt="The agent map: a Director, three managers and their helpers, each with its program and its working time">
</picture>

- The **Director** is the agent you talk to. It starts managers.
- A **manager** looks after one subject. It starts helpers and checks what they hand in.
- A **helper** does one job and hands in the result.

Each agent has a row with its program, its name, how long it has worked in its present chat and whether it is working. An agent that waits says what for when Director can tell, such as a helper or an answer from you. Claude Code and Codex agents can be in the same team. A command that an agent left running is a small icon beside the agent's logo; click it to see what it does. Click an agent to open its chat.

You can change what each role is told, or add nothing, under **Settings → Roles**.

### The checklist

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/director/checklist-dark.png">
  <img src="docs/assets/director/checklist-light.png" width="420" alt="The checklist: a question for you on top, then the finished work, then one section for each manager">
</picture>

Each manager has its own section. Each row shows its sign and name. A started item shows an empty ring when nobody is working on it. Questions for you stand on top. Click an item to read the manager’s note, which helpers are linked to it, and who gave the task and when. A manager answers each message from you or the Director with an item, or says that it is no task; until then, the map shows how many messages have no item yet. A manager can keep working on items it started when its turn ends, unless it is waiting or you stopped it.

### The chat

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/director/chat-dark.png">
  <img src="docs/assets/director/chat-light.png" width="520" alt="A chat with the Director about a made-up library website">
</picture>

**Terminal** and **Chat** show the same conversation. Terminal is the real program. Chat is easier to read.

**Reload** gives an agent a fresh session and hands over what it was doing. For the Director and managers, it also brings over messages they received, their own older answers, the program’s summary, and recent conversation, up to about 200,000 characters. What does not fit stays in the saved chats, whose files are named to the new session, so that it can look things up there. It waits for the agent’s own helpers and for a build or test the agent runs through Director’s `heavy` command. Other background commands end with the old session. Director reports how much history did not fit. If a Reload does not happen, the old chat goes on, and the window says why and at what time until your next message is answered.

After a Director update interrupts a working chat, Claude continues on its own. Director sends Codex a note so it can continue, unless it was waiting for your answer. Chats stopped with Esc or Pause stay stopped. After a restart, Director opens long saved Claude chats in full. If Claude still needs an answer, **Resume chat?** appears on the map and beside the chat. When Director reopens, a resting chat gets a note if Director knows which of its background commands ended.

### Your computer and your limits

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/director/meters-dark.png">
  <img src="docs/assets/director/meters-light.png" alt="Meters for memory, CPU and disk, and the used part of the Claude and OpenAI limits">
</picture>

Director measures the memory of your computer and how much the agents take on it. From that it works out how many more agents fit. When memory is short, a start waits until there is room. When the disk is nearly full, a start is refused. Both say why.

Point at a half circle in the Computer panel to see the shares your computer can measure. Select Director in Memory or CPU to see use by manager. GPU can show use by program when reported. Disk shows measured space for Director and Ubuntu when available.

Director records serious faults in its local log, including crashes, chats that fail to start, and failed saves or updates. The fault entries leave out your chat text.

Agents can also run long tests and builds through Director. They run side by side when their estimated memory fits. A build or test that needs more room waits and starts on its own. When the computer runs out of memory, Director ends the build or test that gives back the most, where memory is short. With none left to end, it closes one helper for a moment and opens it again with its chat as soon as there is room. It never closes the Director or a manager.

The limits show how much of your Claude and OpenAI plan is used and when it resets, when the programs report it. How often Director reads them is set under **Settings → Limits and computer**.

### From another computer or a phone

You can work in your Director from a laptop on any Wi-Fi, or read and write its chats from a phone on the same network or over a VPN. This is off until you turn it on: [how to share](#use-this-computer-from-another-one).

## Install on Windows

1. **Download** `Director-Setup-x64.exe` from the [Releases page](https://github.com/Cipherweave/director/releases/latest) and open it. If you see “Windows protected your PC”, read [the note below](#windows-protected-your-pc).
2. **Connect your AI.** Open Director from the Start menu. If Claude Code is missing, choose **Install Claude Code**. If you are not signed in, choose **Sign in** and finish in your browser. Each runs in a tab you can watch. To use Codex instead, choose **Change program**.
3. **Choose a folder you trust.** The program opens there. Try asking “What does this project do? Leave the files unchanged.”

The first time, Claude Code asks for a colour theme and whether you trust the folder. Answer in **Terminal**. After that, **Terminal** and **Chat** show the same conversation.

### What it needs

- Windows 10 version 1809 or later, or Windows 11, on a 64-bit Intel or AMD computer. There are also downloads for [Linux](#linux) and the [Mac](#mac).
- Your own account for Claude Code or Codex. Claude Code does not work with the free Claude plan. It needs a paid plan or an Anthropic Console account. Codex works with a ChatGPT plan that includes it, or with an OpenAI API key.
- An internet connection. You do not need Ubuntu, WSL or administrator rights to install Director.

### “Windows protected your PC”

Windows shows this for any new app that is not signed with a paid certificate. Director is not signed. It does not mean that Windows found something harmful, and it does not prove that the file is safe either.

1. Check that the file came from this repository’s Releases page.
2. To be sure it is the same file, compare its checksum. Open PowerShell in your downloads folder, run `Get-FileHash .\Director-Setup-x64.exe`, and compare the result with `SHA256SUMS` on the release.
3. Choose **More info**, then **Run anyway**.

If you would rather not, you can [build Director yourself](config/agent-map/README.md).

### Linux

Download `Director-x64.AppImage` from the [Releases page](https://github.com/Cipherweave/director/releases/latest). In a terminal, go to the folder it is in, allow it to run as a program and start it:

```bash
chmod +x Director-x64.AppImage
./Director-x64.AppImage
```

It is for 64-bit Intel and AMD computers and needs the GTK 3, NSS and ALSA libraries. The test on GitHub installs `libgtk-3-0`, `libnss3` and `libasound2t64` on Ubuntu for them. Steps 2 and 3 are the same as on Windows.

### Claude or Codex inside Ubuntu on Windows

If you already use these programs inside Ubuntu, choose **Change program** and turn on **Ubuntu (WSL)**. You can change this later under **Settings → Accounts → Use Ubuntu programs**.

### Mac

The Mac downloads are new. GitHub’s Macs install and open them in our tests, but not many people have tried them yet.

1. From the [Releases page](https://github.com/Cipherweave/director/releases/latest), take `Director-arm64.dmg` for a Mac with an Apple chip, or `Director-x64.dmg` for a Mac with an Intel processor.
2. Open the disk image and drag Director to Applications.
3. Open Director. Steps 2 and 3 under [Install on Windows](#install-on-windows) are the same.

The Mac files have no Apple developer signature and have not been checked by Apple. If macOS blocks Director and you trust this download, try opening it once, then go to **System Settings → Privacy & Security → Open Anyway** and confirm **Open**, as described in [Apple’s help](https://support.apple.com/en-us/102445).

## Using it

Use **+** above the chat to open a new Director, a plain terminal, or a Director on another computer. Each opens in its own tab. Under **Settings → Defaults** you choose the folder, model and effort for new Directors, managers and helpers.

### Use this computer from another one

Both computers need Director. The one you share must stay on, awake and online, with Director open.

1. On the computer you share, open **Settings → Sharing** and choose **Set password**.
2. Open the **…** menu of a Director, choose **Share this Director**, pick **Full control** or **View only**, press **Share** and copy the link.
3. On the other computer, choose **+**, then **Connect to another computer**, paste the link and press **Connect**. It shows a code.
4. Type that code on the computer you share and press **Check**. If the other one may also write, tick **Can write**. Choose **Trust this device**, then type the password on the other computer. A Linux computer without a keyring cannot be trusted; choose **Allow once** for it.

Next time, choose **+** and **Connect to another computer** again: it is listed there under **Your computers** and asks only for the password. Trust ends after three months, or when you remove the device under **Settings → Sharing**. A computer with **Full control** can run commands on yours, so share only with your own devices or people you trust.

**After Director was closed on the computer you share.** To have it shared again by itself for trusted devices, turn on **Stay reachable for trusted devices** there under **Settings → Sharing**. The other computer then finds it under **Your computers** as before, through a relay and also on your own network while the shared computer keeps its address there. If it is not found, open **Share this Director**, press **New link** and paste it on the other computer. The password is enough then, no code. After the update from 1.2.0 this is needed once on your own network.

**From any network.** On the same network, or over a VPN, the steps above are enough. For any other network, set up your own small relay first; it takes a few minutes and runs on a free Cloudflare account: [short guide](cloud/apps/director-relay/README.md#your-own-free-relay). The relay passes on only encrypted data that it cannot read. Director brings no relay with it, so the field stays empty until you fill it in.

## Updates and removal

In **Settings → About**, choose **Check for a new version** to check GitHub. To update, close Director and run the new Windows installer, replace the Linux AppImage, or drag the new Mac app to Applications. Director does not update itself.

To uninstall, remove Director from **Installed apps** on Windows, delete the AppImage on Linux, or move Director from Applications to the Bin on a Mac. All three leave your saved data in place.

## Your data and privacy

Director stores conversations and settings on your computer. **Settings → About → Open folder** takes you to your data. If you want to erase it, close Director and delete that data folder.

Once a few hundred commands and sub agents have ended over an hour ago, they move to files of their own in that folder (`old-….jsonl`), so updates of the map no longer go through them. Before the first ones move, Director puts one copy of the current state beside them (`director.json.before-old-rows`).

| System  | Data folder                                   |
| ------- | --------------------------------------------- |
| Windows | `%LOCALAPPDATA%\Director\data`                |
| Linux   | `~/.local/share/director-appimage/data`       |
| Mac     | `~/Library/Application Support/Director/data` |

Director sends no telemetry. Claude Code and Codex use your own accounts and can send prompts and project content to their services. Their permissions, charges and plan limits apply.

## Report a problem

Open an issue on [GitHub Issues](https://github.com/Cipherweave/director/issues). Say which system you use, the version shown under **Settings → About**, what you did and what happened.

## Built on Orca

Director is built on [Orca](https://github.com/stablyai/orca) by Lovecast Inc. and is available under the [MIT licence](LICENSE). Thanks to [Orca’s contributors](https://github.com/stablyai/orca/graphs/contributors).

[Build instructions and platform notes](config/agent-map/README.md)
