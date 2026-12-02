// Plans the channels run on (D-075): Claude, ElevenLabs, Higgsfield and any other subscription. Each plan is
// kept as an append-only history (data/subscriptions.jsonl): started, changed (a new tier or price from a
// date), stopped, and each renewal the owner confirmed. From it the software knows every charge on its own:
// a monthly plan is charged on the same day each month (the last day for short months) at the price in force
// that day, until it is stopped. One-off purchases (credit top-ups) stay in money.jsonl as expenses.
// Amounts are kept in the currency charged (yen on the card when known); totals use the owner's rate.

import { appendFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

import { readJsonLines } from "./jsonl.ts";

export type Currency = "JPY" | "USD";
export type Cycle = "monthly" | "yearly";

type Start = { type: "start"; id: string; provider: string; plan: string; amount: number; currency: Currency; cycle: Cycle; date: string; note?: string };
type Change = { type: "change"; id: string; plan: string; amount: number; currency: Currency; date: string; note?: string };
type Stop = { type: "stop"; id: string; date: string; note?: string };
type Confirm = { type: "confirm"; id: string; renewal: string; time: string };
export type SubscriptionEvent = Start | Change | Stop | Confirm;

export type Subscription = {
  id: string;
  provider: string;
  plan: string;
  amount: number;
  currency: Currency;
  cycle: Cycle;
  started: string;
  stopped?: string;
  history: { date: string; plan: string; amount: number; currency: Currency }[];
  confirmed: string[];
};

export type Charge = { id: string; provider: string; plan: string; date: string; amount: number; currency: Currency };

export class SubscriptionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SubscriptionError";
  }
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const ID = /^[a-z0-9][a-z0-9-]{0,40}$/;

export function subscriptionsFile(eventLog: string): string {
  return join(dirname(eventLog), "subscriptions.jsonl");
}

function validDate(d: unknown): d is string {
  return typeof d === "string" && DATE.test(d) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`));
}

function text(v: unknown, name: string, max = 60): string {
  if (typeof v !== "string" || v.trim() === "" || v.length > max || /[\u0000-\u001f<>]/.test(v)) throw new SubscriptionError(`${name} must be text up to ${max} characters`);
  return v.trim();
}

function money(v: unknown, currency: unknown): { amount: number; currency: Currency } {
  if (currency !== "JPY" && currency !== "USD") throw new SubscriptionError("currency must be JPY or USD");
  const amount = typeof v === "string" ? Number(v) : v;
  if (typeof amount !== "number" || !Number.isFinite(amount) || amount <= 0 || amount > 10_000_000) throw new SubscriptionError("amount must be a positive number");
  return { amount: currency === "JPY" ? Math.round(amount) : Math.round(amount * 100) / 100, currency };
}

export function readSubscriptionEvents(eventLog: string): SubscriptionEvent[] {
  return readJsonLines<SubscriptionEvent>(subscriptionsFile(eventLog));
}

export function subscriptions(eventLog: string): Subscription[] {
  const subs = new Map<string, Subscription>();
  for (const e of readSubscriptionEvents(eventLog)) {
    if (e.type === "start") {
      subs.set(e.id, { id: e.id, provider: e.provider, plan: e.plan, amount: e.amount, currency: e.currency, cycle: e.cycle, started: e.date, history: [{ date: e.date, plan: e.plan, amount: e.amount, currency: e.currency }], confirmed: [] });
      continue;
    }
    const s = subs.get(e.id);
    if (s === undefined) continue;
    if (e.type === "change") {
      s.history.push({ date: e.date, plan: e.plan, amount: e.amount, currency: e.currency });
      s.history.sort((a, b) => a.date.localeCompare(b.date));
      const last = s.history[s.history.length - 1]!;
      s.plan = last.plan;
      s.amount = last.amount;
      s.currency = last.currency;
    } else if (e.type === "stop") s.stopped = e.date;
    else if (e.type === "confirm") s.confirmed.push(e.renewal);
  }
  return [...subs.values()];
}

function append(eventLog: string, event: SubscriptionEvent): void {
  mkdirSync(dirname(subscriptionsFile(eventLog)), { recursive: true });
  appendFileSync(subscriptionsFile(eventLog), `${JSON.stringify(event)}\n`, "utf8");
}

export function startSubscription(eventLog: string, input: Record<string, unknown>): Subscription {
  const provider = text(input.provider, "provider", 40);
  const plan = text(input.plan, "plan", 40);
  const { amount, currency } = money(input.amount, input.currency);
  if (input.cycle !== "monthly" && input.cycle !== "yearly") throw new SubscriptionError("cycle must be monthly or yearly");
  if (!validDate(input.date)) throw new SubscriptionError("date must be like 2026-11-28");
  const base = `${provider}`.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 30) || "plan";
  const taken = new Set(subscriptions(eventLog).map((s) => s.id));
  let id = base;
  for (let n = 2; taken.has(id); n += 1) id = `${base}-${n}`;
  if (!ID.test(id)) throw new SubscriptionError("bad provider name");
  const note = typeof input.note === "string" ? input.note.slice(0, 120) : undefined;
  append(eventLog, { type: "start", id, provider, plan, amount, currency, cycle: input.cycle, date: input.date, ...(note ? { note } : {}) });
  return subscriptions(eventLog).find((s) => s.id === id)!;
}

function existing(eventLog: string, id: unknown): Subscription {
  const s = typeof id === "string" ? subscriptions(eventLog).find((x) => x.id === id) : undefined;
  if (s === undefined) throw new SubscriptionError("That plan was not found.");
  return s;
}

export function changeSubscription(eventLog: string, input: Record<string, unknown>): Subscription {
  const s = existing(eventLog, input.id);
  if (s.stopped !== undefined) throw new SubscriptionError("That plan is stopped; start it again as a new plan.");
  const plan = text(input.plan ?? s.plan, "plan", 40);
  const { amount, currency } = money(input.amount, input.currency ?? s.currency);
  if (!validDate(input.date) || input.date < s.started) throw new SubscriptionError("date must be on or after the plan started");
  append(eventLog, { type: "change", id: s.id, plan, amount, currency, date: input.date });
  return existing(eventLog, s.id);
}

export function stopSubscription(eventLog: string, input: Record<string, unknown>): Subscription {
  const s = existing(eventLog, input.id);
  if (s.stopped !== undefined) throw new SubscriptionError("That plan is already stopped.");
  if (!validDate(input.date) || input.date < s.started) throw new SubscriptionError("date must be on or after the plan started");
  append(eventLog, { type: "stop", id: s.id, date: input.date });
  return existing(eventLog, s.id);
}

export function confirmRenewal(eventLog: string, id: string, renewal: string, now = new Date()): void {
  existing(eventLog, id);
  if (!validDate(renewal)) throw new SubscriptionError("bad date");
  append(eventLog, { type: "confirm", id, renewal, time: now.toISOString() });
}

// The renewal date in a month: the start day, or the month's last day when the month is shorter.
function dayIn(year: number, month: number, day: number): string {
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month, Math.min(day, last))).toISOString().slice(0, 10);
}

// Every charge of a plan from its start up to and including `until` (a Japan date).
export function chargesOf(s: Subscription, until: string): Charge[] {
  const out: Charge[] = [];
  const [y, m, d] = s.started.split("-").map(Number) as [number, number, number];
  const step = s.cycle === "yearly" ? 12 : 1;
  for (let k = 0; k < 600; k += step) {
    const date = dayIn(y + Math.floor((m - 1 + k) / 12), (m - 1 + k) % 12, d);
    if (date > until) break;
    if (s.stopped !== undefined && date >= s.stopped && k > 0) break;
    const price = [...s.history].reverse().find((h) => h.date <= date) ?? s.history[0]!;
    out.push({ id: s.id, provider: s.provider, plan: price.plan, date, amount: price.amount, currency: price.currency });
  }
  return out;
}

export function nextRenewal(s: Subscription, today: string): string | undefined {
  if (s.stopped !== undefined) return undefined;
  const far = `${Number(today.slice(0, 4)) + 2}${today.slice(4)}`;
  const [y, m, d] = s.started.split("-").map(Number) as [number, number, number];
  const step = s.cycle === "yearly" ? 12 : 1;
  for (let k = step; k < 600; k += step) {
    const date = dayIn(y + Math.floor((m - 1 + k) / 12), (m - 1 + k) % 12, d);
    if (date > today) return date <= far ? date : undefined;
  }
  return undefined;
}

export function allCharges(eventLog: string, until: string): Charge[] {
  return subscriptions(eventLog).flatMap((s) => chargesOf(s, until)).sort((a, b) => a.date.localeCompare(b.date));
}
