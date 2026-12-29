// ClauseHound agent layer — conversation, memory, watcher, credit meter.
// Display name is one config line; internal ids (Sprite, Box pack filename)
// stay "paper-trail" so renaming never breaks the Box loop.
export const AGENT = {
  name: process.env.AGENT_NAME || 'ClauseHound',
  tagline: 'The agent that sniffs out the clauses that cost you money — so deadlines never ambush you.',
  // Per-request economics (Fred's model): cheap enough to ask casually.
  prices: { scan: 0.05, ask: 0.05, actionPack: 0.25 },
  // Integrity: nobody deposited anything. Balance starts at $0.00 and
  // every visitor gets a clearly-labelled free trial of requests.
  freeTrialRequests: 20,
};

const money = n => '$' + n.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
const amt = i => i.amount ? parseFloat(i.amount.replace(/[^0-9.]/g, '')) || 0 : 0;
export const humanDate = i => {
  const d = new Date(i.date + 'T12:00:00Z')
    .toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  const rel = i.daysUntil < 0 ? `${-i.daysUntil} day${i.daysUntil === -1 ? '' : 's'} ago`
    : i.daysUntil === 0 ? 'today' : i.daysUntil === 1 ? 'tomorrow'
    : `in ${i.daysUntil} days`;
  return `${rel} · ${d}`;
};
const name = i => i.title || i.label;
const cite = i => `• ${name(i)} — ${humanDate(i)}${i.amount ? ' · ' + i.amount : ''}`;

// One money definition everywhere (hero, briefing, cards, totals):
// outgoing charges actually landing in the window — payments + renewals.
// Cancel-by amounts are the SAME money as the charge they avoid (never
// added again), and incoming money (client payment, tranche) is not risk.
const INCOMING = /client payment|tranche|received|refund (of|to)|reimburs|paid to (me|you)|payment to (me|you)|due to (me|you)|owed to (me|you)|receivable|incoming|grant.*released|to be released/i;
export const isIncoming = i => INCOMING.test(`${name(i)} ${i.evidence}`);
export const incomingAmt = i => isIncoming(i) ? amt(i) : 0;
export const chargeAmt = i =>
  (i.kind === 'payment' || i.kind === 'renewal') && !isIncoming(i) ? amt(i) : 0;
export const moneyAtRisk = (items, days = 30) =>
  items.filter(i => i.daysUntil >= 0 && i.daysUntil <= days)
    .reduce((sum, i) => sum + chargeAmt(i), 0);

export function briefing(timeline) {
  const items = timeline.items;
  const overdue = items.filter(i => i.daysUntil < 0);
  const next7 = items.filter(i => i.daysUntil >= 0 && i.daysUntil <= 7);
  const cancelSoon = items.filter(i => i.kind === 'cancel-by' && i.daysUntil >= 0 && i.daysUntil <= 30);
  const atRisk = moneyAtRisk(items, 30);
  const short = i => `${name(i)} (${humanDate(i)}${chargeAmt(i) ? ', ' + i.amount : ''})`;
  const lines = [];
  if (overdue.length) lines.push(`• Overdue: ${overdue.slice(0, 2).map(short).join('; ')}`);
  if (next7.length) lines.push(`• Next 7 days: ${next7.slice(0, 2).map(short).join('; ')}`);
  if (cancelSoon.length) lines.push(`• Cancel by: ${cancelSoon.slice(0, 2).map(short).join('; ')}`);
  lines.push(`• At risk in 30 days: ${money(atRisk)}`);
  return { overdue: overdue.length, next7: next7.length,
    next30: items.filter(i => i.daysUntil >= 0 && i.daysUntil <= 30).length,
    amountNext30Usd: +atRisk.toFixed(2), cancelWindows30: cancelSoon.length,
    summary: lines.slice(0, 5).join('\n') };
}

// Paraphrase-first intents, ordered: incoming before outgoing/total so
// "how much am I owed / expecting" never lands in money-due, and
// "how much do I owe" never lands in incoming.
const INCOMING_Q = /\b(expecting|expected|incoming|receivable|receivables|owed to me|owe me|owes me|who pays me|pays me|pay me|paid to me|due to me|coming in|money in|get paid|getting paid|receive|receiving|inbound|inflow)\b/i;
const OUTGOING_Q = /\b(money out|outgoing|pay out|payouts? i|do i owe|i owe|have to pay|need to pay|must pay|charges? (coming|due)|bills? due)\b/i;
const INTENTS = [
  { re: INCOMING_Q, incoming: true, lead: 'Money coming to you:' },
  { re: /brief|summary|summarise|summarize|status|watching|catch me up|what'?s happening|overview|update me|fill me in|rundown/i, brief: true, lead: 'Briefing:' },
  { re: /renew|auto.?renew|subscription.*(continue|roll)/i, kinds: ['renewal'], lead: 'Renewals I can see:' },
  { re: /cancel|opt.?out|terminate|notice|get out of|stop .*renew|end (the|my) (plan|subscription|contract)/i, kinds: ['cancel-by'], lead: 'Cancel / opt-out windows:' },
  { re: /overdue|past due|already due|late|missed|miss anything|behind on/i, filter: i => i.daysUntil < 0, lead: 'Overdue right now:' },
  { re: OUTGOING_Q, outgoing: true, lead: 'Money going out:' },
  { re: /total|how much|sum/i, total: true, lead: 'Totals:' },
  { re: /due|pay|owe|invoice|bill|charge|cost/i, kinds: ['payment', 'renewal'], lead: 'Money coming due:' },
  { re: /when|what'?s next|next (deadline|thing|payment|charge)|soonest|coming up|upcoming/i,
    filter: i => i.daysUntil >= 0, lead: 'Coming up next:' },
  { re: /deadline|submit|expir|respond|reply/i, kinds: ['deadline', 'promise'], lead: 'Deadlines & promises:' },
  { re: /promise|follow.?up|waiting/i, kinds: ['promise'], lead: 'Promises / follow-ups:' },
  { re: /urgent|first|priority|attention|worst/i, filter: (i, t) => t.needsYou.includes(i), lead: 'What needs you first:' },
  { re: /january|february|march|april|may|june|july|august|september|october|november|december/i,
    month: true, lead: 'In that month:' },
];
const MONTH_IDX = { january:0, february:1, march:2, april:3, may:4, june:5, july:6,
  august:7, september:8, october:9, november:10, december:11 };

export function answerAgent(docs, timeline, q, history = []) {
  const query = String(q || '').trim();
  const topUrgent = timeline.needsYou[0] || timeline.items.find(i => i.daysUntil >= 0);
  const urgentLine = topUrgent
    ? `\nClosest thing needing you: ${name(topUrgent)} — ${humanDate(topUrgent)}${topUrgent.amount ? ', ' + topUrgent.amount : ''}.`
    : '';
  if (!query) return { answer: `Ask me anything about the ${docs.length} documents I'm watching — renewals, cancel windows, what's due, what's overdue.${urgentLine}`, matches: topUrgent ? [topUrgent] : [], suggestions: SUGGESTIONS };
  if (/^(hi|hii+|hello|hey+|yo|hiya|good\s+(morning|afternoon|evening)|howdy|sup)\b/i.test(query)) {
    return { answer: `Hi — I'm ClauseHound. I watch documents for deadlines and charges.${urgentLine}`,
      matches: topUrgent ? [topUrgent] : [], suggestions: SUGGESTIONS };
  }
  if (/^(thanks|thank you|thx|nice|great|cool|awesome|perfect)\b/i.test(query)) {
    return { answer: `Any time. I'll keep watching.${urgentLine}`, matches: topUrgent ? [topUrgent] : [], suggestions: SUGGESTIONS };
  }
  if (/\b(help|what can you do|who are you|what are you|how do you work|how does this work)\b/i.test(query)) {
    return { answer: `Drop a document and I'll pull out its deadlines, cancel windows and amounts. Try “brief me”.${urgentLine}`,
      matches: topUrgent ? [topUrgent] : [], suggestions: SUGGESTIONS };
  }
  // Follow-up context: "how about…", "and…", "what about that?" inherit
  // the previous question's topic when they carry no intent of their own.
  let intent = INTENTS.find(x => x.re.test(query));
  if (!intent && /^(how about|what about|and\b|also\b|that\b|those\b)/i.test(query) && history.length) {
    const prev = [...history].reverse().map(h => h.q || '').find(Boolean) || '';
    intent = INTENTS.find(x => x.re.test(prev));
  }
  let matches = [];
  if (intent?.incoming) {
    const inc = timeline.items.filter(i => incomingAmt(i) > 0)
      .sort((a, b) => a.daysUntil - b.daysUntil);
    if (!inc.length) return { answer: `No incoming money in your documents that I can see — nothing owed to you, no payments expected.\n${briefing(timeline).summary}`,
      matches: timeline.needsYou.slice(0, 3), suggestions: SUGGESTIONS };
    const totalIn = inc.reduce((s, i) => s + incomingAmt(i), 0);
    return { answer: `Money coming to you: ${money(totalIn)} expected.\n` +
      inc.slice(0, 4).map(cite).join('\n') +
      `\n(That's incoming — separate from the ${money(moneyAtRisk(timeline.items, 30))} going out in 30 days.)`,
      matches: inc.slice(0, 4), suggestions: SUGGESTIONS };
  }
  if (intent?.outgoing) {
    const charges = timeline.items.filter(i => i.daysUntil >= 0 && chargeAmt(i) > 0);
    const total = charges.reduce((s, i) => s + chargeAmt(i), 0);
    return { answer: `Money going out: ${money(moneyAtRisk(timeline.items, 30))} at risk in 30 days · ${money(total)} all upcoming charges.\n` +
      charges.slice(0, 3).map(cite).join('\n'),
      matches: charges.slice(0, 3), suggestions: SUGGESTIONS };
  }
  if (intent?.brief) {
    return { answer: briefing(timeline).summary, matches: timeline.needsYou.slice(0, 5),
      suggestions: ['What renews in January?', 'What can I still cancel?', 'How much is due in total?'] };
  }
  if (intent?.total) {
    const charges = timeline.items.filter(i => i.daysUntil >= 0 && chargeAmt(i) > 0);
    const total = charges.reduce((s, i) => s + chargeAmt(i), 0);
    const inc = timeline.items.filter(i => incomingAmt(i) > 0);
    const totalIn = inc.reduce((s, i) => s + incomingAmt(i), 0);
    return { answer: `• At risk in 30 days: ${money(moneyAtRisk(timeline.items, 30))}\n• All upcoming charges: ${money(total)}` +
      (totalIn ? `\n• Expected in: ${money(totalIn)}` : '') + `\n` +
      charges.slice(0, 3).map(cite).join('\n'),
      matches: charges.slice(0, 3), suggestions: SUGGESTIONS };
  }
  const monthName = query.toLowerCase().match(/january|february|march|april|may|june|july|august|september|october|november|december/)?.[0];
  if (intent?.kinds) {
    matches = timeline.items.filter(i => intent.kinds.includes(i.kind) &&
      !(intent.kinds.includes('payment') && isIncoming(i)));
  } else if (intent?.filter) {
    matches = timeline.items.filter(i => intent.filter(i, timeline));
  }
  if (intent && !monthName && (intent.kinds || intent.filter) && !matches.length) {
    const what = /overdue|past due|late|missed|behind/i.test(query) ? 'Nothing overdue'
      : /cancel|opt/i.test(query) ? 'No cancel windows'
      : /renew/i.test(query) ? 'No renewals' : 'Nothing there';
    return { answer: `${what} in your documents right now.\n${briefing(timeline).summary}`,
      matches: timeline.needsYou.slice(0, 3), suggestions: SUGGESTIONS };
  }
  if (monthName) { // "renews in January" = renewal intent AND January
    const m = MONTH_IDX[monthName];
    const inMonth = (matches.length ? matches : timeline.items).filter(i => +i.date.slice(5, 7) - 1 === m);
    matches = inMonth;
    if (!matches.length) return { answer: `Nothing lands in ${monthName[0].toUpperCase() + monthName.slice(1)} that I can see — here's what's nearest instead:\n` +
      timeline.items.filter(i => i.daysUntil >= 0).slice(0, 2).map(cite).join('\n'),
      matches: timeline.items.slice(0, 3), suggestions: SUGGESTIONS };
  }
  // Keyword narrowing on top of intent (vendor names etc.), with history
  // context so follow-ups like "and the cancel date for that?" still land.
  const stop = new Set(['what','when','does','that','this','with','from','have','will','about','there','which','please','tell','show','list','give','much','many','next','soon','still','before','after','into','your','mine','the','and','for','are','can','how','who','why','any','all','get','got','its','it','is','in','on','of','to','me','my','do','an','a','i']);
  const words = (query + ' ' + (history.at(-1)?.q || '')).toLowerCase()
    .replace(/[^a-z0-9 ]/g, '').split(/\s+/).filter(w => w.length > 2 && !stop.has(w) &&
      !/renew|cancel|due|pay|overdue|deadline|urgent|total|january|february|march|april|june|july|august|september|october|november|december/.test(w));
  if (words.length) {
    const scored = (matches.length ? matches : timeline.items)
      .map(i => ({ i, s: words.filter(w => (i.evidence + ' ' + i.label + ' ' + i.source).toLowerCase().includes(w)).length }))
      .filter(x => x.s > 0).sort((a, b) => b.s - a.s);
    if (scored.length) matches = scored.map(x => x.i);
    else if (!intent) matches = [];
  }
  if (!matches.length) {
    // Never a bare dead-end: say what we can't pin down, then brief.
    const near = timeline.needsYou.slice(0, 3);
    return { answer: `I couldn't pin that to a line in your documents, so I won't guess — briefing:\n${briefing(timeline).summary}\nAsk me about renewals, cancel windows, money in or money out.`,
      matches: near, suggestions: SUGGESTIONS };
  }
  const top = matches.slice(0, 4);
  return { answer: `${intent?.lead || 'From your archive:'}\n` + top.map(cite).join('\n') +
      (matches.length > 4 ? `\n…and ${matches.length - 4} more below.` : ''),
    matches: top, suggestions: SUGGESTIONS };
}
export const SUGGESTIONS = ['Brief me', "What's overdue?", 'What renews in January?',
  'What can I still cancel?', 'How much is due in total?'];

// Watcher memory: which obligations have been seen, so new/urgent ones can
// be flagged proactively instead of rediscovered every scan.
export function diffMemory(prev, timeline) {
  const key = i => `${i.kind}|${i.date}|${i.source}|${i.evidence}`;
  const seen = new Set(prev?.seen || []);
  const fresh = timeline.items.filter(i => !seen.has(key(i)));
  const escalated = timeline.items.filter(i => seen.has(key(i)) && i.urgency === 'urgent');
  return { fresh, escalated,
    memory: { seen: timeline.items.map(key), lastScanAt: new Date().toISOString(),
      documents: timeline.documents, obligations: timeline.items.length } };
}

// Per-visitor meter. Balance is real money only — starts $0.00, never
// seeded. Free trial requests are counted separately and labelled free.
export class Meter {
  constructor({ balanceUsd = 0, freeLeft = AGENT.freeTrialRequests, spent = {} } = {}) {
    this.balanceUsd = balanceUsd; this.freeLeft = freeLeft; this.spent = spent;
  }
  units(kind) { return Math.round((AGENT.prices[kind] ?? 0.05) / AGENT.prices.ask); }
  canAfford(kind) {
    return this.freeLeft >= this.units(kind) || this.balanceUsd >= (AGENT.prices[kind] ?? 0.05);
  }
  charge(kind) {
    const price = AGENT.prices[kind] ?? 0.05;
    const units = this.units(kind);
    if (this.freeLeft >= units) {
      this.freeLeft -= units;
      this.spent[kind] = (this.spent[kind] || 0) + 1;
      return { kind, chargedUsd: 0, freeUsed: units, ...this.state() };
    }
    if (this.balanceUsd >= price) {
      this.balanceUsd = +(this.balanceUsd - price).toFixed(2);
      this.spent[kind] = (this.spent[kind] || 0) + 1;
      return { kind, chargedUsd: price, freeUsed: 0, ...this.state() };
    }
    return { kind, chargedUsd: 0, freeUsed: 0, blocked: true, ...this.state() };
  }
  state() {
    return { pricesUsd: AGENT.prices, balanceUsd: this.balanceUsd,
      freeTrialTotal: AGENT.freeTrialRequests, freeRequestsLeft: this.freeLeft,
      requestsLeft: this.freeLeft + Math.floor(this.balanceUsd / AGENT.prices.ask),
      spent: this.spent,
      note: `Balance $0.00 until you add funds. ${AGENT.freeTrialRequests} free trial requests included; then $0.05/request, $0.25/action pack.` };
  }
  toJSON() { return { balanceUsd: this.balanceUsd, freeLeft: this.freeLeft, spent: this.spent }; }
}
