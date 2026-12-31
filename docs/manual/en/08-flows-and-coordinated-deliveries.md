# 8. Run a flow and review the coordinated delivery

This walkthrough explains how to create flows from templates, review impact maps, work with **LIENZO** / **Design studio** and check consistency in coordinated deliveries across repositories.

## Templates, EGM flow and stage-by-stage progress

You can work with flows in two places, depending on what you need:

- In **FORJA → Flow and comparison templates**, to explore reusable templates and compare variants across projects.
- In **Projects → Production and quality → Active flows and impact**, to run the flows tied to a specific project.

### Confirm the planning before you continue

1. In **FORJA → Flow and comparison templates**, open **Create custom template**. Choose the agents, leave **Require human approval after planning** selected and save the template.
2. In **Projects → Production and quality → Active flows and impact**, select the template and read the notice. The starter template lets the flow move on to implementation once planning is complete. If you want to confirm it separately, select the template you just saved. Click **Create flow**.
3. In **Plan for review**, enter the scope and how to check the result. The draft is temporary. **Complete** records the text. Read it again before **Confirm plan and enable the next step**. If the version changed, the stage stays blocked. Click **Refresh**, review the plan and confirm only if you agree. If you have doubts, leave the plan pending. These controls record manual progress and keep the existing permissions.
4. The EGM flow is managed from its own review card, with providers and models per function. Check the impact map and compare the changes before you accept them.

### Review a team's assignments

In **Production and quality → Collaboration and decisions**, select the task and a [team template](04-assignments-permissions-and-tasks.md#split-a-goal-into-parallel-work). Describe the goal and enter the criteria. Click **Prepare team plan**. Compare the template's roles with the agents and models that will receive the requests. If a backup steps in, review the reason.

With a local client as coordinator, ARCONTE prepares the split. If you chose an API model to coordinate, you can authorize a separate request so it proposes how to divide the work. Review what each participant will receive, the files, the permissions and the expected delivery. You can cancel or choose **Authorize split and launch team**. At the end, an independent client verifies the results and you decide whether to accept them.

## Work in LIENZO 1.1

In **LIENZO**, select a project. LIENZO 1.1 opens with your latest design or an example. Click **New** to start from scratch. To follow the Mockup and Prototype walkthroughs in this chapter, click **LIENZO 1.0** in the top right. ARCONTE remembers your choice for that project. Your 1.0 documents stay separate and are not converted to the new format.

### Design alongside your agents

1. Click **Work with agents**. The conversation opens next to the design. If the project already has one, you continue there. Otherwise, choose who takes part and describe the screen you want.
2. Keep designing while they work. Each agent's name appears on the pieces it changes. If it is working on another screen, a notice takes you there.
3. Ask for adjustments in your own words. **Ask an agent**, above the design, writes down which screen and element you mean. “Make this button bigger” works: the agent knows which screen you are looking at and which piece is selected.
4. If you and an agent change the same value, yours is kept and the agent is told. Only you can change locked pieces.
5. **Undo** in the studio goes through your changes only. To remove an agent's changes, use **Undo** in its message. Anything someone changed afterward is kept, and so is one of its screens if others already use it.

It is the same conversation as in the project's chat: **Open in the chat** takes it to the whole window. From the chat, type `/lienzo` and what you want, or open **More → Design in LIENZO**. If you ask for a design without leaving the chat, LIENZO works in the background and **View** takes you to the result. Each agent sends the design to its provider and uses its account's quota. LIENZO works with one project at a time: if you are looking at another one, the agent will ask you to switch.

### Save and recover a design

1. Select an unlocked layer, edit its text and check the result. Use **Undo** to reverse the change.
2. Open **Project** and click **Add to project**. Use **Save new version** for subsequent edits. Save before opening another document, as opening it removes the recovery copy.
3. Before taking a break, wait for **Copy protected**. Your computer keeps the two most recent encrypted copies. When you return, LIENZO opens the latest valid copy as a separate design. Save it in **Project** to keep it. Recovery excludes chat messages, permissions, pending proposals and history.

If a warning appears, open **Recovery** and click **Retry copy** if available. You can also select **Save editable** and check the download before leaving.

### Choose between a copy and project files

- **Code → Edit HTML** opens a copy. Select a page, edit an element and click **Review change**, **Apply to copy** and **Download copy**. The original stays intact.
- **Code → Project** lets you edit actual React or HTML files. LIENZO reads the code without running the app, so the preview may differ from the running app. Select a screen and an element. Check the file and line number. If other screens share the style, check where it appears before selecting **Change all**. Use **Locks** to protect text or styles.

Click **Add to proposal** and **Review proposal**. Clear the boxes for changes you want to leave out. Check the preview and the differences in each file before confirming the write. To recover the previous version, open **Changes written** and click **Restore**. If someone edited the file afterward, check the project history to preserve their work.

### Assign a change with a budget and a review

1. Select a visible, unlocked layer. Click **More**, if you see it, and open **Team**. In **Code → Project**, you can also select an element with values that can be edited independently. Try “Shorten the button label and improve contrast.”
2. If you saved rules in **Preferences**, select only those you want to share for this assignment. Check the goal, values and selected rules before sending. Each participant also receives the replies from previous steps.
3. Pick a model to direct the work, one to create the proposal and one to review it. Choose a different model for the independent review than the one that created the proposal. Check that the project budget allows all three requests, both overall and per client and model. Each request you send counts even if you stop it. The provider sets the price.
4. Authorize each request separately. You can pause between steps or stop the assignment. If the reviewer approves, inspect the proposal and decide whether to apply it to the layer. For code changes, review the differences and choose what to write to the files.

## LIENZO, Design studio and coordinated delivery

The following Mockup and Prototype walkthroughs use **LIENZO 1.0**.

- In **LIENZO**, choose a project, enter the name and click **Create document**. To start another one, select **New document…** in the document list.
- To change the mockup with an agent, choose a frame or an unlocked layer and open **LIENZO chat**. Try “Make it 320 pixels wide and use a dark blue”. Check the data in **Review what will be sent**, authorize sharing the selection and send the message.
- Compare the current values with the proposed ones. Click **Apply changes** or **Discard**. If the version or the selection changed, ask for a new proposal. **Undo** reverts the edit. Each request shares the selection as it is at that moment. Video tracks and code are edited in their own tools.
- In **Mockup**, choose a target frame. Use **Frame** to add another size, and the toolbar tools to insert shapes, buttons, text or images. Press **Esc** to close a menu or cancel a drag.
- Drag a layer, or select it in **Layers** and enter its position in **X** and **Y**. In the inspector you can change the dimensions, shape colors and text size. Confirm the numbers with **Enter** or by leaving the field. **Undo** reverts a complete move.
- Use **−** and **+** to change the zoom. Click the percentage to see the mockup at 100%, and **Fit** to frame it again. Zoom is local and doesn't create document revisions.
- Open **Mockup code and preview** to review the result by frame and format. In **Video**, choose a track, enter the label and duration and click **Add clip**. The clip is added to the end of the chosen track.
- In **Images and gallery** you can review versions of an image and their annotations. Design studio lets you check contrast and accessibility. When you use external connectors, check what you're about to send and whether the service charges for it.
- **Coordinated delivery (`F` / `E7-4` and `E7-6`):** in **Quality and restore** you can define rows of expected deliverables (relative path, expected version and **SHA-256**) to check consistency across code, content, images and instructions, and generate compatible sets across repositories.

## Practice in LIENZO

With **Start** you can prepare a practice document and add a sign-in frame. Select the title, change **Text** in Properties and press Tab to save. Open Prototype, check the kit's contrast and create the prototype. Review **Read the elements and their destinations** and choose **Save local design**. To work with an agent during this practice, you need to click **Ask models for this proposal** and review what will be sent.

Choose **Test on mobile**. Click **Sign in** without filling in the fields and check the warnings. With **Reopen prototype**, verify that the title is still in place. The other practice exercises are in **More LIENZO practice**. In image annotations, you can move the marker with the arrow keys and confirm its position with Enter or Space.

## From the first frame to a clickable prototype

1. In **Mockup**, open a document and choose **Sign-in** in **Insert mockup**. A new frame is added. You can move each layer or change its text. Select the frame you want to convert.
2. Click **Open Prototype** and choose **Brand kit**. Choose the name, colors, fonts, corner rounding and button style. You can import a PNG, JPEG or WebP logo of up to 8 MiB and 12 megapixels. **Save brand kit** applies it to the project's prototypes. Each element can have its own colors.
3. Choose **Create prototype**. Check which screen will be added and give the prototype a name. To use an agent, adjust the message, open **Review what will be sent**, choose the client and model and authorize the selection. Click **Create with agent**. Compare the proposal and choose **Apply changes** or **Discard**. If you'd rather work without sending anything, **Save local design** uses the layout shown on the left. Images are verified when you save.
4. Use **Back to mockup**. Create another document in the same project and add **Dashboard**. Open **Prototype**, select the earlier prototype and check the source screen. Click **Add to existing prototype**. The proposal offers to connect the first available button on each screen, keeping the existing links. Check the connections before you confirm. If that frame was already added, use **Edit existing screen**.
5. In **Edit**, select a button and set its destination in **Go to**. Click **Save changes**. To change a layer's role, use **Role**. To ask the agent to adjust text or appearance, select an element, open **LIENZO chat** and review the proposal before you apply it.
6. In **Preview**, test the form with a made-up email address and a test password of at least eight characters. Check the error messages and the flow between screens. The form only simulates the interaction and clears the data when you navigate. Authentication in a real app requires its own service.
7. Switch between **Desktop** and **Mobile**. **Open isolated view** starts the flow from the prototype's first screen. **Prototype code** contains all the screens and the navigation in a single HTML file. **Mockup code and preview** belongs to the source document.
8. In **Prototype**, **Undo** and **Redo** step through changes to all prototypes and to the project's brand. The history keeps up to 50 changes, up to a maximum of 16 MiB. Save before you close the app. Drafts from this session are kept in memory while you switch views. If an image no longer matches the saved version, choose the correct asset again.

## Current scope and partial or pending features

According to the [requirements traceability](../../plans/requirements-traceability.md):

- **Visual editor and automatic flow dispatch (`E7-2`, partial):** DAG templates are currently instantiated and moved forward through **manual approval per stage**; the complete visual flow editor and automatic per-stage dispatch are still missing.
- **Real parallel comparison (`E7-1`, partial):** the default runner in production generates deterministic comparisons without isolating real branches or running the external providers at the same time.
- **Dry run in an isolated copy with QA (`E7-3`, not implemented):** automatically running a proposal in a copy before applying it to the project is still missing.
- **Live runs with real accounts (`EGM`, `E7-5` and `E7-4`, partial / tested with test doubles):** current tests prove persistence, roles, image generation and SHA-256 verification with simulated runners or in synthetic repositories; live qualification with multiple real accounts and repositories in a complete flow still needs to be done.

---

Back to the [manual index](README.md) · See the [requirements traceability](../../plans/requirements-traceability.md)
