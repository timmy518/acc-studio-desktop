# Lead mode

**English** | [한국어](../ko/lead-mode.md)

[Features](features.md) · [Model tools](agent-tools.md#command_workers)

Send one goal. The lead splits it into tasks, directs the workers, checks their results and writes the final answer. Each worker starts in its own session, even when several use the same model.

To **let Gemini Web lead**, open [Gemini Web](side-pane.md#gemini-web) and choose **Mode → Gemini leads**. Review and approve each assignment round. Return only the parts that Gemini needs for its synthesis. You may select GPT, Claude and AGY once each in this conversation. If Gemini replies in prose, you can ask the selected models for a read-only review.

## Getting started

1. Choose a conversation or select **＋ New conversation**. Check the working folder and permission.
2. Open **Options ▾ → Lead mode** in the composer. On a phone, open **Permission · folder ▾** first.
3. Under **Lead model**, choose Claude, Codex or Antigravity, then the model and effort. You choose the lead in both modes.
4. Choose **Manual** or **Automatic**, then **Apply**. Applying the settings starts no turns.
5. Check the green strip above the input box. Enter the goal and the criteria for completion, then press **Send**.

<p align="center">
  <img src="../images/en/dark/chat-lead-composer.png" alt="Composer showing the lead and worker count" width="100%">
</p>

For example, “Review coupon and rounding rules before release. Test boundary values for each rule. If a test fails, include the steps to reproduce it and the results after the fix.”

## Manual

<p align="center">
  <img src="../images/en/dark/chat-lead-manual.png" alt="Two workers using the same GPT model with different reasoning efforts" width="692">
</p>

- Each row represents one worker. Choose a model and effort and optionally enter a role. **Duplicate** adds a copy. Use **Remove** or **＋ Add worker** to change the roster.
- For example, assign coupon review to one GPT worker at `high` and rounding tests to another at `medium`. Workers can use the same model as the lead.
- The lead gives instructions to numbered slots. Each slot runs one task at a time. The lead must use your selected models and efforts and assign at least one task to every slot.

## Automatic

<p align="center">
  <img src="../images/en/dark/chat-lead-auto.png" alt="Letting the lead choose workers and effort" width="692">
</p>

The lead decides how many workers to use and chooses a model and effort for each task. It receives guidance to prefer low effort for simple checks, medium for implementation and high for difficult design or verification. The lead makes the actual choice. The server checks model availability, supported effort and remaining quota. It rejects the entire batch before launch if a task lacks a difficulty rating or rationale, or uses an unsupported combination. Antigravity uses the model identifier that includes the effort level.

## Using new models and reasoning efforts

Opening lead mode reads the installed CLIs on this PC. If an option becomes available while the dialog is open, select **Refresh models**. Your role descriptions stay in place. As long as the CLI reports new choices in the same format, you can use them without updating Studio or restarting the server.

- In **Manual**, choose a model for the lead and each worker. The effort picker shows only that model’s levels. A worker with no separate effort setting shows **N/A**.
- In **Automatic**, the lead can request an updated list during a task and assign a new effort to a model that supports it.
- **Unavailable** means a saved choice is missing or an alias now points to a different model. Replace the highlighted choice or remove the worker. Both modes check the lead. Switching to Automatic leaves the saved manual workers out of the request.

<p align="center">
  <img src="../images/en/dark/chat-lead-unavailable.png" alt="The first worker needs a replacement model and the second needs a different effort" width="692">
</p>

The server checks the list before dispatch and again when a queued job gets a slot. A withdrawn choice prevents a new launch. Jobs already running continue. A temporary lookup error keeps the last successful list. The next successful response replaces it.

## Following and stopping work

A direct request shows **User → Claude**. A lead’s task shows **AI assignment · Claude #1 → Codex**. The number identifies the worker within that Lead turn. The sender stays visible during execution, after refresh and in saved conversation and work records. A user who types `[Delegated task]` still appears as the user.

Work history separates requests from different senders even if the same model received identical text at the same time. Assignments with different leads or worker numbers also stay separate. For old records without sender data, the window checks the original header. If the sending model is unknown, the label reads **AI assignment → Codex**.

<p align="center">
  <img src="../images/en/dark/chat-lead-running.png" alt="The lead, two assignments and the first worker’s reply grouped with the guidance" width="100%">
</p>

- Below the lead card, follow each numbered task’s model, role, progress and result. Automatic mode also shows difficulty and the reason for the choice. Reopen the conversation to find assignment details on the answer cards.
- The lead can message or stop a specific running worker. After collecting a result, it can give the worker another assignment in the same session or start a fresh task. Each run counts toward the provider’s usage.

Tell another model “Tell the lead to keep the project public” to [relay your original request](agent-tools.md#send_to_conversation). The lead’s guidance and the worker’s reply share a message number. In the example below, **#14** identifies the message and **Codex #1** identifies the worker.

Both cards show the text of the lead’s guidance while the worker is preparing a reply. When the worker replies, the cards group it with the guidance. A green line connects the pair, with the reply indented below the instruction. Worker numbers and arrows distinguish participants even when they use the same model. On each card, the exchange moves above the next step when it starts. Expand **Steps** after the turn to read it again. Answer [questions addressed to you](screens.md#notices-and-questions-for-you) above the composer.

<p align="center">
  <img src="../images/en/dark/chat-relay.png" alt="Send history grouping a relayed request, lead guidance and a question with their replies" width="100%">
</p>
- **Stop** on a worker card stops that job. **Stop** on the lead card also cancels its running and queued workers. Files already written remain in place.
- If the lead skips required assignments or finishes before collecting every result, the window marks the turn as failed and stops outstanding workers. A collected result can report a failure. Check the final answer and verification results for how the lead handled it.
- **Turn off lead mode** takes effect on the next send. Switching conversations, choosing **Multiple models** or reloading also turns it off. This browser remembers your last mode and manual roster. While lead mode is on, changing the composer model selects the lead for your next request.

## Permissions and capacity

- **Workers share a folder.** Their sessions are independent. Editing the same file can cause conflicts, so the lead is instructed to divide file ownership. Worker permission defaults to read-only. The lead can request Safe or Auto for edits, capped at its own permission.
- When the Antigravity (Gemini) lead runs in **Bypass**, both Codex and Antigravity workers inherit **Bypass** for `safe` or `auto` assignments. The server immediately approves command and file edit requests from these Antigravity workers. A new assignment with no permission or with `readonly` stays read-only. A `followup` without a permission keeps the previous request’s permission.
- **There is no fixed roster size.** The concurrency setting applies to both leads and workers. Choose at least two slots or Unlimited for a lead and workers on the same provider. Tasks queue when capacity runs out. If leads alone occupy every slot for a provider, the server rejects assignments that cannot make progress.
- Depth, per-turn and reserve limits apply alongside provider limits. The lead needs a local CLI with window tools. Antigravity print mode cannot lead. Teams, debates and sending to multiple models are separate features.

<details>
<summary>Phone layout</summary>

<img src="../images/en/dark/chat-lead-mobile.png" alt="Choosing a lead and workers on a phone" width="360">

</details>
