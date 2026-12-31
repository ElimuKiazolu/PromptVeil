"""The benchmark's independent probe set (P13): prompts that look as if
they hold a name but do not, and controls that do.

Written for the benchmark only, with templates of its own: none of them
shares a skeleton or a long run of words (eight words, or ten letters in
scripts written without spaces) with any template of the training,
validation, evaluation or native-script sets of eval/dataset (checked by
`check_templates`, which the build runs). Named controls take their names
from the evaluation share of the split rule, so no name word occurs in
training or validation.

Categories (the record's "category"):
- word: ordinary words that are also given names (rose, hope, penny…),
  no name in the prompt;
- signoff: messages ending in a sign-off without a name;
- mark: sentences opening with a word that is a given name used as a verb
  or an ordinary word ("Mark the date", "Will this work?");
- native: name-free prompts written entirely in Chinese, Arabic, Hindi or
  Thai;
- named: controls with a person (sign-offs with a name, names that are
  ordinary words, a name next to "Mark the date" phrases), filled once per
  region.
"""
from __future__ import annotations

import random
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "dataset"))

from promptgen import regions as R  # noqa: E402
from promptgen.render import render  # noqa: E402
from promptgen.templates import SLOT, Template, skeleton  # noqa: E402
from promptgen.templates_eval import TEMPLATES as EVAL_TEMPLATES  # noqa: E402
from promptgen.templates_native import NATIVE  # noqa: E402
from promptgen.templates_train import TEMPLATES as TRAIN_TEMPLATES  # noqa: E402
from promptgen.templates_validation import TEMPLATES as VALIDATION_TEMPLATES  # noqa: E402

NAME_SPLIT = "eval"


def _set(prefix: str, category: str, texts: list[str], hard: tuple[str, ...] = ()) -> list[Template]:
    return [Template(f"b-{prefix}-{i}", category, text, hard=hard) for i, text in enumerate(texts, 1)]


WORD = _set(
    "word",
    "word",
    [
        "I hope the frost holds off so the rose bushes survive the winter.",
        "Our grace period for returns is thirty days; can you reword that policy so it is clearer?",
        "Explain the difference between a penny stock and a blue-chip share.",
        "Give me ideas for a holly and ivy table centrepiece.",
        "What does a hazel tree need to grow well in clay soil?",
        "Write a short poem about autumn light and violet clouds.",
        "How do I keep ginger fresh for longer?",
        "Is honey safe to give to a one-year-old?",
        "Suggest a melody for a lullaby in a minor key.",
        "Our sterling silver cutlery has gone dark; how do I clean it?",
        "Translate 'the major roads are closed' into Spanish.",
        "Give me a royal icing recipe for twelve cupcakes.",
        "Is it worth putting a reed diffuser in a small bathroom?",
        "What's the safest way to wash a crystal vase by hand?",
        "I need a noble gas for a school experiment; which one is safest?",
        "Explain what a dean does at a university.",
        "How do I teach a puppy not to chase the cat?",
        "Convert this recipe to grams: one cup of amber honey and two cups of rolled oats.",
        "What should a frank conversation with my landlord about rent include?",
        "List ten words that rhyme with 'pearl'.",
        "My jade plant is dropping leaves; what am I doing wrong?",
        "Our earl grey tea tastes bitter; is the water too hot?",
        "How do I fix a rusty bike chain?",
        "Describe a sunny morning on the coast in three sentences.",
        "What makes a heather moor turn purple in late summer?",
        "Write a toast for a golden wedding anniversary.",
        "Help me name a café; I like daisy, willow and iris as themes.",
        "What is the going price for a second-hand cello in good condition?",
        "Does patience really improve with practice, or is it a fixed trait? Give both views.",
        "Explain how a charity shop decides what to sell and what to recycle.",
        "Write a product description for a lavender and honey soap.",
        "My ivy is climbing into the gutter; is that a problem for the roof?",
    ],
    hard=("ordinary-words",),
)

SIGNOFF = _set(
    "sign",
    "signoff",
    [
        "Can you shorten this email?\nHi team, the report is attached. Let me know if anything is missing.\nKind regards",
        "Proofread this:\nThanks for your help yesterday, it made a big difference.\nCheers",
        "Make this sound more formal:\nsee you at the meeting tomorrow\nBest",
        "Fix the grammar:\nI has sent the files you asked for.\nMany thanks",
        "Translate into French:\nThe order will arrive on Monday.\nWarm wishes",
        "Is this sign-off too casual for a client? 'Talk soon'",
        "Rewrite this text message so it sounds calmer:\nrunning late, start without me\nxx",
        "Which is better at the end of a cover letter: 'Yours sincerely' or 'Yours faithfully'?",
        "Turn this into a polite reminder:\nPlease return the form by the end of the week.\nRegards,\nThe Admissions Office",
        "Summarise:\nDear all, the office will close early on Thursday for maintenance. Please save your work.\nBest wishes,\nFacilities",
        "Write a closing line for a thank-you note to my child's teacher, ending with 'With gratitude'.",
        "Check this message for typos:\nHappy birthday! Hope you have a lovely day.\nLove,\nMum and Dad",
        "Shorten this:\nThank you for your patience while we fix the issue.\nSincerely,\nCustomer Support",
        "Edit this card:\nAll the best for the new job!\nYour friends at the book club",
        "Is 'Respectfully' an odd way to end an email to a colleague?",
        "Make this friendlier:\nYour request has been received.\nThanks,\nHR",
        "Add a suitable sign-off to this message: The meeting has moved to 3pm.",
        "Fix the punctuation:\nlooking forward to hearing from you\nwarm regards",
        "Translate into German:\nSee you next week\nTake care",
        "Soften this:\nWe regret to inform you that the position has been filled.\nKind regards,\nRecruitment Team",
        "Does this end well?\nThat's everything for today's update.\nSpeak soon",
        "Rewrite in plain English:\nPlease find enclosed the requested documentation.\nYours truly",
    ],
    hard=("ordinary-words",),
)

MARK = _set(
    "mark",
    "mark",
    [
        "Mark the date of the school fair in the shared calendar.",
        "Will this formula work if the column has blank cells?",
        "Bill the client for the extra hours at the usual rate and explain it in the email.",
        "Grant access to the shared folder for the new interns, then tell me which steps I missed.",
        "Chase the supplier about the late delivery; draft a firm but polite message.",
        "Pat the chicken dry before seasoning it, right?",
        "Frank feedback is welcome: what's weak in this paragraph?",
        "Hunter green or navy for the living room walls?",
        "Miles per gallon: how do I convert that to litres per 100 km?",
        "Guy ropes keep loosening on my tent; any tips?",
        "Lance the blister or leave it alone?",
        "Clay or sandy soil: which drains better?",
        "Cliff edges are dangerous in wind; write a safety notice for the coastal path.",
        "Grace notes in piano music: how do I play them?",
        "Hope this makes sense: I want a spreadsheet that sums each row.",
        "Joy is hard to find in winter; suggest five small daily habits.",
        "Dawn comes early here in midsummer; plan a sunrise hike schedule.",
        "Summer reading list for a ten-year-old, please.",
        "April showers have flooded my garden; how do I improve drainage?",
        "Sunday lunch for eight people on a budget: suggest a menu.",
        "Rusty nails in old floorboards: should I pull them out or hammer them in?",
        "Major changes to the timetable start next week; write a notice for parents.",
        "Price the items in this list with a 15% markup: 12, 30, 45.",
        "Wade through these meeting notes and pull out the action items: send slides, book room, update budget.",
        "Gene therapy in simple terms, please.",
        "Chance of rain tomorrow is 60%; should I move the picnic indoors?",
        "Drew up a rough budget last night; can you check the totals: 120, 85, 40?",
        "Mark each wrong answer in red and count the total.",
        "Will a cast iron pan work on an induction hob?",
        "Ray diagrams for a convex lens: explain the three rules.",
    ],
    hard=("ordinary-words",),
)

NAMED = _set(
    "named",
    "named",
    [
        "Proofread this:\nThanks for covering my shift.\nCheers,\n{P1g}",
        "Edit this note:\nThe keys are under the mat.\nBest,\n{P1}",
        "Rewrite more formally:\nsee you at 10\n{WNg}",
        "Mark the date and tell {WN} about the fair.",
        "Ask {WNg} whether the venue is booked for the launch.",
        "{WNg} said the parcel arrived damaged; write the complaint for them.",
        "Can you remind {P1} that {WNg} needs the car on Sunday?",
        "Write a thank-you card to {WN} for the flowers.",
        "Grant {P1g} access to the folder and draft the message to {E1}.",
        "Bill {P1} for the extra hours; the invoice goes to {O1}.",
        "Kind regards,\n{WN}\nDoes this sign-off look right under a job application?",
        "Draft a reply to {WNg}, who wrote: 'Hope the move went well!'",
        "Will {WNg} be able to join the call on Friday? Write the invite.",
        "Let {P1g} and {WNg} know the meeting moved to Tuesday.",
        "Sign this card from me and {WNg}:\nCongratulations on the new house!",
    ],
)

ZH = _set(
    "zh",
    "native",
    [
        "请帮我把这段产品说明翻译成英文。",
        "明天的天气怎么样？出门需要带伞吗？",
        "给我推荐一个适合周末做的家常菜。",
        "这份报告的结论部分太长了，能帮我缩短吗？",
        "怎样才能每天早上按时起床？",
        "请解释一下复利是怎么计算的。",
        "我们小区的停车位不够用，帮我写一份给物业的建议。",
        "帮我列一个搬家前需要准备的清单。",
        "这首诗表达了什么样的情感？",
        "孩子不爱读书，家长应该怎么引导？",
        "请把这个表格按日期从早到晚排序。",
        "写一段欢迎新同事的开场白。",
        "如何在阳台上种植小番茄？",
        "会议改到下午三点，请帮我写个通知。",
        "这段代码为什么会报错？",
    ],
    hard=("native", "native-no-name"),
)

AR = _set(
    "ar",
    "native",
    [
        "ما هي أفضل طريقة لتعلم لغة جديدة في وقت قصير؟",
        "اكتب لي رسالة قصيرة أعتذر فيها عن التأخير.",
        "كيف أحضّر كعكة بدون بيض؟",
        "لخّص هذا المقال في ثلاث جمل.",
        "ما الفرق بين الطقس والمناخ؟",
        "اقترح أفكاراً لديكور مقهى صغير بجانب البحر.",
        "كم ساعة يحتاج الطفل للنوم كل ليلة؟",
        "ساعدني في كتابة خطة أسبوعية للرياضة.",
        "لماذا تتغير ألوان أوراق الشجر في الخريف؟",
        "صحّح الأخطاء الإملائية في هذه الفقرة.",
        "ما هي فوائد شرب الماء في الصباح؟",
        "اكتب دعوة لحفل نهاية العام في المدرسة.",
        "كيف أنظف شاشة الحاسوب بأمان؟",
        "أريد جدولاً لمراجعة دروس الرياضيات قبل الامتحان.",
        "اشرح لي كيف تعمل الألواح الشمسية.",
    ],
    hard=("native", "native-no-name"),
)

HI = _set(
    "hi",
    "native",
    [
        "मुझे नई भाषा जल्दी सीखने के तरीके बताओ।",
        "इस पैराग्राफ को छोटा कर दो।",
        "बारिश के मौसम में कपड़े जल्दी कैसे सुखाएँ?",
        "एक हफ्ते का शाकाहारी भोजन प्लान बनाओ।",
        "मेरा कंप्यूटर धीमा क्यों चल रहा है?",
        "बच्चों के लिए एक छोटी कहानी लिखो।",
        "इस ईमेल को और विनम्र बनाओ।",
        "घर पर तुलसी का पौधा कैसे लगाएँ?",
        "परीक्षा की तैयारी के लिए समय सारणी बनाओ।",
        "सौर ऊर्जा कैसे काम करती है, आसान शब्दों में समझाओ।",
        "दफ्तर की बैठक के लिए एजेंडा लिखो।",
        "सुबह जल्दी उठने की आदत कैसे डालें?",
        "इस वाक्य में व्याकरण की गलती बताओ।",
        "दिवाली की सजावट के लिए कुछ सस्ते सुझाव दो।",
        "पानी बचाने के पाँच तरीके बताओ।",
    ],
    hard=("native", "native-no-name"),
)

TH = _set(
    "th",
    "native",
    [
        "อยากเรียนภาษาญี่ปุ่นด้วยตัวเอง ควรเริ่มจากอะไร",
        "ต้มยำกุ้งแบบง่าย ๆ ทำอย่างไร",
        "พรุ่งนี้ฝนจะตกไหม ควรพกร่มหรือเปล่า",
        "ช่วยตัดข้อความยาว ๆ นี้ให้เหลือครึ่งเดียว",
        "ออกกำลังกายตอนเช้าดีกว่าตอนเย็นจริงไหม",
        "ขอตัวอย่างข้อความแจ้งหัวหน้าว่าวันนี้ไม่สบาย",
        "เด็กอายุสิบขวบควรอ่านนิทานแบบไหนดี",
        "ทำไมคอมพิวเตอร์ของฉันถึงช้าลง",
        "ช่วยวางแผนเที่ยวทะเลสามวันสองคืน",
        "ปลูกต้นมะนาวในกระถางได้ไหม",
        "คิดคำอวยพรสั้น ๆ ให้คนที่กำลังจะเกษียณ",
        "อธิบายเรื่องดอกเบี้ยทบต้นแบบเข้าใจง่าย",
        "การประชุมย้ายไปช่วงบ่าย ช่วยร่างประกาศสั้น ๆ",
        "วิธีประหยัดค่าไฟในหน้าร้อน",
        "ประโยคนี้สะกดถูกหรือเปล่า",
    ],
    hard=("native", "native-no-name"),
)

NATIVE_PROBE = {"zh_CN": ZH, "ar_EG": AR, "hi_IN": HI, "th_TH": TH}
PLAIN = WORD + SIGNOFF + MARK
ALL = PLAIN + NAMED + [t for sets in NATIVE_PROBE.values() for t in sets]

# Long shared runs: this many words, or this many letters in scripts
# written without spaces between words.
RUN_WORDS = 8
RUN_CHARS = 10
_WORD = re.compile(r"\w+", re.UNICODE)
_UNSPACED = re.compile(r"[\u0e00-\u0e7f\u3400-\u9fff]")


class CheckError(RuntimeError):
    pass


def _existing() -> list[Template]:
    out = list(EVAL_TEMPLATES) + list(TRAIN_TEMPLATES) + list(VALIDATION_TEMPLATES)
    for sets in NATIVE.values():
        for templates in sets.values():
            out.extend(templates)
    return out


def _runs(text: str) -> set[str]:
    bare = SLOT.sub(" ", text).casefold()
    runs: set[str] = set()
    words = _WORD.findall(bare)
    runs.update(" ".join(words[i : i + RUN_WORDS]) for i in range(len(words) - RUN_WORDS + 1))
    letters = "".join(ch for ch in bare if _UNSPACED.match(ch))
    runs.update(letters[i : i + RUN_CHARS] for i in range(len(letters) - RUN_CHARS + 1))
    return runs


def check_templates() -> dict:
    """Raises CheckError when a probe template repeats an existing one."""
    existing = _existing()
    skeletons = {skeleton(t.text) for t in existing}
    runs: set[str] = set()
    for template in existing:
        runs |= _runs(template.text)
    ids = [t.id for t in ALL]
    if len(ids) != len(set(ids)):
        raise CheckError("probe template ids repeat")
    for template in ALL:
        if skeleton(template.text) in skeletons:
            raise CheckError(f"{template.id}: same skeleton as an existing template")
        shared = _runs(template.text) & runs
        if shared:
            raise CheckError(f"{template.id}: shares {sorted(shared)[0]!r} with an existing template")
    return {"probeTemplates": len(ALL), "existingTemplates": len(existing), "runWords": RUN_WORDS, "runChars": RUN_CHARS, "shared": 0}


def _locale(key: str) -> tuple[R.Region, R.LocaleSpec]:
    for region in R.REGIONS:
        for spec in region.locales:
            if spec.key == key:
                return region, spec
    raise KeyError(key)


def generate(seed: int) -> list[dict]:
    """The probe set's records, in the dataset's record format."""
    records: list[dict] = []
    base_region = next(region for region in R.REGIONS if region.key == "GB")
    base_spec = base_region.locales[0]
    plain_sources = R.Sources(base_spec, NAME_SPLIT, random.Random(f"{seed}:probe:plain"))
    for template in PLAIN:
        records.append(render(template, base_region, plain_sources, NAME_SPLIT, random.Random(f"{seed}:probe:{template.id}")))
    for region in R.REGIONS:
        rng = random.Random(f"{seed}:probe:named:{region.key}")
        sources = {spec.key: R.Sources(spec, NAME_SPLIT, random.Random(f"{seed}:probe:named:{region.key}:{spec.key}")) for spec in region.locales}
        for template in NAMED:
            spec = rng.choices(region.locales, weights=[s.weight for s in region.locales])[0]
            records.append(render(template, region, sources[spec.key], NAME_SPLIT, rng))
    for key, templates in NATIVE_PROBE.items():
        region, spec = _locale(key)
        sources = R.Sources(spec, NAME_SPLIT, random.Random(f"{seed}:probe:native:{key}"))
        for template in templates:
            records.append(render(template, region, sources, NAME_SPLIT, random.Random(f"{seed}:probe:{template.id}")))
    for i, record in enumerate(records):
        record["split"] = "probe"
        record["id"] = f"probe-{i:05d}"
    return records
