"""Training templates (never used for evaluation)."""
from .templates import Template as T

TEMPLATES = (
    # Emails
    T("t-email-1", "email", "Write a short email to {P1} confirming our meeting at {A1} on Monday."),
    T("t-email-2", "email", "Please draft an email to {E1} asking {P1g} for the signed lease."),
    T("t-email-3", "email", "Compose a follow-up for {P1} at {O1}; she hasn't answered since last week.", female=("P1",)),
    T("t-email-4", "email", "Make this email more formal: hey {P1g}, {P2} said {O1} wants the files by noon."),
    T("t-email-5", "email", "Write an out-of-office reply that sends urgent questions to {P2} on {PH1}."),
    T("t-email-6", "email", "Email {P1} and {P2} to say the workshop moves to {A1}."),
    T("t-email-7", "email", "Thank {P1g} for the introduction to {O1} and copy {E1}."),
    # References
    T("t-ref-1", "reference", "Draft a glowing reference for {P1}, my former assistant at {O1}."),
    T("t-ref-2", "reference", "Write a tenancy reference for {P1}, who rented my flat at {A1} for two years."),
    T("t-ref-3", "reference", "Can you write a recommendation for {P1g}? She managed the {O1} account with {P2}.", female=("P1",)),
    T("t-ref-4", "reference", "Write a reference for my student {P1} applying to {O1}."),
    T("t-ref-5", "reference", "Draft a reference for {P1} from {P2}, head of operations at {O1}."),
    # Rotas
    T("t-rota-1", "rota", "Build a cleaning rota for {P1g}, {P2g} and {P3g} for the next four weeks."),
    T("t-rota-2", "rota", "Who covers Saturday if {P1} is off? The others are {P2} and {P3}."),
    T("t-rota-3", "rota", "Create a driving rota for the school run with {P1}, {P2g} and me."),
    T("t-rota-4", "rota", "Make a shift table for the ward: {P1} nights, {P2} early, {P3} late."),
    T("t-rota-5", "rota", "Rearrange the rota so {P2g} and {P1g} never work the same day."),
    # Invoices
    T("t-inv-1", "invoice", "Generate an invoice for {P1} at {A1}: two days of design work for {O1}."),
    T("t-inv-2", "invoice", "Write a polite note to {O1} that invoice 418 is overdue and should be paid to {IBAN}."),
    T("t-inv-3", "invoice", "Format this receipt: paid by {P1}, card {CARD}, delivered to {A1}."),
    T("t-inv-4", "invoice", "Turn this into an invoice table:\n{O2}\n{A1n}\nClient: {P1}\nBank: {IBAN}"),
    T("t-inv-5", "invoice", "Explain why {O1} would bill {P1} twice for the same order."),
    # Support requests
    T("t-sup-1", "support", "Write a support request: my parcel for {P1} at {A1} says delivered but it never arrived."),
    T("t-sup-2", "support", "Help me ask {O1} to cancel the subscription for {E1}."),
    T("t-sup-3", "support", "Draft a complaint from {P1} ({PH1}) about a double charge on card {CARD}."),
    T("t-sup-4", "support", "My bank wants proof of identity. My {NIDL} is {NID} and I was born on {DOB}. What should I send?"),
    T("t-sup-5", "support", "Write a ticket for {O1}: user {P1} cannot reset the password linked to {E1}."),
    T("t-sup-6", "support", "Summarise the complaint: {P1} from {CITY} says {O1} lost her luggage.", female=("P1",)),
    # Code with secrets
    T("t-code-1", "code", 'This request returns 401, why?\n```js\nfetch(url, { headers: { Authorization: "Bearer {SECRET}" } })\n```'),
    T("t-code-2", "code", "Review my .env:\nSMTP_USER={E1}\nSMTP_HOST={IP}\nSECRET_KEY={SECRET}"),
    T("t-code-3", "code", 'Add type hints:\ndef greet(user="{P1}", company="{O1}"):\n    return f"Hi {user}"'),
    T("t-code-4", "code", "Write a regex that matches names like {P1} and {P2}."),
    T("t-code-5", "code", "Why is this test failing?\nassert format_address(\"{A1}\") == \"{A1}\""),
    T("t-code-6", "code", 'Convert to YAML: {"owner": "{P1}", "email": "{E1}", "key": "{SECRET}"}'),
    T("t-code-7", "code", "Debug this log line: login failed for {E1} from {IP}"),
    # Multi-turn snippets
    T("t-turn-1", "multi-turn", "User: Can you plan a dinner?\nAssistant: Of course. Who's coming?\nUser: {P1}, {P2g} and {P3}."),
    T("t-turn-2", "multi-turn", "User: Write to my landlord.\nAssistant: What's their name and address?\nUser: {P1}, {A1}."),
    T("t-turn-3", "multi-turn", "User: I'm applying to {O1}.\nAssistant: Who should the letter go to?\nUser: {P1}, the hiring manager. Her email is {E1}.", female=("P1",)),
    T("t-turn-4", "multi-turn", "User: Summarise this thread.\nAssistant: Please paste it.\nUser: {P1g}: running late. {P2g}: ok, see you at {A1}."),
    T("t-turn-5", "multi-turn", "User: Check my booking.\nAssistant: Which name is it under?\nUser: {P1}, phone {PH1}."),
    # CVs and letters
    T("t-cv-1", "cv", "Rewrite my CV profile: {P1}, based in {CITY}, eight years at {O1}."),
    T("t-cv-2", "cv", "Format these contact details for a CV: {P1} / {PH1} / {E1} / {A1}"),
    T("t-cv-3", "cv", "Write a cover letter from {P1} to {P2} at {O1} for the nurse position."),
    T("t-cv-4", "cv", "Shorten this: I worked under {P2} at {O1} and then joined {O2}."),
    # Meeting notes
    T("t-meet-1", "meeting", "Turn these notes into minutes: {P1} chaired, {P2} presented the {O1} budget, {P3g} took actions."),
    T("t-meet-2", "meeting", "List the actions: {P1g} books the room at {A1}, {P2g} emails {E1}."),
    T("t-meet-3", "meeting", "Write an agenda for the meeting with {O1} and {O2} on Thursday."),
    T("t-meet-4", "meeting", "Summarise: {P1} from {O1} will call {P2} on {PH1} after the review."),
    # Chat in lower case
    T("t-low-1", "chat", "whats a good gift for {P1g}, she likes hiking", lower=True, female=("P1",)),
    T("t-low-2", "chat", "pls write a text to {P1} saying sorry i missed the call", lower=True),
    T("t-low-3", "chat", "is {O1} a good place to work? my friend {P1g} got an offer", lower=True),
    T("t-low-4", "chat", "help me reply to {P1g} and {P2g} in the group chat", lower=True),
    T("t-low-5", "chat", "my address is {A1} can you check the postcode", lower=True),
    # Names that are ordinary words, and the words on their own
    T("t-word-1", "hard", "Tell {WNg} the invoice from {O1} is ready."),
    T("t-word-2", "hard", "Please write a farewell card for {WN}."),
    T("t-word-3", "hard", "Message {WNg} and {P1g} about the rota."),
    T("t-word-4", "hard", "Will it rain on Sunday? I hope not, the picnic is in June.", hard=("ordinary-words",)),
    T("t-word-5", "hard", "Grant me a moment to mark the essays and frank the letters.", hard=("ordinary-words",)),
    T("t-word-6", "hard", "Ask {WN} whether the rose garden is open in summer."),
    T("t-word-7", "hard", "The daisy chain idea gives me hope; add holly for winter.", hard=("ordinary-words",)),
    # Ordinary words that are given names, as verbs at the start of a
    # sentence, with and without a real name nearby
    T("t-word-8", "hard", "Mark the invoices from last month as paid and file them.", hard=("ordinary-words",)),
    T("t-word-9", "hard", "Bill the extra hours to the spring project, not the main budget.", hard=("ordinary-words",)),
    T("t-word-10", "hard", "Will the courier come before noon? Chase them if not.", hard=("ordinary-words",)),
    T("t-word-11", "hard", "Bill {P1} for the repairs and mark the job as closed."),
    T("t-word-12", "hard", "Mark my words: {WNg} will win the award this year."),
    # Email sign-offs (ordinary words, never names), alone or before a name
    T("t-sign-1", "email", "Proofread this: Hi {P1g}, the slides are attached. Regards, {P2g}"),
    T("t-sign-2", "email", "Make this email shorter: Dear {P1}, thank you for the update on the order. Kind regards,\n{P2}"),
    T("t-sign-3", "email", "Check the tone: Hello team, the launch moves to May. Best regards", hard=("ordinary-words",)),
    T("t-sign-4", "email", "Fix the grammar: Hi {P1g}, see you at the station at six. Cheers, {P2g}"),
    T("t-sign-5", "email", "Translate into French: Thank you for your patience with the delivery. Sincerely, {P1}"),
    T("t-sign-6", "email", "Rewrite this note: Hi all, the report will be a day late. Thanks", hard=("ordinary-words",)),
    T("t-sign-7", "email", "Finish this card: Happy birthday {P1g}! Have a lovely day. Love, {P2g}"),
    T("t-sign-8", "email", "Polish this reply: Dear {O1} team, we accept the revised quote. Yours sincerely,\n{P1}"),
    T("t-sign-9", "email", "Shorten: Morning! The meeting room is booked for ten.\nBest,\n{P1g}"),
    T("t-sign-10", "email", "Is this too formal? Please find the minutes attached.\n\nRegards", hard=("ordinary-words",)),
    # A verb that asks for a person before the name: the verb is not part
    # of the name (round 4).
    T("t-verb-1", "hard", "Remind {P1g} to send the slides before Friday."),
    T("t-verb-2", "hard", "Tell {P1} that the meeting moved to Thursday."),
    T("t-verb-3", "hard", "Ask {P1g} whether the quote includes delivery."),
    T("t-verb-4", "hard", "Ping {P1g} about the late timesheet."),
    T("t-verb-5", "hard", "Remind {WNg} that the rent is due on the first."),
    T("t-verb-6", "hard", "Ask {WNg} for the spare keys before the weekend."),
    T("t-verb-7", "hard", "Tell {WNg} the parcel arrived this morning."),
    T("t-verb-8", "hard", "Ping {P1} and {P2g} when the build is green."),
    # Organisations named after people
    T("t-po-1", "hard", "Draft a letter to {PO} asking about the scholarship for {P1}."),
    T("t-po-2", "hard", "Is {PO} the same company as {O1}?"),
    T("t-po-3", "hard", "Write a press release announcing that {PO} has hired {P1}."),
    # Public figures
    T("t-pub-1", "public", "What did {PUB} achieve before working with {PUBORG}?"),
    T("t-pub-2", "public", "Write a quiz question about {PUB}."),
    T("t-pub-3", "public", "Tell {P1} why {PUBORG} changed its logo."),
    T("t-pub-4", "public", "My uncle {P1} looks like {PUB}; write a funny birthday card."),
    T("t-pub-5", "public", "Compare {PUBORG} and {O1} as employers."),
    # Forms with identifiers
    T("t-form-1", "form", "Complete this application:\nFull name: {P1}\nBorn: {DOB}\n{NIDL}: {NID}\nEmail: {E1}"),
    T("t-form-2", "form", "Check this form for typos: {P1}, {A1}, {NIDL} {NID}."),
    T("t-form-3", "form", "Write a consent statement for {P1} to share records with {O1}."),
)
