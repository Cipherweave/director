1.4.19

- The check for a new version names it beside the one you have, and a button opens the download page.
- A task that waits for your answer always says "Waiting for you". One that was built for a version said "Waits for its version" instead, and the question went unseen.
- A very long chat no longer fills the memory. All of it was kept drawn, up to a gigabyte, and the window then had to load again. Now only the newest part and what you last looked at stay drawn; the rest comes as you scroll to it. Copying the whole chat still gives all of it, older parts as plain text.
- An agent can be reloaded or resumed with another model or thinking level by command: manager-reload --name "Review" --effort xhigh. A command about an agent that gets an option it does not know says so and does nothing. The team list shows the model and level each agent runs with.
- Mac: one more case in which the end of a chat or build counted as a fault although everything in it had ended.

1.4.18

- A message to a Codex agent is sent whatever it holds. One with an emoji, or with a line exactly as wide as the input box, was typed and then stayed there.
- Linux: agents also start on a system without the user part of systemd.
- Mac: a chat or build that ended no longer counts as a fault, and a chat's program gets its time to end.

1.4.17

- A task that is built but can only be seen after an update says so: "Waits for version 1.4". It no longer counts as left unfinished. Once you or an agent says that the version is live, its manager is told exactly which tasks to look at. Director itself ticks none.
- Words you typed but did not send are kept when Director closes suddenly. At most about a second of typing is lost.

1.4.16

- One place now decides when a build, a test or an agent may start: one list, one lock and one rule for free memory, for Windows and Ubuntu together. The earlier parts that each decided for themselves are gone.
- A job that waits says what it waits for. When the memory cannot be checked, nothing waits for good: after a minute a build ends with that reason and an agent starts anyway. An agent you open yourself starts after two seconds.
- A job whose starter died no longer holds up the others.
- Chats that are open keep no memory back for themselves. A new agent or a job waits only when what it needs itself is not free.
- When memory is nearly used up, a build ends first. If no build runs, Director closes one helper for a moment: one at rest, otherwise one between two steps. It opens again with its chat as soon as there is room, and its manager is told why. The Director and the managers are never closed.
- A message that an agent takes a little late no longer counts as failed.
- An update no longer stops because a small program of Director still runs as the app closes. That program could start itself again and again after the close; it no longer does, and the installer frees its file first.
- A message that ends with a backslash goes in at once, with the backslash. Before, it was shown as failed although it arrived, and stood in Chat twice.
- A line from Director to a manager stands in its chat once, no longer a second time as if you had typed it.
- An agent that works always shows a full circle and its time on the map, also when it waits for something. The wait shows once it rests.
- Two messages that an agent sends in one command each reach the checklist, with the right sender.
- A task that arrives during a long turn comes onto the checklist in that turn, also when the app is slow to answer.
- A very long text that Director itself typed no longer counts as a message from you.
- Shorter stops with long chats: the window's picture looks only at what can have changed, not at every message each time.

1.4.15

- A Reload no longer fails because an agent has much to do. What the notes have no room for, such as a long list of tasks, a timer or a watch command, comes whole with the same message.
- When a Reload does not happen, the window says so, why and at what time, in Chat and in Terminal. It stays there until your next message is answered.
- A task you give a manager is on its checklist. The manager answers each message from you or the Director with a row, or says that it is no task. Until then the window counts the messages without a row.
- Every helper that is linked to a task shows under it, also helpers linked later and after a restart.
- A manager keeps a wait for an answer that is yours to give, and does not answer in your place.
- Shorter stops with a large team: the list of all tasks and helpers is put together once for a step, not once for each task.
- Codex no longer stays at "No recent signal" when the computer stood still for a moment as its turn began.
- A slow start of Codex no longer counts as a failed message.
- On a Mac, a program that begins just before its parent is ended now ends with it.

1.4.14

- After a Reload a manager knows clearly more of its own earlier answers. Claude puts the same three sentences under every message from another agent; in a long chat they took up to half of the space. They are in the record once now.
- What does not fit is not lost: the record names the file of the whole chat, and after several Reloads the files of up to 20 chats, and tells the agent to search there before it says that it does not know.
- A chat that was at work when Director closed also hears which of its known background commands ended.
- A manager goes on with every row on its checklist that is not done, also with rows it never began. A row rests when you or the Director put it on hold, or while it waits for a person, an agent, a time or a program.
- A manager that stops with work left no longer rests for good. Director tells it again after 10, 20 and 40 minutes and then every hour, until a row moves. Esc and Pause still stop it.
- A wait that a manager gave itself does not end its work. Director names it again after 10, 20 and 40 minutes; after that it counts.
- A hold from the Director stays on a row. A manager can lift it only by giving the words that allowed it; Director cannot check whether those words are true.
- A manager that still carried a task from an old version was not told to finish its rows. It is now.
- The checklist says "nobody on it" and "last check missing", so you can tell finished work from work that stands still. A waiting row on the map says what it waits for.
- The last rows of the checklist stay in reach. After opening another computer once, a new window size could leave them hidden under the Computer panel, also on your own computer.
- A Codex chat whose sandbox keeps it from Director is told so, with the way that works, and no longer that Director is not running.

1.4.13

- After a Reload the Director and its managers also know their long answers. Before, answers longer than about 2,000 characters were left out, and nothing said so. What does not fit is counted and named.
- A Reload no longer waits for a background command that never ends, such as a watcher. The command ends with the old chat, and the new one is told which. A Reload still waits for helpers of the chat itself and for a build or a test through `heavy`, and says for which.
- The Director can reload a manager at once with `manager-reload --force yes`. That stops what the Reload would wait for.

1.4.12

- After a Reload the Director and its managers also know their own older answers, as far as there is room, and are told how many were left out. That holds for a second and third Reload too.
- When Director opens again, a resting chat hears which of its known background commands ended when Director closed.
- Point at the Memory, CPU or GPU half circle to see the shares the computer can measure by program. Click Director to see its memory or CPU use by manager. GPU use can show programs when the computer reports them, but Director cannot split it by manager.
- Point at Disk to see any measured space for Director or Ubuntu. Disk cannot be split by program. The meters label use they cannot assign.
- Checklist changes return a short confirmation with the row and its current status.
- A manager that only has a watcher running no longer says "Waits for its test".
- Director writes serious faults of its own into its log on this computer: a crash, a chat that ends or does not start, a message that did not arrive, something not saved, a failed update. Each is one line with the kind, the place and how often, and nothing you wrote.

1.4.11

- After a Reload the Director and its managers know what was said before, not only the last half hour: everything typed to them, the program's own summary and what was said since. Each message says who wrote it, where that is recorded. What does not fit, about 200,000 characters, is counted and named.
- A reloaded chat is told which of its programs and timers ended with the old one. Codex does not report them; then it says so.
- When the old chat is closed, Director writes one line of fact into the new one, so that it goes on with its work.
- A manager finishes what it began. When its turn ends and a row it started is not done, it goes on by itself. A row that waits for an agent, a time or a program lets it rest; when the wait is over it is told once. A wait for you or for the Director holds when the Director set it. One that the manager set itself counts only as a question: the row stays unfinished, the map says "Asks Director" or "Asks you", and the manager is told once to go on unless it was told to stop there. Rows nobody has started do not count. Esc and Pause always stop it. If it goes on three times without doing anything, it rests and its row on the map says "Unfinished tasks". Known limits: Director cannot read whether an order contained a stop, so a manager can still wait where nobody asked it to. A Codex manager cannot write to the Director, so its question stands only on the map and in its own chat.
- Managers see their own open rows in the chat, at a message and at most every ten minutes at work.
- A chat that an update of Director cut off in the middle of its work goes on afterwards. Claude does so by itself. Codex cannot, so Director writes one line into the chat: that Director was updated, that the chat was cut off, and that it can go on. The line says that it comes from Director and not from you. A chat you had stopped or paused, and a Codex chat that was asking you something, get no line.
- After a restart a long, old chat opens ready to work. Claude used to ask "Resume from summary" or "Resume full session" and stood there until somebody pressed Enter. Director now opens the full chat, so nothing is lost; its next answer uses more of your limit than a summary would. Only if that does not work, the map and the chat say "Resume chat?". Every other question of Claude stays yours.
- A build or a test (`heavy`) starts at once, as many side by side as fit into the free memory. It waits only when it does not fit itself, says what it needs and what is free, and starts by itself. The map then says "Waits for memory", and since when, instead of "Working". After a restart of the app the chats open by the same rule: 700 MB free are enough.
- A checklist row shows only its sign and its name, on the computer and on the phone. Click or tap it to see the note, who works on it and since when nothing was written.
- A started checklist row has an empty ring as its sign.
- A long text to Codex, over 16,000 characters, no longer counts as unsent when Codex has it. A Reload of a Codex chat with long notes broke off for this reason.
- A short message to Codex is sent only once Codex shows it. On a busy computer it could stay typed and unsent.
- Director builds on a Mac again.
- A finished row stays finished. It also stays finished when a helper is put on it for a last look, and when that helper ends. A note on a ready row is kept and answered. Only a failure, with its reason, takes a row back. A row can be named by its id.
- A Codex chat no longer shows "Waiting for you" because your message to it began with a word like "Yes" or "No".

1.4.10

- The app only shows. It no longer starts, closes, waits or changes a model by itself.
- No waiting line: when memory or disk is short, a start is refused at once and says why. The Team size settings and the share of the plan kept back are gone from the start of agents; what was saved stays saved.
- A program that ends stays paused with its reason and time, until you press Continue. Only when Ubuntu itself stops answering are its chats opened again, once it answers. A finished helper is closed only when it hands in or you stop it.
- The model you choose is the model that starts. No older one is moved forward, and a saved chat keeps its own.
- A chat that cannot be found again opens empty and says so. Its earlier messages stay in Director.
- Reload works while helpers with their own terminal are at work. Before, the old chat was asked to leave out a line when something was unfinished, and Reload was cancelled then.
- A Reload you pressed that is interrupted by a report waits until the chat is quiet and begins again, three times at most and for ten minutes at most. The row says so, and a click on the button cancels it.
- During a Reload the new chat waits under another name and takes its own only at the switch. Before, two chats had the same name for about ten seconds, and Claude refused a helper's report then. For about a second at the switch that can still happen: if a report is missing after a Reload, ask that helper for it.
- A short answer no longer appears a second time under the next question.
- Optimize shows what it found. It holds no agent open and writes no row in the checklist.
- The map shows only agents. The scripts an agent runs in the background stand as small icons beside its logo; point at them or click them to see what each one does and since when.
- A longer message to Codex is no longer lost while Codex is still drawing its window. Before, the order of a new GPT helper could stay unsent on a busy computer while its row said "Ready". A helper that has not taken its order after three minutes is now marked as failed, and worker-resume starts it again with the same order.

1.4.9

- Director no longer checks Claude's limits by itself while a Claude agent is open: each check read the saved chats of weeks and kept the drive busy. The open agents bring the same numbers for nothing. Refresh, a limit message and a new week or five hours are still looked at.
- The log says when a check of Claude's limits began, and how long it took.
- The window no longer waits for the drive at each save of remote access, nor for a settings file at each start of an agent.
- A chat with Remote Control on keeps it through Reload: the new chat starts with it, under the same name. One that had it off stays off. After an update Claude connects its chats again by itself.

1.4.8

- Director no longer delivers messages. Agents talk only the way Claude and Codex offer themselves; the map and the checklist only show.
- A Claude agent answers to its name on the map: Director starts it with Claude Code's own `--name`. Two agents no longer get the same name.
- Nothing of Director writes into a chat any more: no reports beside a step, no reminder after an answer, no text at the start. Who an agent is and who is above it stands in the first order it gets.
- After a start of the app nothing is typed into any chat. What had not gone out before stands above the box with a Send button, and an order that had not started waits for Continue.
- After a start of the app agents are open and rest until somebody writes to them. `working-at-close.txt` in the data folder says who was in the middle of work.
- Each checklist row shows two facts the app sees by itself: who works on it now, and who last started, stopped working, was interrupted or came back, and when. A manager's line that is older than that says "Line not updated since".
- Director no longer removes old work copies. They stay until you remove them.
- Reload happens only when it is pressed or ordered, and a new chat begins with its role, its order and the whole notes.
- Claude's question about an old, long chat is yours to answer: Director presses no key in it.
- A message that opened an old, long chat is no longer lost while Claude's question about it stands there.
- Two equal commands that Claude leaves running at once are two rows on the map.
- The log of standstills also holds one that its watcher slept through or saw too late, and one during which the clock of the computer was put back.
- More passwords and keys in commands are hidden on the map: names such as `DB_PASS_PROD`, `AUTH_KEY`, `SIGNING_KEY` and `GH_PAT`, and an address whose password starts with digits and a `/`, except in a web address, where that is a port.
- The app holds less in memory: commands and sub agents that ended long ago, and what agents that were put away once heard.
- The app looks at its own data every two seconds, a little at a time, so that Windows does not move it to the disk: reading it back from a busy disk could stop the app for seconds.

1.4.7

- The map marks an agent that waits with an empty ring and, when Director can tell, says what for: memory, its turn, a test or its helpers.
- Once a few hundred commands and sub agents have ended over an hour ago, they move to a file of their own beside the saved data, so updates of the map no longer go through them. Nothing is deleted. Before the first ones move, Director copies the current state once. If that file cannot be read for a moment, Director tries again by itself; until then a new command or sub agent may show a little later.
- When Director recognises a password or key in a command, the map hides the rest of that command. It goes by the name, such as `MY_SECRET_KEY=` or `--token`, so `--max-tokens` hides what follows it, too. A secret under another name can still show.
- In a long chat with many agents, the app does much less work for each letter you type.
- On Windows, programs start beside the app, so a busy disk holds it up less. Memory that Ubuntu holds without using it can count as room for agents in Ubuntu.
- Director knows the new screen of Codex 0.180: helpers get their task and messages again. Messages to Codex get stuck less often on a busy computer, and one of many hundred lines arrives whole.
- When Claude asks how to go on with an old, long chat, Director chooses the summary, so messages and a reload no longer wait for your answer.
- A command that a Codex helper runs for more than ten seconds has a row on the map: on a Mac, on Linux and in Ubuntu on Windows.
- The Director is told when an agent stands still while items of its checklist are open.
- The time on a row counts the agent's present chat, and its hint holds the total. For an agent that was reloaded before this version, the time can be too long.
