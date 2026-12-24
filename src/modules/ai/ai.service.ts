import { ObjectId, type Document } from 'mongodb';
import { db } from '../../config/db.ts';
import { ServiceError } from '../../lib/admin-helpers.ts';
import { hiddenSellerIds } from '../../lib/seller-visibility.ts';
import {
  approvedListingFilter,
  buildSystemPrompt,
  getMyOrdersParameters,
  myOrdersFilter,
} from './ai.logic.ts';

const listings = () => db.collection('listing');
const orders = () => db.collection('order');
const users = () => db.collection('user');

export type ChatTurn = { role: 'user' | 'assistant'; content: string };
type Part = Record<string, unknown> & {
  text?: string;
  functionCall?: { name: string; args?: Record<string, unknown> };
};
type Content = { role: 'user' | 'model'; parts: Part[] };
type ChatUser = { id: string; role: string } | null;

/* -------------------------------- helpers -------------------------------- */

const escapeRx = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const num = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
};
const text = (v: unknown, fallback = '') => (typeof v === 'string' && v.trim() ? v.trim() : fallback);

const SORTS: Record<string, Document> = {
  newest: { createdAt: -1 },
  'price-asc': { price: 1 },
  'price-desc': { price: -1 },
  views: { views: -1 },
};

async function sellerNames(docs: Document[]) {
  const ids = [...new Set(docs.map((d) => String(d.sellerId ?? '')).filter((id) => ObjectId.isValid(id)))];
  if (!ids.length) return new Map<string, { name: string; verified: boolean }>();

  const rows = await users()
    .find(
      { _id: { $in: ids.map((id) => new ObjectId(id)) } },
      { projection: { name: 1, businessName: 1, sellerStatus: 1 } },
    )
    .toArray();

  return new Map(
    rows.map((u) => [
      String(u._id),
      { name: text(u.businessName, text(u.name, 'Seller')), verified: u.sellerStatus === 'approved' },
    ]),
  );
}

function toCard(d: Document, sellers: Map<string, { name: string; verified: boolean }>) {
  const images = Array.isArray(d.images) ? d.images : [];
  const seller = sellers.get(String(d.sellerId ?? ''));
  return {
    id: String(d._id),
    title: text(d.title, 'Untitled listing'),
    price: Number(d.price ?? 0) || 0,
    currency: 'BDT',
    category: text(d.categoryName),
    condition: text(d.condition, 'used'),
    location: text(d.location),
    image: images.find((v): v is string => typeof v === 'string') ?? null,
    seller: seller?.name ?? 'Seller',
    sellerVerified: seller?.verified ?? false,
    views: Number(d.views ?? 0) || 0,
    summary: text(d.description).slice(0, 220),
  };
}

/* --------------------------------- tools --------------------------------- */

async function searchListings(args: Record<string, unknown>) {
  const limit = Math.min(Math.max(Number(args.limit) || 5, 1), 6);
  const sort = SORTS[str(args.sort)] ?? SORTS.newest;

  const words = str(args.query)
    .toLowerCase()
    .split(/\s+/)
    .map((w) => (w.length > 3 && w.endsWith('s') ? w.slice(0, -1) : w))
    .filter((w) => w.length >= 2)
    .slice(0, 6);

  const hidden = await hiddenSellerIds();
  const base: Document[] = [approvedListingFilter(hidden)];

  const category = str(args.category);
  if (category) base.push({ categoryName: new RegExp(escapeRx(category), 'i') });

  const condition = str(args.condition);
  if (['new', 'like-new', 'used', 'refurbished'].includes(condition)) base.push({ condition });

  const location = str(args.location);
  if (location) base.push({ location: new RegExp(escapeRx(location), 'i') });

  const min = num(args.minPrice);
  const max = num(args.maxPrice);
  if (min !== null || max !== null) {
    base.push({ price: { ...(min !== null && { $gte: min }), ...(max !== null && { $lte: max }) } });
  }

  const wordClause = (w: string): Document => {
    const rx = new RegExp(escapeRx(w), 'i');
    return { $or: [{ title: rx }, { description: rx }, { categoryName: rx }, { location: rx }] };
  };
  const run = (mode: '$and' | '$or') =>
    listings()
      .find({ $and: [...base, ...(words.length ? [{ [mode]: words.map(wordClause) }] : [])] })
      .sort(sort)
      .limit(limit)
      .toArray();

  let docs = await run('$and');
  if (!docs.length && words.length > 1) docs = await run('$or'); // loosen when strict match is empty

  const sellers = await sellerNames(docs);
  return { count: docs.length, listings: docs.map((d) => toCard(d, sellers)) };
}

async function getListing(args: Record<string, unknown>) {
  const id = str(args.id);
  if (!ObjectId.isValid(id)) return { error: 'invalid_listing_id' };

  const hidden = await hiddenSellerIds();
  const doc = await listings().findOne({
    _id: new ObjectId(id),
    ...approvedListingFilter(hidden),
  });
  if (!doc) return { error: 'listing_not_found_or_unavailable' };

  const sellers = await sellerNames([doc]);
  return { listing: { ...toCard(doc, sellers), description: text(doc.description).slice(0, 1500) } };
}

async function getMyOrders(user: ChatUser, args: Record<string, unknown>) {
  if (!user) return { error: 'not_signed_in' };
  if (user.role === 'admin') return { error: 'admin_accounts_have_no_orders' };

  const docs = await orders()
    .find(myOrdersFilter(user.id, args))
    .sort({ createdAt: -1, _id: -1 })
    .limit(8)
    .toArray();

  return {
    count: docs.length,
    orders: docs.map((o) => ({
      orderCode: `ORD-${String(o._id).slice(-8).toUpperCase()}`,
      item: text(o.title, 'Order'),
      total: Number(o.total ?? 0) || 0,
      currency: 'BDT',
      status: text(o.status, 'pending'),
      paymentStatus: text(o.paymentStatus, 'unpaid'),
      orderedAt: o.createdAt instanceof Date ? o.createdAt.toISOString() : null,
      deliveredAt: o.deliveredAt instanceof Date ? o.deliveredAt.toISOString() : null,
    })),
  };
}

const TOOLS = [
  {
    functionDeclarations: [
      {
        name: 'search_listings',
        description:
          'Search approved Bechedaw marketplace listings. Always call this before recommending or mentioning any product.',
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string', description: 'Short product keywords, e.g. "iphone" or "study desk". No budget words.' },
            category: { type: 'string', description: 'Category name, e.g. "Phones", "Furniture"' },
            minPrice: { type: 'number', description: 'Minimum price in BDT' },
            maxPrice: { type: 'number', description: 'Maximum price in BDT' },
            condition: { type: 'string', enum: ['new', 'like-new', 'used', 'refurbished'] },
            location: { type: 'string', description: 'City or district' },
            sort: { type: 'string', enum: ['newest', 'price-asc', 'price-desc', 'views'] },
            limit: { type: 'number', description: 'Number of results, 1-6' },
          },
        },
      },
      {
        name: 'get_listing',
        description: 'Get the full details of one approved listing by its id (from a previous search).',
        parameters: {
          type: 'object',
          properties: { id: { type: 'string' } },
          required: ['id'],
        },
      },
      {
        name: 'get_my_orders',
        description:
          "Get the signed-in buyer's recent orders. Order status and payment status are separate filters. Only works when the user is signed in.",
        parameters: getMyOrdersParameters(),
      },
    ],
  },
];

/* ------------------------------- the prompt ------------------------------- */

function systemPrompt(user: ChatUser) {
  return buildSystemPrompt(user);
}

/* -------------------------------- gemini --------------------------------- */

async function callGemini(contents: Content[], user: ChatUser) {
  const key = process.env.GEMINI_API_KEY;
  if (!key) {
    console.error('[ai] GEMINI_API_KEY is not set');
    throw new ServiceError('The assistant is not configured yet.', 503);
  }
const model = process.env.GEMINI_MODEL ?? 'gemini-3.5-flash-lite';

  let res: Response;
  try {
    res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      signal: AbortSignal.timeout(25_000),
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt(user) }] },
        contents,
        tools: TOOLS,
        generationConfig: { temperature: 0.3, maxOutputTokens: 2048 },
      }),
    });
  } catch (e) {
    console.error('[ai] gemini request failed:', e);
    throw new ServiceError('The assistant took too long to respond. Please try again.', 504);
  }

    if (!res.ok) {
    const body = await res.text().catch(() => '');
    console.error('[ai] gemini error:', res.status, body);
    throw new ServiceError(
      res.status === 429
        ? 'The assistant is busy right now. Please try again in a moment.'
        : process.env.NODE_ENV !== 'production'
          ? `Gemini error ${res.status}: ${body.slice(0, 200)}`
          : 'The assistant is temporarily unavailable.',
      res.status === 429 ? 429 : 502,
    );
  }
  return (await res.json()) as {
    candidates?: { content?: Content }[];
    promptFeedback?: { blockReason?: string };
  };
}

const FALLBACK =
  "Sorry, I couldn't put together an answer for that. Could you rephrase it, or contact support@bechedaw.com?";

export async function chat(messages: ChatTurn[], user: ChatUser) {
  const contents: Content[] = messages.map((m) => ({
    role: m.role === 'assistant' ? 'model' : 'user',
    parts: [{ text: m.content }],
  }));

  let found: ReturnType<typeof toCard>[] = [];

  for (let round = 0; round < 4; round++) {
    const data = await callGemini(contents, user);
    const content = data.candidates?.[0]?.content;
    const parts = content?.parts ?? [];
    const calls = parts.filter((p) => p.functionCall);

    if (!calls.length) {
      const reply = parts.map((p) => p.text ?? '').join('').trim();
      return { reply: reply || FALLBACK, listings: found.slice(0, 4) };
    }

    contents.push(content as Content); // keep the model turn exactly as returned

    const responses: Part[] = [];
    for (const { functionCall } of calls) {
      const name = functionCall!.name;
      const args = functionCall!.args ?? {};
      let result: unknown;

      try {
        if (name === 'search_listings') {
          const out = await searchListings(args);
          found = out.listings; // the latest search drives the cards
          result = out;
        } else if (name === 'get_listing') {
          result = await getListing(args);
        } else if (name === 'get_my_orders') {
          result = await getMyOrders(user, args);
        } else {
          result = { error: 'unknown_tool' };
        }
      } catch (e) {
        console.error('[ai] tool failed:', name, e);
        result = { error: 'lookup_failed' };
      }

      responses.push({ functionResponse: { name, response: { result } } });
    }
    contents.push({ role: 'user', parts: responses });
  }

  return { reply: FALLBACK, listings: found.slice(0, 4) };
}