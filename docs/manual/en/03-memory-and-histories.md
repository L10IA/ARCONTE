# 3. Import histories and pick up a conversation

This walkthrough shows how to gather local conversation histories in **Organization**, search for decisions or earlier context with verifiable citations, and correct project assignments without altering the original files.

## Talk with several models

Open **New chat**. Choose the agent and the model for your next message. You can switch models between responses. ARCONTE keeps the conversation on your computer and shows which part of the recent exchange it proposes to share. Review the recipient and the content before you authorize.

1. In **Group**, add two to six Codex and Claude Code models. You can add several from the same client. **View models** checks the Codex catalog.
2. Type, for example, `@all Compare these two options`. Each participant gets the same question with the context authorized for that send. Each request uses quota separately. Review every request. The preferences you chose for Codex are only added to what is sent to Codex.
3. Read the responses in the same chat. If one model fails, you can continue with the others. Don't repeat the group message to get a single response. Choose that model and leave out `@all`.

The context includes up to four recent exchanges or the last group's responses, within a 12 KiB limit. One model's responses can be part of the context you authorize sharing with another. When you come from a client thread, **Prepare group** opens a draft in the same project and keeps the native history separate. To give each agent a different assignment, use **More → Split up with @mentions**.

## Commands and extensions

Type `/` at the start of the message. Use the arrow keys to choose, **Enter** to open and **Esc** to close the menu. **Ctrl + Enter** inserts a line break.

| Command | What you can do |
| --- | --- |
| `/instructions` | Review what Codex adds to your requests. |
| `/skills`, `/plugins` | Create a text extension, set its scope and install it in the library. |
| `/mcp` | Create a local tool or connect to a third-party MCP server over HTTPS. |
| `/name` | Open a skill, plugin, or MCP tool available in this chat. |
| `/lienzo`, `/forja` | Open the creative studio or the local capabilities. |
| `/project`, `/history`, `/memory` | Create a project, reopen a chat or review memory permissions. |
| `/group`, `/delegate`, `/help` | Prepare a question for the group, assign a task or check local help without using tokens. |

Type `/` to see what's available in this conversation. Built-in commands follow the app's language. If two extensions share a name, check the suffix and the description. To use an active skill named `/summary`, try `/summary List the decisions we made`. Review the text, then select **Insert into draft**. You decide when to send it. When assigning a task, mentioning agents, or using automatic delegation, check the recipients before sending, especially if the draft contains mentions. Outside a project, only global extensions are available.

Choose `/help` to read the guide locally. Any file you've attached stays in the draft.

**Pair Codex** splits the available global instructions into fragments. Review the preview and select all the allowed sections, some of them or none. Fragments detected as private are left out. Save the selection and click **Connect Codex** to sign in with the official client. ARCONTE prepares its own folder and keeps the original files. If the instructions change, review the selection again. Teams, EGM stages, LIENZO 1.1 and images also use this session, without the selected sections. Connecting the account doesn't give ARCONTE permission to send messages.

In **Skills and plugins**, choose **Create skill** or **Create plugin**. Enter a name, a description and the instructions. In **Set scope**, choose where the extension applies. Installing saves a local copy that is off. Open its details to turn it on, edit the instructions or review its scope. Write instructions in plain text or Markdown. To run a sequence of local operations, select **Text code v1** when creating a plugin. Don't include private data.

To try **MCP**, enter a name such as `summary`, a description and the template `Report for {{text}}.`. Install the server and enter `North` to get `Report for North.`. Inserting the result into the draft lets you review it before you send it. You can turn the tool off, edit it or remove it. Exporting creates an independent file for Node.js 22 or later that uses stdio. The copy contains the template as plain text and keeps working even if you remove the local tool. This editor supports one text tool per server and has no access to commands, files or the network.

### Review extensions before installing them

1. Select up to eight items. Each review covers the entire selection, including metadata, up to 48,000 bytes. If you exceed the limit, review smaller batches.
2. Choose **Codex** or **Claude Code**. The review may use your quota. Check the full contents before approving the request. Cancel if you see anything private.
3. The agent inspects the instructions, templates, or tool definitions without using tools or reading your project. Every item must pass. You still decide whether to apply the changes.
4. Activate skills and plugins in the library. Editing, updating, or rolling back a version requires another review and leaves the extension inactive. Changing the scope or restoring an unreviewed version may require a new review before activation.

For a plugin that runs locally, see [Build a text plugin](10-text-plugins.md). ARCONTE supports a limited set of text operations. You can inspect the program before running it.

### Connect an external MCP server

Open `/mcp` and select **Connect an HTTPS server**. Enter a trusted provider's public URL. When you approve the catalog request, the server sees your IP address. Select only the tools you need, check the domain and input fields, then choose **Review and install**. You can use installed tools in any chat and remove them here.

If `/dictionary` takes a single text field, try `/dictionary source`. For multiple fields, use a JSON object such as `/search {"topic":"design","limit":3}`. Check the destination, tool name, and data.

- **Allow once** approves this request only.
- **Always allow** remembers your choice for this tool and server version across all chats and projects in this profile. Only choose this if you trust the provider with future inputs. You still initiate each request. The server may retain what you send.
- To turn this off, open `/mcp`, select **Connect an HTTPS server**, and choose **Revoke permission** next to the tool. If the tool or server version changes, review it again.

ARCONTE displays the response as text. You can discard it or insert it into your draft. Only public HTTPS servers using Streamable HTTP, simple input fields, and text responses are supported. Credentials and redirects are blocked. The agent reviews the definition the provider publishes. A read-only label doesn't guarantee how the server handles your data. Never include secrets or private links.

## Use memory and review usage in Chat

1. In **Chat**, check the project shown in the header. Open **More → Memory and savings** without leaving your conversation. You can also search for **token savings** in **Settings** and choose the project by name and path.
2. Click **Authorize** only on the options you want applied automatically in that project. **Avoid repetition** removes exact copies of compatible context. **Compact context** trims redundant fragments up to the limit you set. The default limit is 25% and the maximum is 90%. This setting limits how much ARCONTE can trim. Actual token savings will vary.
3. With **Remember project facts**, ARCONTE can suggest up to two relevant facts it has checked in that project's memory. This may increase usage. Review the information and the recipient before you approve each message. If a fact belongs to another project, cancel the send and check its source in **Organization → Context memory**.
4. To turn an option off, click **Revoke**. To change the trimming limit, revoke that permission and grant it again with the new value. If the confirmation is missing, use **Refresh** to check what was saved.

Memory permissions are separate from send and run permissions. Turning them on doesn't switch agents or import histories. The options for reusing demonstrations and delegating helper work are managed separately in **Other project permissions**.

If the agent received a compacted version of a file and proposes replacing the original, ARCONTE blocks the replacement so no content is lost. The target file stays intact. If you need to replace it, revoke the **Compact context** and **Avoid repetition** permissions. Review the full source before you authorize a new request.

### What information can be used

- **No project**: only the conversation's own context is used, and repetition can be reduced. If the previous response alone is larger than 12 KiB, up to three complete lines related to your question may be suggested, marked as excerpts. Review the content before you send it. Imported copies and context from before a project change are left out.
- **Chat without touching files** in a chat saved in ARCONTE, **Prepare a task**, **Split up with @mentions** and **Split automatically** can use authorized facts when there's a project and the full content is shown for your approval.
- **Client threads with a project** keep the client's own continuity. They only allow reducing repetition in compatible text attachments. They don't bring in memories from other chats or show ARCONTE's usage breakdown.
- **Teams and EGM flows** can compact compatible text documents in the steps that prepare project sources for the agent. In Teams, instructions already included in the author's assignment can also be skipped. Independent verification keeps the original sources and citations. These steps don't retrieve other chats on their own.

In compatible text documents, such as Markdown, TXT, LOG, RST and MDX, **Avoid repetition** groups identical long lines that appear one after another and shows how many times they appeared. **Compact context** can replace repeated lines with references to their original position. If you authorize both options, the trimming limit applies to all of those replacements combined in each document.

### How to check a memory reference

Before you send the message, check the file path, the exact text that matched, and the ID of the Git commit that changed that file. The revision proves there was activity in the file. On its own, it doesn't prove that this specific change was made there. You can open the project file and search for the quoted text to check that it's still current.

Memory provides references without forwarding instructions, summaries or raw imported conversations. If it can't find relevant facts it can check, it leaves those references out. No reference grants permission to run tasks or modify files.

### How to read the numbers

In a compatible response, open **Context and usage**. In a task, expand each agent's report. In **Automatic**, **Plan usage** covers the coordinator only. Input already includes cached tokens. **No data** means the client didn't report that figure. The change in bytes describes the size of the context before it's passed to the client, and you can't infer from it how many tokens you saved.

If Claude reports cache reads and writes, the two figures appear separately and are already included in the input. A response marked **Local help** uses none of the provider's tokens. Simple, self-contained arithmetic questions may leave out the history. To ask for this explicitly, start with “Ignore previous context,” before your question. Attachments need their own review.

**Verified savings** counts only recorded comparisons that kept the same result when the technique was applied. It compares the combined input and output of the two runs. If the optimized run used more, you'll see how many extra tokens it used. A result with no equivalent is left out of the calculation. Opening this section doesn't run tests or use quota.

## Incremental, read-only import

1. Open **Home → Bring your work → Migrate conversations and projects**. If you closed the guide, click **View welcome tour**. Confirm **Import histories** to index conversations and review their links to existing projects.
2. ARCONTE looks in the usual locations for Codex, Claude Code, Antigravity, OpenCode and Gemini CLI. If you moved a history, use **Choose location manually**, specify its client and select the files. The automatic search skips temporary folders, Windows folders, Git working copies and [projects you removed](02-organize-projects.md#remove-a-project). You can add them by hand.
   - Suggestions come from the working folders of unassigned conversations in the local index. A session can have several paths, and some of them may have changed. Paths from earlier imports may also appear.
   - Search by client or folder. Check only the ones you want to turn into projects. Click **View selection** to check the selected paths across all pages, then **Save selection**. If you click **Only keep histories**, the index is kept without creating projects.
3. To update the history without registering projects, open **Organization → Context memory → Import local histories**.
4. ARCONTE reads histories in **read-only mode**:
   - It doesn't modify or overwrite the original files of external sessions.
   - It keeps incremental cursors so messages aren't duplicated when you import again.
   - No instruction found inside an imported history automatically gains authority over the project or runs actions on its own.

When you choose a file manually, ARCONTE updates the conversations from that file and keeps the links of the other histories. When you save the chosen folders, it reviews the links across the full index and respects your manual assignments.

## Where projects come from when you export

In **Settings → Data and backups**, the export gathers the records from **Projects** and **Organization**. Earlier migrations could create projects from history folders. The current record can tell you where the project is, but it doesn't always keep whether you created it or a migration did.

In long lists, search by name, path or ID. Two projects with the same folder keep different IDs. Choose one and review its destination. The bundle can contain conversations, tasks and results tied to that ID. The folder itself isn't included in the bundle. If you enter a passphrase, use **Export encrypted bundle**. Review the contents before you share it.

Before you import a bundle, verify its integrity and review the preview and the destination folder. If you change the bundle, the passphrase or the destination, you'll need to confirm the import again.

## Refresh only the files you choose

Periodic refresh starts turned off. To use it, open **Organization → Context memory → Periodic refresh**, choose the client and click **Choose files and turn on**. Confirm the history files in the Windows file picker. An OpenCode database can include conversations from several projects.

ARCONTE checks the files when you select them and every minute while the app stays open, even when minimized. **Add files** lets you include more sources. You can keep reading a citation while the index updates. Click **View updated history** to see what's new whenever it suits you.

**Stop refresh** revokes permission for all files. Permission also expires when you quit ARCONTE. The local index keeps the messages already imported. If you only need to refresh one file from the list, stop the refresh and choose that file again. Manual import and project migration are still available separately.

## Skills and plugins

1. In the welcome guide, open **Bring your work → Migrate skills** or **Migrate plugins**. You can also use **Import skills** and **Import plugins** from **Organization → Context memory**. Both entry points open the same review.
2. Search for an item by name or source and review its instructions. **Add folder** lets you include an extra location for the session. Identical copies of the same context appear once. A new version from the source is marked as an update.
3. Choose **All of ARCONTE**, a combination of organizations and projects, or **Unassigned**. An organization includes its current and future projects. Confirm the selection to save a copy in the library.
4. In **Settings → Skills and plugins**, turn on the items you want to use. From there you can also search, change the scope in bulk, edit a skill's copy, go back to an earlier version or remove it from the library. The original file stays where it is. A project that leaves an organization loses inherited access in later assignments.

ARCONTE recognizes skills from Codex, Claude Code, Antigravity and OpenCode, as well as shared Agent Skills folders. In compatible plugins, the bundled Markdown instructions can be used. The record shows which components need the source client. A plugin made up only of an MCP server, hooks or native code appears as **Catalog only**. Accounts and credentials are managed in their source app. [Codex plugin structure](https://developers.openai.com/plugins/build/plugins) · [Antigravity customizations](https://antigravity.google/docs/customization-discovery/) · [Claude Code plugins](https://code.claude.com/docs/en/plugins/manifest-reference) · [OpenCode plugins](https://opencode.ai/docs/plugins)

ARCONTE includes instructions from active skills and plugins in tasks for compatible desktop agents and their teams. Text programs run only when you invoke them. You can mention a skill by name to give it priority when many are available. In a project's chat, each agent gets the list of active ones and reads in full only the one it needs. API workers still receive the sources you approved for the assignment.

## Search by intent, look up decisions and reassign

- **Search with citations:** enter a query by intent or topic in the memory search. Results return fragments with an identifiable citation (source, conversation, message and location) so you can check where each piece of information comes from.
- **Decision summary and filter:** you can look at summaries by project and filter entries marked as decisions to pick up the thread before starting a new assignment.
- **Manual association fix:** if an imported conversation was linked to the wrong project, reassign it to the right one from the interface. The fix sticks even when you run later incremental imports.

## Current scope and partial or pending features

According to the [requirements traceability](../../plans/requirements-traceability.md):

- **Natural-language correction (`E2-1`, partial):** reassignment is manual from the interface today; interpreting and confirming requests made in natural language is still missing.
- **Segment-level linking within a conversation (`E2-2`, not implemented):** reassignment currently works on the whole conversation, not on individual fragments sent to different projects.
- **Checking proposals and facts against files and commits (`E2-3`, partial in the base):** the current classification tells proposals and facts apart by text patterns; automatic verification against the repository's actual files and commits is in development.
- **Dedicated decision history (`E2-6`), extended signals (`E2-5`), context bundle per task (`E2-4`), separate Windows/WSL profiles (`E2-7`), periodic background sync (`E8-3`) and an authorized real sample (`E2-8`):** remain partial or pending qualification with real histories outside the repository.

---

Back to the [manual index](README.md) · See the [requirements traceability](../../plans/requirements-traceability.md)
