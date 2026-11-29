# UI copy

Words in an interface exist to help someone understand and act. Treat them like spacing and colour:
deliberate, consistent, and as few as the job allows.

## Voice

- Plain verbs, sentence case, second person ("you"). No exclamation marks in system messages.
- Describe what something is or does; don't sell it inside the product.
- Use the user's vocabulary, not the system's: "people who can edit", not "ACL principals".
- One term per concept across the whole product (pick "workspace" or "project", never both).
- Match tone to the moment: neutral for routine, direct for errors, warm only for rare successes.

## Buttons and links

- Start with a verb and name the result: "Save changes", "Send invoice", "Delete 3 files".
  Not "Submit", "OK", "Yes", "Learn more", "Click here".
- The same action keeps the same name through the flow: "Publish" → "Publishing…" → "Published".
- Destructive buttons say what is destroyed. The confirm dialog repeats it: title "Delete project
  'Atlas'?", body with the consequence ("Its 214 tasks are removed for everyone. This can't be
  undone."), buttons "Delete project" / "Cancel".
- Link text makes sense out of context (screen readers list links): "Read the API reference", not "here".
- Toggle labels describe the on state ("Email me about new comments").

## Forms

- Every field has a visible label; placeholder text is an example, never the label.
- Say what's required or what's optional, whichever is rarer, and stick to it.
- Helper text before the user fails: format, limits ("Up to 80 characters").
- Errors next to the field, specific and fixable: "Enter a date after 12 March", not "Invalid input".
- Don't clear what the user typed when validation fails.

## Errors and failure

- Say what happened, why if known, and what to do next: "Couldn't save: you're offline. Your
  changes are kept on this device and will sync when you reconnect."
- No apologies and no vague blame ("Something went wrong"). No raw error codes or stack traces
  for users; put a reference ID in the details for support.
- Offer the action: Retry, Reconnect, Contact support with the reference.

## Empty, loading and success states

- Empty: what belongs here and one action to get there ("No invoices yet. Create your first invoice").
  Distinguish "nothing yet" from "nothing matches your filters" (offer "Clear filters").
- Loading: say what is loading when it takes more than a moment ("Importing 1,240 contacts…"),
  with progress if known.
- Success: confirm the specific result, briefly, and offer the next step or undo ("Invoice sent to
  dana@example.com. Undo").

## Numbers, dates and units

- Format by locale (`Intl.NumberFormat`, `Intl.DateTimeFormat`); thousands separators; units with a
  thin or normal space as the locale wants.
- Relative times for recent things ("5 min ago"), absolute dates after about a week, full timestamp
  on hover.
- Correct plurals (`Intl.PluralRules`): "1 file", "2 files", "No files".
- Ranges with an en dash (9–17), real ellipsis (…), curly quotes, a non-breaking space between a
  number and its unit where wrapping would split them.

## Microcopy checklist

- [ ] Every button starts with a verb and names its result.
- [ ] Every error says what to do next.
- [ ] Every empty state offers one action.
- [ ] No placeholder-as-label, no "Submit", no "Learn more", no "Something went wrong".
- [ ] Terms are consistent across screens.
- [ ] Text survives 30–40% expansion in translation without breaking the layout.
