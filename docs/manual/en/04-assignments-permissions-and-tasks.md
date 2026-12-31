# 4. Assign work, review permissions and resume a task

You can [start with the chat](#talk-directly-to-a-model), [bring several agents together](#work-with-several-agents-in-one-chat), delegate a task or split up the work with mentions. Use **Projects** to review a folder's activity and **Organization** to group several projects.

## Connect a project and send an assignment

1. In the left sidebar, click **Projects**.
2. Select an existing project, or register a real folder on your computer with a clear name.
3. Choose the client you want to work with (`Antigravity`, `Codex`, `Claude Code` or the single-turn clients you've set up) and check the connection status and the confirmed model.
4. Type your instruction in the assignment box and send it with its button or with the `Enter` key.
5. If the agent needs clarification before it continues, it shows a structured **interactive form** in the conversation so you can answer without ambiguity.

In **Agent activity** you can see the latest work from Antigravity, Codex and Claude Code in the chosen project. Check each one's status before you switch agents. If another direct assignment is using the folder, review its progress and wait for it to finish.

## Work with several agents in one chat

In the **chat**, choose a project and write what you need. One agent starts and you can add more, up to eight across Claude Code, Codex, Antigravity and OpenCode, including several from the same client with different models.

1. Describe what you want. Below, choose the agent and its model, or click **Add agent**. If one is not connected, its sign-in button appears there. With several, the first one on the list splits the work among everyone.
2. Open **Check changes before merging them** if you want to review the command that checks each merge. If the project has tests, ARCONTE suggests its own. Leave it empty to merge without checking.
3. Click **Start** and review who takes part and what they can do without asking you again. Files that hold keys, such as `.env`, and files that start programs when the folder is opened are not copied. **Changes** shows which ones were left out.
4. Follow each agent's work in its column, or choose **Thread** to read everything in order. To talk to one of them, write in its card or use `@` with its name. Claude Code and Codex read your message at their next step. Antigravity and OpenCode read it when they finish what they are doing.
5. Decide on the permissions they ask for. **Allow in this conversation** applies to the whole team. **Always in this project** also skips the question in future conversations in that folder. You can remove it in **More → Memory and savings**. If the button names the command, such as `npm test`, it covers it with any options that stay inside the copy. If it doesn't, it covers only that exact request.

**Your skills.** The agents know which ones you have on for that project in **Settings → Skills and plugins** and read the one that fits their part. To ask for a specific one, type `/` and choose it. If you type its name in the middle of a sentence, choose it with the arrow keys, **Tab** or the mouse: if you haven't chosen one, **Enter** sends the message. A skill doesn't grant permissions: they still ask you before running anything it calls for. Only its texts arrive, without the programs or templates that come with it. Claude Code, Codex and OpenCode don't use the ones installed in them here. Antigravity can use its own.

**How much each one uses.** Next to each response's time you'll see the tokens it used, if its client reports them. Each agent's menu adds up the whole conversation. Anything shown as cached had already been sent before and also counts as input.

**How work is merged.** Each agent edits its own copy of the project and follows the rules in `AGENTS.md` and `CLAUDE.md`, if you have them in the main folder. When it finishes, ARCONTE combines its changes with what is in your folder, checks them in the copy and merges them. If two agents changed the same lines, the last one to arrive integrates both versions. If it can't, the agent stops and you choose which one to keep. If you stop an agent, whatever it changed stays in its copy until it continues or you click **Merge now**.

**How to go back.** Click **Undo** on any merge to remove it without losing what the others did. If someone later worked on those same lines, ARCONTE asks before it also removes the later work. **Changes** shows every file. **Remove all its work from my folder**, in an agent's menu, takes out everything it did.

**What reaches outside the copy.** The commands you allow and the check use your Windows account, so they can touch other folders. Codex runs commands in its protected space without asking you: it doesn't write outside its copy or use the network, but it can read other files on your computer. If there is something it shouldn't see, work with another client.

**If one agent needs another's part.** It does everything else and waits. Next to its name you'll see who it's waiting for. When that part arrives, it completes its own and ARCONTE merges it.

**If an agent runs out of quota.** The others keep working. If it hadn't started its part, another agent on the team does it. If it was partway through, the notice says when its quota renews, if its client reports it, and **Try again** picks up what it was doing, even if you closed ARCONTE in the meantime. If you don't want to wait, write to another agent and ask it to do that part.

**If you step away.** You can minimize ARCONTE or lock Windows while they work. ARCONTE keeps the computer from sleeping due to inactivity while any agent is making progress, but not while it waits for your permission. If you close the lid or put it to sleep yourself, the agents stop. When you return, click **Try again** on any that are paused. If you close ARCONTE, whatever was already finished is merged when you open it again and the rest waits in the copies. No one uses quota until you write in the conversation or click **Try again**.

Keep in mind that each agent opens its own program and uses its account's quota. Its copy takes up disk space until you delete the conversation. A check only finds the failures your tests cover. If an agent adds a dependency, ARCONTE tells you and you install it. This conversation doesn't support attachments yet and isn't included in **Data and backups**. Whatever was merged is already in your folder.

## Split a goal into parallel work

You can start with a single agent. If a task lends itself to several independent readings, open **Team** in settings and duplicate **Base team**. Edit the copy to choose who coordinates, who researches each part and who reviews it. The 2 to 8 workstreams in a template are parts of the work. You can assign several of them to the same client. Keep verification for a client that's different from all the authors, even if you use different models.

1. In the project, open **Production and quality → Collaboration and decisions → Coordinated team run**.
2. Choose the task, the goal, the files and the criteria the verifier will need to check. Click **Prepare team plan**. You can cancel it before you authorize the requests.
3. Review the recipients, the models and the effective permissions. For example, in **Base team** two Codex sessions analyze the structure and the risks in parallel. Claude Code coordinates and verifies both reports. Each request may use your quota. If a compatible role is missing, adjust the template before you continue.
4. If a client is no longer available, check the connection and click **Check agents again**. An optional second opinion that fails during review is flagged in the report.

**What each agent can do.** Researching sources, reviewing a report and verifying results are separate functions. ARCONTE checks whether the client supports the assigned function when it prepares the plan and again before running it. It also checks when you retry. If the client loses that capability, review the warning and prepare a new split. A saved plan doesn't authorize switching recipients in the background.

Antigravity is still available under your supervision in **Projects** and in the **chat**. It can read any file the process can access, even outside the project. In **Teams** and in EGM review it receives only the text you approve, in a temporary profile without the project folder. ARCONTE stops the turn if Antigravity tries to use a tool. That limit depends on the official client's settings and isn't the same as Windows-level isolation. **Base team** doesn't use Antigravity. To give it a role, duplicate the template and choose it in the copy. It uses your Antigravity session and may use its quota.

If your session offers a Gemini model labeled **Orchestrator**, you can ask it to organize the work within the conversation. To split up assignments across agents, set up the team. Other compatible models can coordinate too. See [how the split is proposed and authorized](08-flows-and-coordinated-deliveries.md#review-a-teams-assignments).

## Review explicit permissions and differences

In **Projects**, when Claude Code can request images, the dialog says so and the authorization covers that turn only. Image generation keeps its own permissions and may use your quota. To limit the assignment to text, choose Claude Code in **More → Chat without touching files**. An earlier permission to chat by text doesn't authorize use of the image tool.

ARCONTE doesn't silently approve sensitive operations that require authorization:

1. When a session requests permission (read, edit, run or access), the assignment moves to the **Waiting for your permission** status.
2. Review the requested operation, the affected paths and, when the client provides the previous and new content, the **Before / After** diff view.
3. Choose a response explicitly: **Allow this time**, **Always allow**, **Reject this time** or **Always reject**.
4. If you deny or interrupt the turn, your text draft is kept so you can adjust the instruction.

## Talk directly to a model

ARCONTE opens the **chat**. Click **New chat** to start another conversation in the same project. If you only want to ask, without anyone changing files, use **No project** or, inside a project, **More → Chat without touching files**.

### Start without a folder

Leave **No project** selected, choose Codex or Claude Code and type a question. Check the agent, model, and message before you approve the request. To keep the conversation going, ARCONTE can include up to four recent exchanges from the same context. If you switch agents, also review which earlier messages you're about to share.

### Work with a folder

1. Select a project, open **More → Chat without touching files** and type your question. To add a new folder, click **Add a project** in the project menu. Choose or create a folder in the Windows picker and confirm the name. You can also open the chat from **Projects**. If you ask “What is this project about?”, you can choose a document such as README.md or ask without files.
2. Choose a configured client and a model below the message. When the **+** button appears, you can attach a text file from the project. Check the name before you send. The client may receive the project's authorized instructions and extensions.
3. Click **Send** or press **Enter**. To start a new line without sending, use **Ctrl + Enter** or **Shift + Enter**. If you need to stop the response, use **Cancel**. Review the kept message before you try again.
4. In a local chat, ARCONTE lets you review recent messages before you share them. When you use the project's client and **Save thread in Codex** appears, select it at the start if you want to keep that thread in Codex. Claude Code can continue an identified session. DeepSeek requests through OpenCode are independent. Check the notice about the input field.
5. To ask for changes, click **Back to the project's chat** and write your goal. In a chat without a project, **Work in a folder** takes your text to the chat of the folder you choose, without sending it.

### Choose the effort

Open **Effort** next to the model. In **Prepare a task**, **Split up with @mentions** and **Split automatically**, expand **Models** and choose the level for each agent. **Set by the client** leaves the decision to the tool, which may keep the previous level when it resumes a session. A high level may take more time and quota.

ARCONTE remembers your preference for each project, client and model. **No project** has its own preferences. Codex checks the level against its catalog before sending. Claude Code may apply your account's limits. In Antigravity and Gemini, the selector appears if the session offers reasoning options and confirms the model. The setting is shared with Projects.

### Skip the question when you send text

When ARCONTE asks for permission to send a message, check the destination and choose **Always allow** if you don’t want to be asked again. It covers that agent, with that account and in that project (or in chats without a project), with any model and with the files and memories you add.

To be asked again, open **Chat → More → Memory and savings → Sending without confirmation** and click **Remove sending permission**. You can also review the permissions in **Settings**, under **Persistent permissions and access rules**. If you prefer to decide each time, choose **Send once**.

The sending permission doesn't authorize changing files or running commands: those are approved separately. If the account, destination or folder changes, or the client doesn't identify the account, ARCONTE asks again or blocks the message.

In the message box, **Enter** runs the main button's action. When you delegate, it prepares the split or opens the request for review. Permissions still apply. If a mention can be read in more than one way, first choose whether to delegate or keep the text.

### Find or move a chat

In **History**, search for a phrase, filter by **Favorites** or group conversations **By project**. Local chats are stored encrypted in this computer's profile. Anything you type without sending is stored encrypted too: it's there when you reopen ARCONTE and it stays with you if you switch clients or models. In **Agent conversations**, choose the project to look at earlier records that ARCONTE has kept. Opening them doesn't send messages.

To change folders, click **Move chat** or type “Move this chat to the Atlas project”. Confirm the destination. The local history stays visible, and your next message starts a fresh conversation without the previous context. Files, attachments and permissions stay in their original project. When you import a Codex or Claude Code conversation, up to twenty complete visible exchanges are copied, and the original stays in the agent's history.

If delivery is interrupted, click **Check status**. If you still don't see the message, check the client's history. **Recover unsent text** lets you edit the draft and choose a file again. Check whether the request already ran before you send it again.

### Use Gemini from Antigravity

1. Choose **Gemini · Antigravity** to see the Gemini variants, or **Antigravity** to see the full catalog. Both options use the Antigravity session. Gemini CLI detection is separate.
2. If **Connect Antigravity** appears, verify the folder first. Antigravity can read files with the process's permissions. Connecting and sending both go through the project's controls. Connecting doesn't send your draft.
3. Choose a variant the session offers and wait for confirmation. The model is shared with **Projects**. If no Gemini variant appears, check the full catalog or your access in Antigravity.
4. Type the message and click **Send**. The first send creates a task, and later ones continue that thread. If you come back later, use **Recover session** before you continue when the app asks you to. The local history alone doesn't guarantee that the provider can resume a session.

### Take a note to another conversation

Choose **Summary for another chat**, type the conclusions you want to carry over and click **Copy summary**. The text goes to the system clipboard. Closing the box clears that draft. In the other chat, check the project and the client, paste the note, review it and decide whether to send it. Attachments, history and permissions stay in the original chat.

## Interrupt, resume and use the Side chat

- **Resume after closing or a crash:** durable sessions and sends keep their identity on disk. When you reopen ARCONTE, you'll see the recovery notice if a task has an earlier session ready to resume, and you can review the generated files in the results panel or open them in **Focus view**.
- **Side chat (read-only):** open the **Environment** panel on the right (button in the top bar) and switch to the **Side chat** tab. There you can pin a range of lines from a project file with a **SHA-256** hash and ask questions without modifying the code or the plan. If a question turns into a real to-do, a local task is created only when you explicitly confirm it.

## Current scope and partial or pending features

According to the [requirements traceability](../../plans/requirements-traceability.md):

- **Common contract across providers (`E3-1`, partial):** the interactive permissions and persistent sessions flow works over ACP; Codex and Claude Code keep differences that depend on their client adapter.
- **Real delegation between agents and full dispatch (`E3-3`, `E3-4`, `E3-9`, partial):** the broker infrastructure, durable dispatch and per-context identity are implemented, but complete live runs with real accounts still need to be proven in an environment that enforces the granted scope.
- **System-level containment of files, child processes and network (`E3-5`, not implemented):** the broker's path decisions don't yet impose operating system isolation on child processes or network destinations (pending `E0-5`).
- **Exact token/quota reconciliation (`E3-7`, partial) and parity with native clients (`E3-8`, not implemented):** pending measurement and comparison with real accounts.

---

Back to the [manual index](README.md) · See the [requirements traceability](../../plans/requirements-traceability.md)
