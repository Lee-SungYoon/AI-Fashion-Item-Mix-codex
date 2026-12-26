import { createServer } from 'node:http';
import { loadEnv, createServer as createViteServer } from 'vite';

const root = process.cwd();
const port = Number(process.env.PORT || 3003);
const env = loadEnv('development', root, '');
const openAiApiKey = process.env.OPENAI_API_KEY || env.OPENAI_API_KEY;
const TEXT_MODEL = env.OPENAI_TEXT_MODEL?.trim() || 'gpt-6-luna';
const IMAGE_MODEL = 'gpt-image-2.5-flare';
const MAX_BODY_BYTES = 80 * 1024 * 1024;
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_PROMPT_CHARS = 2000;
const ALLOWED_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const CREATIVE_PRESET_GUIDES = {
  editorial: 'Professional high-fashion studio editorial, controlled lighting, refined magazine composition.',
  lookbook: 'Clean premium lookbook, full outfit readability, accurate garment colors and construction details.',
  campaign: 'Luxury campaign image, polished commercial styling, aspirational mood, elevated product focus.',
  street: 'Street editorial, natural attitude, urban fashion context, stylish but realistic environment.',
};
const MERGE_MODE_GUIDES = {
  balanced: 'Balance facial identity fidelity and pose fidelity equally.',
  face: 'Prioritize exact facial identity and hair fidelity while still preserving the pose.',
  pose: 'Prioritize exact body pose, stance, and camera angle while preserving the face as much as possible.',
};
const MIDJOURNEY_MODE_GUIDES = {
  detailed: 'Write a detailed visual prompt with rich image-specific details.',
  short: 'Write a concise prompt, one compact paragraph, with only the strongest visual cues.',
  lookbook: 'Write a clean fashion lookbook prompt focused on outfit readability and styling.',
  campaign: 'Write a premium advertising campaign prompt focused on luxury mood and commercial polish.',
};
const apiLimits = new Map();

const json = (res, status, payload) => {
  res.statusCode = status;
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(payload));
};

function validateText(value, max = MAX_PROMPT_CHARS) {
  return String(value || '').replace(/\u0000/g, '').slice(0, max);
}

function clientIp(req) {
  return req.socket.remoteAddress || 'unknown';
}

function checkRateLimit(req, bucket, max, windowMs) {
  const now = Date.now();
  const key = `${clientIp(req)}:${bucket}`;
  const entry = apiLimits.get(key);
  if (!entry || entry.expiresAt <= now) {
    apiLimits.set(key, { count: 1, expiresAt: now + windowMs });
    return true;
  }
  entry.count += 1;
  return entry.count <= max;
}

function securityHeaders(res) {
  res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; script-src 'self' 'unsafe-inline' 'unsafe-eval'; connect-src 'self' ws: http://localhost:* http://127.0.0.1:*; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
}

async function readJson(req) {
  if (!String(req.headers['content-type'] || '').includes('application/json')) {
    throw new Error('Unsupported content type.');
  }
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > MAX_BODY_BYTES) throw new Error('Request body is too large.');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
}

function verifyOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const parsed = new URL(origin);
    const host = String(req.headers.host || '').split(':')[0];
    const localHost = ['localhost', '127.0.0.1', '::1'].includes(parsed.hostname);
    return parsed.protocol === 'http:' && localHost && (parsed.hostname === host || ['localhost', '127.0.0.1', '::1'].includes(host));
  } catch {
    return false;
  }
}

function assertDataUrl(value, label) {
  const match = typeof value === 'string' && value.match(/^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/i);
  if (!match || !ALLOWED_IMAGE_TYPES.has(match[1].toLowerCase())) {
    throw new Error(`${label} must be a base64 image data URL.`);
  }
  const bytes = Math.floor((match[2].length * 3) / 4);
  if (bytes <= 0 || bytes > MAX_IMAGE_BYTES) throw new Error(`${label} is too large.`);
}

async function openAiRequest(path, body) {
  if (!openAiApiKey) throw new Error('OPENAI_API_KEY is not configured on the server.');
  const response = await fetch(`https://api.openai.com/v1${path}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${openAiApiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = payload?.error?.message || `OpenAI request failed (${response.status})`;
    const error = new Error(message);
    error.status = response.status;
    throw error;
  }
  return payload;
}

function responseText(payload) {
  if (typeof payload?.output_text === 'string') return payload.output_text.trim();
  return (payload?.output || [])
    .flatMap((item) => item.content || [])
    .filter((item) => item.type === 'output_text' && typeof item.text === 'string')
    .map((item) => item.text)
    .join('\n')
    .trim();
}

async function runTextModel(input) {
  const payload = await openAiRequest('/responses', {
    model: TEXT_MODEL,
    reasoning: { effort: 'low' },
    input,
  });
  const text = responseText(payload);
  if (!text) throw new Error('OpenAI returned no text output.');
  return text;
}

function imageInput(imageDataUrl, detail = 'high') {
  return { type: 'input_image', image_url: imageDataUrl, detail };
}

async function analyzeImage({ imageDataUrl, type }) {
  assertDataUrl(imageDataUrl, 'imageDataUrl');
  const slotType = validateText(type, 40) || 'clothing';
  const prompt = `Act as a world-class fashion analyst. Provide an ultra-detailed technical description of this ${slotType} reference.

If type is 'pose': focus exclusively on skeletal alignment, limb positioning, weight distribution, torso angle, and camera composition.
If type is 'face': focus on facial geometry, eye shape, skin texture, hair styling, and emotional micro-expression.
If type is a clothing item: focus on material properties, weave, color, hardware, fit, construction, and how the garment hangs.

Be precise, factual, and useful to a downstream fashion image editor.`;
  return runTextModel([{ role: 'user', content: [{ type: 'input_text', text: prompt }, imageInput(imageDataUrl)] }]);
}

async function synthesizeEditorialVision({ userPrompt, faceDesc, poseDesc, clothingItems, mergeMode, creativePreset }) {
  const mergeGuide = MERGE_MODE_GUIDES[mergeMode] || MERGE_MODE_GUIDES.balanced;
  const presetGuide = CREATIVE_PRESET_GUIDES[creativePreset] || CREATIVE_PRESET_GUIDES.editorial;
  const prompt = `Act as a master fashion creative director. Produce a consolidated technical brief for a high-end fashion image editor.

TARGET IDENTITY: ${validateText(faceDesc, 4000) || 'Preserve the exact face and hair from the identity reference.'}
TARGET POSE: ${validateText(poseDesc, 4000) || 'Use the exact body geometry and stance from the pose reference.'}
TARGET WARDROBE: ${clothingItems.map((item) => `[${validateText(item.type, 40)}: ${validateText(item.description, 4000)}]`).join('; ')}
ARTISTIC CONTEXT: ${validateText(userPrompt) || 'Professional high-fashion studio editorial.'}
STYLE PRESET: ${presetGuide}
MERGE PRIORITY: ${mergeGuide}

Explicitly separate face identity, pose geometry, wardrobe material fidelity, lighting, background, and mood. Return only the final technical image prompt.`;
  return runTextModel([{ role: 'user', content: [{ type: 'input_text', text: prompt }] }]);
}

async function midjourneyPrompt({ imageDataUrl, mode = 'detailed' }) {
  assertDataUrl(imageDataUrl, 'imageDataUrl');
  const modeGuide = MIDJOURNEY_MODE_GUIDES[mode] || MIDJOURNEY_MODE_GUIDES.detailed;
  const prompt = `Analyze this generated fashion image and return ONLY valid JSON in this exact shape:
{"positive":"high-quality Midjourney prompt"}

${modeGuide}
Describe the visible identity, hairstyle, expression, pose, wardrobe, accessories, materials, colors, lighting, background, lens feel, composition, and editorial mood. Do not include version parameters, --no, markdown, or explanations.`;
  const text = await runTextModel([{ role: 'user', content: [{ type: 'input_text', text: prompt }, imageInput(imageDataUrl)] }]);
  try {
    const parsed = JSON.parse(text.replace(/^```json\s*|\s*```$/g, '').trim());
    return { positive: stripMidjourneyParams(validateText(parsed.positive, 4000)) };
  } catch {
    return { positive: 'High-end fashion editorial, photorealistic model, precise wardrobe details, cinematic studio lighting' };
  }
}

function stripMidjourneyParams(prompt) {
  return String(prompt || '')
    .replace(/\s--style\s+raw\b/gi, '')
    .replace(/\s--v\s+\S+/gi, '')
    .replace(/\s--ar\s+\S+/gi, '')
    .replace(/\s--q\s+\S+/gi, '')
    .replace(/\s--no\b.*$/gi, '')
    .trim();
}

async function klingPrompt({ imageDataUrl }) {
  assertDataUrl(imageDataUrl, 'imageDataUrl');
  const prompt = `Analyze this generated fashion editorial image and return ONLY valid JSON in this exact shape:
{"prompt":"one positive Kling Omni image-to-video prompt"}

Preserve the identity, outfit, colors, pose, lighting, and composition. Describe one continuous 5-second premium fashion-film shot with subtle breathing, a soft blink, restrained fabric or hair motion, and a slow push-in or gentle parallax. Avoid cuts, outfit changes, face morphing, extra limbs, rapid motion, and camera shake. Do not include a negative prompt, markdown, labels, or explanations.`;
  const text = await runTextModel([{ role: 'user', content: [{ type: 'input_text', text: prompt }, imageInput(imageDataUrl)] }]);
  try {
    const parsed = JSON.parse(text.replace(/^```json\s*|\s*```$/g, '').trim());
    return { prompt: String(parsed.prompt || '').replace(/\s+/g, ' ').trim() || 'One continuous slow-motion fashion editorial shot with gentle breathing, a soft blink, subtle fabric movement, and a slow camera push-in.' };
  } catch {
    return { prompt: 'One continuous slow-motion fashion editorial shot with gentle breathing, a soft blink, subtle fabric movement, and a slow camera push-in.' };
  }
}

async function generateFashionMix(params) {
  const references = [];
  if (params.faceImage) { assertDataUrl(params.faceImage, 'faceImage'); references.push({ image_url: params.faceImage }); }
  if (params.poseImage) { assertDataUrl(params.poseImage, 'poseImage'); references.push({ image_url: params.poseImage }); }
  for (const item of (params.clothingImages || []).slice(0, 6)) {
    assertDataUrl(item.data, 'clothing image');
    references.push({ image_url: item.data });
  }
  if (!references.length) throw new Error('At least one reference image is required.');

  const masterVision = await synthesizeEditorialVision({
    userPrompt: params.additionalPrompt,
    faceDesc: params.faceDesc,
    poseDesc: params.poseDesc,
    mergeMode: params.mergeMode,
    creativePreset: params.creativePreset,
    clothingItems: (params.clothingImages || []).slice(0, 6).map((item) => ({ description: item.description, type: item.type })),
  });

  const mergeGuide = MERGE_MODE_GUIDES[params.mergeMode] || MERGE_MODE_GUIDES.balanced;
  const presetGuide = CREATIVE_PRESET_GUIDES[params.creativePreset] || CREATIVE_PRESET_GUIDES.editorial;

  const prompt = `Create a photorealistic high-fashion editorial image in portrait format.
Use the supplied references as follows: preserve the face/hair identity from the identity reference, preserve the skeletal pose and camera geometry from the pose reference, and reconstruct every clothing item with accurate color, texture, fit, layering, and branding.
Merge priority: ${mergeGuide}
Style preset: ${presetGuide}

Editorial direction:
${masterVision}

Additional direction: ${params.additionalPrompt || 'premium studio fashion lighting'}`;

  const payload = await openAiRequest('/images/edits', {
    model: IMAGE_MODEL,
    images: references,
    prompt,
    size: '1024x1536',
    quality: 'medium',
    output_format: 'png',
  });
  const image = payload?.data?.[0]?.b64_json;
  if (!image) throw new Error('OpenAI returned no image data.');
  return { imageDataUrl: `data:image/png;base64,${image}` };
}

async function handleApi(req, res) {
  if (req.method === 'GET' && req.url === '/api/health') {
    return json(res, 200, { ok: Boolean(openAiApiKey), provider: 'openai', textModel: TEXT_MODEL, imageModel: IMAGE_MODEL });
  }
  if (req.method !== 'POST') return json(res, 405, { error: { message: 'Method not allowed.' } });
  if (!verifyOrigin(req)) return json(res, 403, { error: { message: 'Invalid request origin.' } });
  try {
    const body = await readJson(req);
    let result;
    if (req.url === '/api/analyze-image' || req.url === '/api/analyze') {
      if (!checkRateLimit(req, 'analyze', 30, 60_000)) return json(res, 429, { error: { message: 'Too many analysis requests.' } });
      result = await analyzeImage(body.imageDataUrl ? body : { imageDataUrl: body.image, type: body.type });
    } else if (req.url === '/api/midjourney-prompt') {
      if (!checkRateLimit(req, 'prompt', 20, 60_000)) return json(res, 429, { error: { message: 'Too many prompt requests.' } });
      result = await midjourneyPrompt(body);
    } else if (req.url === '/api/kling-prompt') {
      if (!checkRateLimit(req, 'kling-prompt', 20, 60_000)) return json(res, 429, { error: { message: 'Too many prompt requests.' } });
      result = await klingPrompt(body);
    } else if (req.url === '/api/generate-fashion-mix' || req.url === '/api/generate') {
      if (!checkRateLimit(req, 'generate', 8, 10 * 60_000)) return json(res, 429, { error: { message: 'Too many generation requests.' } });
      result = await generateFashionMix(body);
    }
    else return json(res, 404, { error: { message: 'API route not found.' } });
    return json(res, 200, result);
  } catch (error) {
    const status = Number.isInteger(error.status) ? error.status : 400;
    return json(res, status, { error: { message: error.message || 'Request failed.' } });
  }
}

const vite = await createViteServer({
  root,
  server: { middlewareMode: true, hmr: { port: port + 1 } },
  appType: 'spa',
});

const server = createServer((req, res) => {
  securityHeaders(res);
  if (req.url?.startsWith('/api/')) return handleApi(req, res);
  return vite.middlewares(req, res, () => {
    res.statusCode = 404;
    res.end('Not found');
  });
});

server.listen(port, '0.0.0.0', () => {
  console.log(`AI Fashion server listening on http://127.0.0.1:${port}`);
});

const shutdown = async () => {
  server.close();
  await vite.close();
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
