# 9. Monitor work, get an alert and arm or cancel shutdown

This walkthrough covers source monitoring, portable backups, shortcuts and the **Automatic shutdown with draining** system, both from the **Settings** window and from the Windows system tray.

## Source monitoring, quota and backups in Settings

Open **Settings** in the left sidebar. Its seven categories group the tools for day-to-day control:

- **Appearance and accessibility:** theme, scale, and reading and reduced-motion preferences.
- **Models and subscriptions:** preferred starting client, default models and local session checks.
- **Privacy and security:** permission policies (with an `F5` grant or revoke simulator that doesn't change real permissions), per-project profiles and security diagnostics.
- **Data and backups:**
  - **Local data folder:** opens the local location of your projects, backups and preferences.
  - **Quota checkpoint and continuity:** set the preventive pause threshold if you use declared subscriptions, and create or restore verified local backups.
  - **Encrypted portable backups (`E8-2`):** export and import cleaned-up continuity, with an explicit confirmation before anything is overwritten.
  - **Reviewable support bundle (`X-13`):** preview the limited logs, with secrets redacted, before you approve their export.
- **ARCONTE Bar and shortcuts:** open or close the ARCONTE Bar, sync its theme and look up the global shortcuts (`Ctrl + Shift + A` to bring ARCONTE to the front, `Ctrl + K` to search, `Enter` to send and `Ctrl + Enter` to insert a line break in Chat and Projects, `Escape` in Focus view and `Ctrl + Alt + Space` / `Ctrl + Alt + V` in the ARCONTE Bar).
- **Integrations:** brings together CLI client and local session checks, the user's provider connections, optional exchange with Arconte Hub (`E8-4`), MCP bridge status, diagnostics and authorized repair of integrations (`E8-1`), notes on the local `.ics` calendar (in the ARCONTE Bar) and **Automatic shutdown with draining (E9-4)**.
- In **Team**, duplicate a template and assign the roles that match your clients or API connections. For verification, choose a read-only client that's independent of the ones doing the research.
- **Source monitoring (`F3`):** from **Deliverables** in each project you can monitor source files (such as key tables or documents) and generate a linked task when changes are detected on demand.

## Arm or cancel shutdown with draining

In **Settings → Integrations → Automatic shutdown with draining (E9-4)**:

1. Review the live inventory of tasks, queue and active agents.
2. Choose the **Shutdown mode**:
   - **Forced** (default): when ARCONTE is done, Windows forcibly closes other programs so none of them can block the shutdown. Anything you haven't saved in them is lost.
   - **Normal:** a program with unsaved changes can block the shutdown.
3. Click **Arm shutdown** and confirm it in the window that appears. ARCONTE waits for its own work to finish, stops accepting new work, starts the countdown (60 seconds unless you change it) and shuts down the computer. **It doesn't see or wait for work in other apps.** If you need to stop it at any point during draining or the countdown, click **Cancel shutdown** in the window or use the menu of the **ARCONTE** icon in the Windows system tray.
4. If ARCONTE closes or restarts while a shutdown was armed, it comes back in the safe disarmed state and logs the earlier event in its history.

## Desktop notifications

Go to **Settings → ARCONTE Bar and shortcuts → Desktop notifications** and select **Turn on notifications**. Choose the alerts you want and select **Allow notifications**. **Not now** keeps them off. You can test a notification, change individual categories or turn them all off and keep your choices in this profile.

Notifications work while ARCONTE is open, even when its window is hidden and the Bar is not installed. Previews omit conversations, file paths and account details. Locking Windows dismisses notifications and cancels pending permission requests in the panel.

- **Task finished** tells you if the task finished, failed or was canceled. Open activity to check the outcome.
- **Permission requests** identify the agent and summarize the action. Select **Review and decide** to check the destination and content in the same notification. Allow once or deny. **Always allow** appears only for reusable permissions and covers the scope shown. Each file write and execution needs a separate decision. Enabling notifications never grants work permissions.
- **Agent questions** opens the original question. Reply in the panel if quick reply is available. Otherwise, open the original task or chat.
- **Update available** requires a valid, signed local notice of a newer stable version. If the channel is not configured yet, your choice is saved. The alert never downloads or installs anything.

## Windows top bar

The Bar is optional. To add it later, close ARCONTE and the Bar. Run the installer again and select **Install the ARCONTE top bar for Windows** under **Shortcuts and top bar**. You can use ARCONTE without this component.

1. In Desktop, click **ARCONTE Bar**. The top strip reserves its own space in Windows. The ARCONTE symbol takes you back to Home. From there, open **Direct Chat**, **LIENZO** or **FORJA**. On compact screens, hover over the icons to read their names.
2. If the installed Bar is disconnected, select **Connect to ARCONTE**. The Bar will reopen linked to Desktop. You can also quit it from **Settings** and open it from Desktop. Clipboard history and the Local bridge are separate options.
3. The bell and **Ctrl + Alt + N** show up to six recent alerts. With the Bar connected, **Notification settings** opens your preferences in Desktop. **Clear** removes alerts from the bell and keeps conversations intact. **Activity** shows recent tasks, questions and results for this session.
4. Open a question and check the agent and project. When you see **Your reply**, type and press **Enter**. Press **Ctrl + Enter** for a new line. In a group chat, only the selected author receives your reply. Open ARCONTE for commands, attachments and sessions without quick replies. If delivery is uncertain, check your history before trying again.
5. For a permission request, choose **Review permission**. Check the destination, account and content in the protected panel. **Allow** authorizes that request. **Always allow** is only available for reusable scopes. Revoke text permissions in **Chat → Memory and savings** and delegation permissions in **Policy**. **Deny** or **Esc** rejects the request. Each file write and execution requires its own decision. Expired requests grant nothing.

## Send to ARCONTE from the Bar (Arconte Hub, `E8-4`)

1. In ARCONTE, open **Settings → Integrations → Local bridge** and click **Turn on Local bridge**. While it's on, ARCONTE listens only on this computer (`127.0.0.1`), with a new key each time it's turned on.
2. In the ARCONTE Bar, open **Clipboard**, choose an item and click **Send to ARCONTE…**.
3. The menu shows what you're about to send (the start of the text and its size, or the screenshot's name) and the list of projects. Choose the destination or **Cancel**; canceling writes nothing.
4. ARCONTE saves the item as an **external reference draft** in the chosen project. It doesn't start any agent or send it to any provider. You'll see it in **Items received in Local bridge**, in the same panel. If you already had it open, click **Refresh status** to check that it arrived.

- Retrying the same item to the same project doesn't duplicate it.
- The bar can only deliver images from its own data folder (screenshots and clipboard). For other files, use **Choose file** in the ARCONTE panel.
- If ARCONTE is closed or the Local bridge is turned off, the bar says so and sends nothing. Turning it off closes the connection and deletes the key.

## Current scope and partial or pending features

According to the [requirements traceability](../../plans/requirements-traceability.md):

- **Inventory of external services and sessions (`E9-1`, partial):** the panel collects internal tasks and declared jobs, but automatically checking services and sessions outside the system before authorizing shutdown is still missing.
- **Physical shutdown test (`E9-5`, partial):** the real shutdown (`E9-3`) only works in the installed app and always with your confirmation. It's covered by a stand-in that doesn't shut anything down; the physical test in an authorized VM is still pending.
- **Persistent cursor-based alert queue (`E9-6`, not implemented) and real delivery to WhatsApp (`E9-7`, not implemented):** only simulated local alerts and receipts exist today; the cursor-based query endpoint, the external connector, the linked account and confirmation of receipt on the phone are still missing.


---

Back to the [manual index](README.md) · See the [requirements traceability](../../plans/requirements-traceability.md)
