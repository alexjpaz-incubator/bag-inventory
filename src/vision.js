// Pattern matching and naming with Workers AI.
import { Buffer } from 'node:buffer';

const EMBED_MODEL = '@cf/google/embeddinggemma-2';
const VISION_MODEL = '@cf/google/gemma-4-26b-a4b-it';

const DESCRIBE_PROMPT = `Describe the thing in these photos for a home inventory. All photos show the same thing. Ignore the background.
Reply with JSON only: {"kind": "bag", "item" or "none", "name": "...", "pattern": "...", "tags": ["..."]}
kind: "bag" for anything made to carry or hold other things: a bag, tote, pouch, backpack, suitcase, case, bin, box or basket. "item" for any other object. "none" when nothing can be made out in any photo: too blurry, too dark or too close. Then leave the rest empty.
name: 2 to 5 words: main colors, then the print or material, then what it is, e.g. "Teal paisley tote", "Black headlamp".
pattern: one short sentence describing its colors and look.
tags: 3 to 6 short lowercase tags someone would search for: motifs with their color ("pink flowers", "green leaves"), background color ("black background"), print style ("paisley", "plaid"), and what it is ("tote", "flashlight").`;

const SAME_BAG_PROMPT = `Do both photos show the same physical object? It must have the same print (same motifs, same colors) and be the same kind and shape of thing. The angle, lighting, crop and background may differ, and a photo may show only part of it. Many bags look alike, so compare the motifs closely.
Reply with JSON only: {"reason": "<one short sentence>", "same": true or false}`;

const ITEM_PROMPT = `Name the item in this photo for a home inventory, so that someone can search for it later. Ignore the background, the surface it lies on, hands, and any bag or box it sits in.
Reply with JSON only: {"items": [{"name": "...", "keywords": ["..."]}]}
name: 1 to 5 words, the most specific common name, with a color, brand or size when that tells it apart, e.g. "Black headlamp", "USB-C charging cable".
keywords: 2 to 6 short lowercase words someone else might search for instead: other names for it, what it is for, its category ("flashlight", "camping", "light").`;
const ONE_ITEM = 'List exactly one item: the main one.';
const MANY_ITEMS = 'List every separate item you can clearly make out, at most 20. Count identical ones once and add "quantity": how many.';

// Fingerprints only shortlist bags: different prints often score 0.75 to 0.87 and the same bag
// 0.75 and up. isSameBag makes the actual decision.
const MIN_SCORE = 0.7;

const dataUri = (bytes, type) => `data:${type};base64,${Buffer.from(bytes).toString('base64')}`;

// Returns a unit-length Float32Array.
export async function embedImage(env, bytes, type) {
  const res = await env.AI.run(EMBED_MODEL, {
    messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: dataUri(bytes, type) } }] }],
  });
  const v = Float32Array.from(res.data[0].embedding);
  const length = Math.hypot(...v);
  if (!length) throw new Error('Empty embedding');
  return v.map((x) => x / length);
}

const text = (t) => ({ type: 'text', text: t });
const picture = ({ data, type }) => ({ type: 'image_url', image_url: { url: dataUri(data, type) } });

// The one place that talks to the vision model; swap it here to use another one.
async function askVision(env, content, maxTokens = 300) {
  const res = await env.AI.run(VISION_MODEL, {
    messages: [{ role: 'user', content }],
    max_completion_tokens: maxTokens,
    temperature: 0,
    chat_template_kwargs: { enable_thinking: false },
  });
  const reply = res.choices[0].message.content;
  return JSON.parse(reply.slice(reply.indexOf('{'), reply.lastIndexOf('}') + 1));
}

export async function describeBag(env, images) {
  const { kind, name, pattern, tags } = await askVision(env, [text(DESCRIBE_PROMPT), ...images.map(picture)]);
  const clean = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
  // unclear: the model could make nothing out. It then has no name for it either.
  return { kind: kind === 'item' ? 'item' : 'bag', name: clean(name, 200), description: clean(pattern, 2000), tags: Array.isArray(tags) ? tags : [], unclear: kind === 'none' };
}

// The item in a photo, or with many every item in it: [{ name, quantity, keywords: [] }].
export async function describeItems(env, image, many = false) {
  const { items } = await askVision(env, [text(`${ITEM_PROMPT}\n${many ? MANY_ITEMS : ONE_ITEM}`), picture(image)], many ? 1200 : 300);
  return (Array.isArray(items) ? items : []).slice(0, many ? 20 : 1).map((i) => ({
    name: typeof i?.name === 'string' ? i.name.trim().slice(0, 200) : '',
    quantity: Number.isInteger(i?.quantity) && i.quantity > 0 && i.quantity <= 1000 ? i.quantity : 1,
    keywords: Array.isArray(i?.keywords) ? i.keywords : [],
  })).filter((i) => i.name);
}

export async function isSameBag(env, a, b) {
  const { same } = await askVision(env, [text('Photo 1:'), picture(a), text('Photo 2:'), picture(b), text(SAME_BAG_PROMPT)]);
  return same === true;
}

const TURN_PROMPT = `Is this photo the right way up, or was the camera held sideways or upside down? Go by things with a clear up and down: text and logos, furniture, walls, doors, people, a strap hanging down, where the floor meets a wall. A bag lying flat and photographed from above has no right way up: answer 0 for it. Answer 0 whenever you are not sure.
Reply with JSON only: {"reason": "<one short sentence>", "turn": 0, 90, 180 or 270}
turn: how many degrees clockwise the photo must be turned to be the right way up.`;

// Degrees clockwise to turn a photo so it is the right way up: 0, 90, 180 or 270. An answer that can't be read is 0.
export async function photoTurn(env, image) {
  let turn;
  try { ({ turn } = await askVision(env, [text(TURN_PROMPT), picture(image)])); }
  catch (err) { if (!(err instanceof SyntaxError)) throw err; }
  return [90, 180, 270].includes(Number(turn)) ? Number(turn) : 0;
}

export const encodeEmbedding = (v) => Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString('base64');

export function decodeEmbedding(s) {
  const bytes = Uint8Array.from(Buffer.from(s, 'base64'));
  return new Float32Array(bytes.buffer);
}

// Bags with a photo similar to any of the targets, most similar first.
// rows: [{ key, bag_id, embedding }]; returns [{ bag_id, key, target, score }] with the best pair of photos.
export function rankBags(targets, rows, limit = 3) {
  const best = new Map();
  for (const row of rows) {
    const v = decodeEmbedding(row.embedding);
    targets.forEach((t, target) => {
      if (v.length !== t.length) return;
      let score = 0;
      for (let i = 0; i < v.length; i++) score += v[i] * t[i];
      if (score >= MIN_SCORE && score > (best.get(row.bag_id)?.score ?? 0)) {
        best.set(row.bag_id, { bag_id: row.bag_id, key: row.key, target, score });
      }
    });
  }
  return [...best.values()].sort((a, b) => b.score - a.score).slice(0, limit);
}
