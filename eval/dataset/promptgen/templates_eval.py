"""Evaluation templates (never used for training)."""
from .templates import Template as T

TEMPLATES = (
    # Emails
    T("e-email-1", "email", "Can you write a polite email to {P1} at {E1} saying the delivery to {A1} is delayed until Friday?"),
    T("e-email-2", "email", "Draft a reply to {P1g}: thank her for the quote from {O1} and ask her to call me on {PH1}.", female=("P1",)),
    T("e-email-3", "email", "Write an email introducing {P1} to {P2}. {P1g} has just joined {O1} as finance lead."),
    T("e-email-4", "email", "Rewrite this so it sounds friendlier:\nHi {P1g}, the contract with {O1} still isn't signed. Send it back to {E1} today."),
    # References
    T("e-ref-1", "reference", "Write a reference letter for {P1}, who worked with me at {O1} for three years."),
    T("e-ref-2", "reference", "I need a short character reference for my neighbour {P1}, who lives at {A1}."),
    T("e-ref-3", "reference", "Write a LinkedIn recommendation for {P1} from {O1}, highlighting her work with {P2g}.", female=("P1",)),
    # Rotas
    T("e-rota-1", "rota", "Make a weekly rota for the café: {P1g}, {P2g} and {P3} each need two morning shifts."),
    T("e-rota-2", "rota", "Plan the on-call schedule for December. {P1} can't do weekends and {P2} prefers nights. Put it in a table."),
    T("e-rota-3", "rota", "Swap my Tuesday shift with {P2g} and let {P1} know at {E1}."),
    # Invoices
    T("e-inv-1", "invoice", "Create an invoice from {O1} to {P1}, {A1}, for 12 hours of consulting at 45 an hour. Pay to {IBAN}."),
    T("e-inv-2", "invoice", "Check this invoice for mistakes:\nBill to: {O2}\nAttn: {P1}\n{A1n}\nCard on file: {CARD}"),
    T("e-inv-3", "invoice", "Write a payment reminder to {P1} for invoice 2291. Our bank details are {IBAN}."),
    # Support requests
    T("e-sup-1", "support", "My account is locked. Name: {P1}, email: {E1}, phone: {PH1}. Can you write the support ticket for me?"),
    T("e-sup-2", "support", "Help me complain to {O1} about a parcel that never reached {A1}. The order was placed by {P1}."),
    T("e-sup-3", "support", "Summarise this ticket: customer {P1} (DOB {DOB}) says {O1} charged card {CARD} twice."),
    T("e-sup-4", "support", "I'm {P1} and my {NIDL} is {NID}. Write a letter asking the tax office to update my address to {A1}."),
    # Code with secrets
    T("e-code-1", "code", 'Why does this script fail?\n```python\nclient = Mailer(api_key="{SECRET}")\nclient.send(to="{E1}", name="{P1}")\n```'),
    T("e-code-2", "code", "Explain this config file:\nDB_HOST={IP}\nADMIN_EMAIL={E2}\nAPI_TOKEN={SECRET}"),
    T("e-code-3", "code", 'Write a unit test for a function that formats the name "{P1}" and the company "{O1}".'),
    T("e-code-4", "code", "Fix the SQL: INSERT INTO customers (name, phone, city) VALUES ('{P1}', '{PH1}', '{CITY}');"),
    # Multi-turn snippets
    T("e-turn-1", "multi-turn", "User: I need to send a parcel to {P1}.\nAssistant: Sure. What's the address?\nUser: {A1}. Her number is {PH1}.", female=("P1",)),
    T("e-turn-2", "multi-turn", "User: Who should lead the {O1} pitch?\nAssistant: Who is on the team?\nUser: {P1g}, {P2} and me. {P1g} knows the client best."),
    T("e-turn-3", "multi-turn", "User: Draft a birthday message for my colleague.\nAssistant: What's their name?\nUser: {P1}. Born {DOB}, so it's a big one."),
    # CVs and letters
    T("e-cv-1", "cv", "Improve my CV header: {P1}, {A1}, {E1}. Five years at {O1}, two at {O2}."),
    T("e-cv-2", "cv", "Turn this into a cover letter: I'm {P1}, I live in {CITY}, and I want the analyst role at {O1}."),
    # Meeting notes
    T("e-meet-1", "meeting", "Write minutes: attendees {P1}, {P2} and {P3g} from {O1}. Action: {P2g} to send the figures to {E1}."),
    T("e-meet-2", "meeting", "Summarise the call with {O1}. {P1} agreed to visit our office at {A1} next month."),
    # Chat in lower case
    T("e-low-1", "chat", "can u ask {P1g} if {P2g} is coming to the party at {A1}", lower=True),
    T("e-low-2", "chat", "tell {P1} from {O1} i'll be late, my number is {PH1}", lower=True),
    T("e-low-3", "chat", "remind me to call {P1g} about the rota tomorrow", lower=True),
    # Names that are ordinary words, and the words on their own
    T("e-word-1", "hard", "Ask {WNg} whether the report for {O1} is ready."),
    T("e-word-2", "hard", "Write a thank-you note to {WN} for covering my shift on Sunday."),
    T("e-word-3", "hard", "Mark the date in the calendar and hope the weather holds.", hard=("ordinary-words",)),
    T("e-word-4", "hard", "Will you check whether the grace period applies to this invoice?", hard=("ordinary-words",)),
    T("e-word-5", "hard", "I hope you can help me plan a picnic for June with {P1g}."),
    # Organisations named after people
    T("e-po-1", "hard", "Write a complaint to {PO} about the late refund for {P1}."),
    T("e-po-2", "hard", "Compare the pension plans of {PO} and {O1}."),
    # Public figures
    T("e-pub-1", "public", "Summarise what {PUB} said about {PUBORG} in the interview."),
    T("e-pub-2", "public", "Write a reference for {P1} that mentions she once met {PUB}.", female=("P1",)),
    T("e-pub-3", "public", "My colleague {P1} wants a briefing on {PUBORG}'s annual report."),
    # Forms with identifiers
    T("e-form-1", "form", "Fill in this form for me:\nName: {P1}\n{NIDL}: {NID}\nDate of birth: {DOB}\nAddress:\n{A1n}"),
    T("e-form-2", "form", "Translate into plain English: {P1}, holder of {NIDL} {NID}, authorises {O1} to contact {E1}."),
)
