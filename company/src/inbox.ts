// Comment and message inbox. Comments come in (pasted by the owner now; from the YouTube and Facebook APIs
// once they are connected), are sorted, and get a short, polite reply draft in the commenter's language.
// Rules (playbook 4 and 9): replies are factual and friendly, never argue, never political, no links or
// "go to YouTube" on TikTok, at most two sentences. Spam, insults and sensitive topics get no draft: they
// are shown to the owner. Every reply is approved (or edited) by the owner before it is sent or pasted.
// Free drafts by rules; Claude drafts only when the owner turns them on (data/inbox-settings.json).

import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";

import { ANTHROPIC_MODEL, platformTransport, requestClaudeMessage, type AnthropicTransport } from "./anthropic-text.ts";
import { budgetAllows } from "./budget.ts";
import { yenPerDollar } from "./money.ts";
import { loadRules } from "./rules.ts";
import { promptTokens, reservedMicros } from "./text-run.ts";

export type Kind = "praise" | "question" | "correction" | "other" | "spam" | "hostile" | "sensitive";
export type InboxItem = {
  id: string;
  platform: string;
  video: string;
  author: string;
  text: string;
  lang: "my" | "en";
  kind: Kind;
  receivedAt: string;
  draft: string;
  draftBy: "rules" | "claude" | "none";
  status: "new" | "approved" | "skipped" | "sent";
  final?: string;
};

type Record_ =
  | ({ type: "comment" } & Omit<InboxItem, "draft" | "draftBy" | "status" | "final">)
  | { type: "draft"; id: string; text: string; by: "rules" | "claude" | "none"; time: string }
  | { type: "decision"; id: string; status: "approved" | "skipped" | "sent"; text?: string; time: string }
  | { type: "cost"; time: string; micros: number; model: string };

export class InboxError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InboxError";
  }
}

export function inboxFile(dataDir: string): string {
  return join(dataDir, "inbox.jsonl");
}

function readRecords(dataDir: string): Record_[] {
  const file = inboxFile(dataDir);
  if (!existsSync(file)) return [];
  const out: Record_[] = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (line.trim() === "") continue;
    try {
      out.push(JSON.parse(line) as Record_);
    } catch {
      // skip a broken line
    }
  }
  return out;
}

function append(dataDir: string, record: Record_): void {
  mkdirSync(dataDir, { recursive: true });
  appendFileSync(inboxFile(dataDir), `${JSON.stringify(record)}\n`, "utf8");
}

export function inboxItems(dataDir: string): InboxItem[] {
  const map = new Map<string, InboxItem>();
  for (const r of readRecords(dataDir)) {
    if (r.type === "comment") {
      const { type: _t, ...c } = r;
      map.set(r.id, { ...c, draft: "", draftBy: "none", status: "new" });
    } else if (r.type === "draft") {
      const it = map.get(r.id);
      if (it) {
        it.draft = r.text;
        it.draftBy = r.by;
      }
    } else if (r.type === "decision") {
      const it = map.get(r.id);
      if (it) {
        it.status = r.status;
        if (r.text !== undefined) it.final = r.text;
      }
    }
  }
  return [...map.values()];
}

const MYANMAR = /[က-႟]/;
const HOSTILE = /\b(stupid|idiot|liar|trash|garbage|fake news|shut up|hate you|scam)\b|fuck|shit|ခွေး|ငတုံး|လိမ်/i;
const LINK = /(https?:\/\/|www\.|\.com\b|t\.me\/|wa\.me\/)/i;
const SPAM = /(follow (me|back)|check my (page|profile|channel)|sub4sub|free (money|followers)|dm me|crypto|bitcoin|giveaway)/i;
const QUESTION = /\?|\b(how|why|what|when|where|who|which|is it|did|does|can you)\b|လား|သလဲ|ဘာ|ဘယ်/i;
const CORRECTION = /\b(wrong|actually|incorrect|mistake|not true|error)\b|မှား/i;
const PRAISE = /\b(great|amazing|awesome|love|good|nice|thank|cool|best|wow)\b|ကောင်း|ကျေးဇူး|မိုက်/i;

export function classify(text: string, escalate: string[] = []): Kind {
  const lower = text.toLowerCase();
  if (escalate.some((w) => lower.includes(w.toLowerCase())) || /\b(war crime|genocide|junta|military regime|election)\b|စစ်ကောင်စီ|ရွေးကောက်ပွဲ/i.test(text)) return "sensitive";
  if (HOSTILE.test(text)) return "hostile";
  if (LINK.test(text) || SPAM.test(text)) return "spam";
  if (CORRECTION.test(text)) return "correction";
  if (QUESTION.test(text)) return "question";
  if (PRAISE.test(text)) return "praise";
  return "other";
}

// Polite drafts by rules (free).
export function ruleDraft(item: Pick<InboxItem, "kind" | "lang" | "author">): string {
  const my = item.lang === "my";
  switch (item.kind) {
    case "praise":
      return my ? "ကြည့်ပေးတဲ့အတွက် ကျေးဇူးအများကြီးတင်ပါတယ် 🙏" : "Thank you for watching! Glad you enjoyed it.";
    case "question":
      return my ? "မေးပေးတဲ့အတွက် ကျေးဇူးတင်ပါတယ်။ အရင်းအမြစ်တွေကို ပြန်စစ်ပြီး ဖြေပေးပါ့မယ်။" : "Great question, thank you! We'll check the sources and get back to you.";
    case "correction":
      return my ? "ထောက်ပြပေးတဲ့အတွက် ကျေးဇူးတင်ပါတယ်။ အရင်းအမြစ်တွေနဲ့ ပြန်စစ်ပါ့မယ်။" : "Thanks for pointing this out. We'll double-check it against the sources.";
    case "other":
      return my ? "ကြည့်ပေးတဲ့အတွက် ကျေးဇူးတင်ပါတယ်။" : "Thanks for watching and for your comment!";
    default:
      return ""; // spam, hostile and sensitive comments go to the owner without a draft
  }
}

export function claudeDraftsAllowed(dataDir: string): boolean {
  const file = join(dataDir, "inbox-settings.json");
  if (!existsSync(file)) return false;
  try {
    return (JSON.parse(readFileSync(file, "utf8")) as { live?: unknown }).live === true;
  } catch {
    return false;
  }
}

const SYSTEM = "You write replies for a history video channel (Battle Atlas). Reply in the commenter's language (English or Burmese), friendly and polite, at most two short sentences. Be factual; if unsure, say you will check the sources. Never argue, never discuss politics, never promise anything, no links, no hashtags, and never mention YouTube on TikTok or Facebook. Answer with the reply text only.";

// Adds pasted comments ("author: text" per line, or one comment per line) and drafts replies.
export async function addComments(input: { eventLog: string; platform: string; video: string; text: string; today: string; live?: boolean; apiKey?: string; transport?: AnthropicTransport; now?: () => Date }): Promise<InboxItem[]> {
  const dataDir = dirname(input.eventLog);
  const now = input.now ?? ((): Date => new Date());
  if (!["tiktok", "youtube", "youtube_shorts", "facebook"].includes(input.platform)) throw new InboxError("Pick a platform.");
  const escalate = (() => {
    try {
      return loadRules().escalate;
    } catch {
      return [];
    }
  })();
  const known = new Set(inboxItems(dataDir).map((i) => i.id));
  const added: InboxItem[] = [];
  for (const raw of input.text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(0, 100)) {
    const m = /^([^:：]{1,40})[:：]\s*(.+)$/.exec(raw);
    const author = (m?.[1] ?? "viewer").trim().slice(0, 40);
    const text = (m?.[2] ?? raw).trim().slice(0, 1000);
    const id = createHash("sha256").update(`${input.platform}|${input.video}|${author}|${text}`).digest("hex").slice(0, 12);
    if (known.has(id)) continue;
    known.add(id);
    const item: InboxItem = { id, platform: input.platform, video: input.video.slice(0, 60), author, text, lang: MYANMAR.test(text) ? "my" : "en", kind: classify(text, escalate), receivedAt: now().toISOString(), draft: "", draftBy: "none", status: "new" };
    append(dataDir, { type: "comment", id, platform: item.platform, video: item.video, author, text, lang: item.lang, kind: item.kind, receivedAt: item.receivedAt });
    let draft = ruleDraft(item);
    let by: InboxItem["draftBy"] = draft ? "rules" : "none";
    const canClaude = draft !== "" && input.live === true && input.apiKey !== undefined && claudeDraftsAllowed(dataDir);
    if (canClaude) {
      const user = `Platform: ${item.platform}\nVideo: ${item.video}\nComment by ${author}: ${text}`;
      const reserve = Number(reservedMicros(promptTokens(SYSTEM + user), 200));
      const gate = budgetAllows(input.eventLog, input.today, (reserve / 1e6) * yenPerDollar(input.eventLog));
      if (gate.ok) {
        try {
          const r = await requestClaudeMessage({ apiKey: input.apiKey!, maxTokens: 200, system: SYSTEM, user, transport: input.transport ?? platformTransport() });
          append(dataDir, { type: "cost", time: now().toISOString(), micros: Number(reservedMicros(r.inputTokens, r.outputTokens)), model: ANTHROPIC_MODEL });
          const reply = r.text.trim().replace(/https?:\/\/\S+/g, "").slice(0, 400);
          if (reply) {
            draft = reply;
            by = "claude";
          }
        } catch {
          // keep the rules draft
        }
      }
    }
    if (draft) append(dataDir, { type: "draft", id, text: draft, by, time: now().toISOString() });
    added.push({ ...item, draft, draftBy: by });
  }
  return added;
}

export function decideReply(dataDir: string, id: string, action: "approve" | "skip", text: string, now = new Date()): InboxItem {
  const item = inboxItems(dataDir).find((i) => i.id === id);
  if (item === undefined) throw new InboxError("That comment was not found.");
  if (item.status !== "new") throw new InboxError("That comment was already handled.");
  const reply = text.replace(/\r/g, "").trim().slice(0, 500);
  if (action === "approve") {
    if (reply.length === 0) throw new InboxError("Write the reply first.");
    if (item.platform === "tiktok" && /youtube|youtu\.be|https?:\/\//i.test(reply)) throw new InboxError("TikTok replies must not point to YouTube or links (playbook).");
  }
  append(dataDir, { type: "decision", id, status: action === "approve" ? "approved" : "skipped", ...(action === "approve" ? { text: reply } : {}), time: now.toISOString() });
  return inboxItems(dataDir).find((i) => i.id === id)!;
}
