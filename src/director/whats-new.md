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
