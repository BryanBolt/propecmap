import 'dotenv/config';
import express, { type Request, type Response, type NextFunction } from 'express';
import path from 'path';
import dns from 'dns/promises';
import net from 'net';
import fs from 'fs';
import { fileURLToPath } from 'url';
import * as cheerio from 'cheerio';
import { GoogleGenAI, Type } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.use(express.json({ limit: '1mb' }));

// Load Firebase web API key from environment variables
const firebaseWebApiKey =
  process.env.FIREBASE_API_KEY || process.env.VITE_FIREBASE_API_KEY || '';

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

interface AuthenticatedRequest extends Request {
  userId?: string;
  userEmail?: string;
}

const tokenCache = new Map<string, { uid: string; email: string; exp: number }>();

async function verifyFirebaseAuth(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentification requise.' });
    return;
  }

  const idToken = authHeader.slice(7).trim();
  if (!idToken || idToken.length > 4096) {
    res.status(401).json({ error: 'Jeton invalide.' });
    return;
  }

  const cached = tokenCache.get(idToken);
  if (cached && cached.exp > Date.now()) {
    req.userId = cached.uid;
    req.userEmail = cached.email;
    next();
    return;
  }

  if (!firebaseWebApiKey) {
    res.status(500).json({ error: 'Configuration Firebase manquante.' });
    return;
  }

  try {
    const verifyRes = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(firebaseWebApiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }),
        signal: AbortSignal.timeout(5000),
      }
    );

    if (!verifyRes.ok) {
      res.status(401).json({ error: 'Session expirée ou non autorisée.' });
      return;
    }

    const payload = (await verifyRes.json()) as {
      users?: Array<{ localId?: string; email?: string; emailVerified?: boolean }>;
    };
    const user = payload.users?.[0];
    if (!user?.localId) {
      res.status(401).json({ error: 'Utilisateur introuvable.' });
      return;
    }

    tokenCache.set(idToken, {
      uid: user.localId,
      email: user.email ?? '',
      exp: Date.now() + 60_000,
    });
    if (tokenCache.size > 500) {
      const firstKey = tokenCache.keys().next().value;
      if (firstKey) tokenCache.delete(firstKey);
    }

    req.userId = user.localId;
    req.userEmail = user.email ?? '';
    next();
  } catch {
    res.status(401).json({ error: 'Erreur de vérification de session.' });
  }
}

function isPrivateOrBlockedIp(ip: string): boolean {
  if (!net.isIP(ip)) return true;

  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
    const [a, b] = parts;
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 10) return true; // 10.0.0.0/8
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
    if (a === 127) return true; // 127.0.0.0/8 loopback
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a === 192 && b === 0 && parts[2] === 2) return true;
    if (a >= 224) return true; // multicast & reserved
    return false;
  }

  const lower = ip.toLowerCase();
  if (lower === '::1' || lower === '::') return true;
  if (lower.startsWith('fc') || lower.startsWith('fd')) return true; // ULA fc00::/7
  if (lower.startsWith('fe80')) return true; // link-local
  if (lower.startsWith('::ffff:')) {
    const mappedV4 = lower.slice(7);
    if (net.isIPv4(mappedV4)) return isPrivateOrBlockedIp(mappedV4);
  }
  return false;
}

async function assertSafePublicUrl(rawUrl: string): Promise<URL> {
  const parsed = new URL(rawUrl.trim());
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Protocole non autorisé.');
  }
  const hostname = parsed.hostname.toLowerCase();
  if (
    !hostname ||
    hostname === 'localhost' ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    hostname.endsWith('.localhost')
  ) {
    throw new Error('Hôte interne non autorisé.');
  }
  if (net.isIP(hostname) && isPrivateOrBlockedIp(hostname)) {
    throw new Error('Adresse IP privée non autorisée.');
  }

  const resolved = await dns.lookup(hostname, { all: true });
  if (!resolved.length) {
    throw new Error('Nom de domaine introuvable.');
  }
  for (const entry of resolved) {
    if (isPrivateOrBlockedIp(entry.address)) {
      throw new Error('Adresse résolue non autorisée.');
    }
  }
  return parsed;
}

async function safeFetchHtml(
  url: URL,
  hops = 0,
  timeoutMs = 5500
): Promise<{ html: string; finalUrl: string; headers: Record<string, string>; ttfbMs: number } | null> {
  if (hops > 3) return null;
  await assertSafePublicUrl(url.toString());

  const start = Date.now();
  const res = await fetch(url.toString(), {
    method: 'GET',
    redirect: 'manual',
    headers: {
      'User-Agent': 'Mozilla/5.0 (compatible; ProspecMapBot/1.0)',
      Accept: 'text/html,application/xhtml+xml',
      'Accept-Language': 'fr-FR,fr;q=0.9,en;q=0.8',
    },
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (res.status >= 300 && res.status < 400) {
    const loc = res.headers.get('location');
    if (!loc) return null;
    const nextUrl = new URL(loc, url);
    return safeFetchHtml(nextUrl, hops + 1, timeoutMs);
  }

  if (!res.ok) return null;
  const ttfbMs = Date.now() - start;
  const contentType = res.headers.get('content-type') || '';
  if (!contentType.includes('text/html') && !contentType.includes('application/xhtml')) {
    return null;
  }

  const headers: Record<string, string> = {};
  res.headers.forEach((v, k) => {
    headers[k.toLowerCase()] = v;
  });

  const reader = res.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let total = 0;
  const maxBytes = 1_200_000;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > maxBytes) break;
      chunks.push(value);
    }
  }
  const html = Buffer.concat(chunks).toString('utf8');
  return { html, finalUrl: url.toString(), headers, ttfbMs };
}

async function safeCheckEndpointExists(rawUrl: string): Promise<boolean> {
  try {
    const safeUrl = await assertSafePublicUrl(rawUrl);
    const res = await fetch(safeUrl.toString(), {
      method: 'GET',
      redirect: 'manual',
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; ProspecMapBot/1.0)' },
      signal: AbortSignal.timeout(2200),
    });
    return res.ok;
  } catch {
    return false;
  }
}

const IGNORED_EMAIL_DOMAINS = [
  'example.com',
  'example.org',
  'sentry.io',
  'wixpress.com',
  'wix.com',
  'squarespace.com',
  'wordpress.org',
  'schema.org',
  'w3.org',
  'googletagmanager.com',
  'google.com',
  'facebook.com',
];

const IGNORED_EMAIL_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.gif', '.svg', '.webp', '.css', '.js', '.woff', '.pdf'];

function extractContactsFromHtml(html: string, baseUrl: URL) {
  const $ = cheerio.load(html);
  const emails = new Set<string>();
  const contactLinks: string[] = [];
  let whatsapp = '';
  let linkedin = '';
  let instagram = '';
  let facebook = '';
  let twitter = '';

  const cleanHref = (href: string) => href.trim();

  $('a[href]').each((_, el) => {
    const href = cleanHref($(el).attr('href') || '');
    if (!href) return;
    const lower = href.toLowerCase();

    if (lower.startsWith('mailto:')) {
      const addr = href.slice(7).split('?')[0].trim().toLowerCase();
      if (addr.includes('@')) emails.add(addr);
      return;
    }

    if (lower.includes('wa.me/') || lower.includes('api.whatsapp.com/send') || lower.startsWith('whatsapp://')) {
      if (!whatsapp) {
        const digitsMatch = href.match(/(?:wa\.me\/|phone=)(\+?\d[\d\s-]{6,18})/);
        if (digitsMatch) {
          const digits = digitsMatch[1].replace(/\D/g, '');
          if (digits.length >= 8 && digits.length <= 15) {
            whatsapp = `https://wa.me/${digits}`;
          }
        } else if (lower.startsWith('https://wa.me/') || lower.startsWith('http://wa.me/')) {
          whatsapp = href.split('#')[0];
        }
      }
      return;
    }

    if (lower.includes('linkedin.com/company/') || lower.includes('linkedin.com/in/')) {
      if (!linkedin && !lower.includes('sharearticle') && !lower.includes('sharing/share')) {
        linkedin = href.split('?')[0];
      }
      return;
    }

    if (lower.includes('instagram.com/')) {
      if (!instagram && !lower.includes('/p/') && !lower.includes('/reel/')) {
        instagram = href.split('?')[0];
      }
      return;
    }

    if (lower.includes('facebook.com/')) {
      if (!facebook && !lower.includes('sharer.php') && !lower.includes('share.php')) {
        facebook = href.split('?')[0];
      }
      return;
    }

    if (lower.includes('twitter.com/') || lower.includes('x.com/')) {
      if (!twitter && !lower.includes('/intent/') && !lower.includes('/share')) {
        twitter = href.split('?')[0];
      }
      return;
    }

    // Collect potential contact / legal pages on same origin
    if (
      lower.includes('contact') ||
      lower.includes('mentions-legales') ||
      lower.includes('legal') ||
      lower.includes('a-propos') ||
      lower.includes('about')
    ) {
      try {
        const resolved = new URL(href, baseUrl);
        if (resolved.origin === baseUrl.origin && !contactLinks.includes(resolved.toString())) {
          contactLinks.push(resolved.toString());
        }
      } catch {
        // Ignore malformed links
      }
    }
  });

  // Also check JSON-LD sameAs URLs for social profiles
  $('script[type="application/ld+json"]').each((_, el) => {
    try {
      const rawJson = $(el).html();
      if (!rawJson) return;
      const parsed = JSON.parse(rawJson) as { sameAs?: string | string[] };
      const sameAsList = Array.isArray(parsed?.sameAs)
        ? parsed.sameAs
        : typeof parsed?.sameAs === 'string'
        ? [parsed.sameAs]
        : [];
      for (const link of sameAsList) {
        if (typeof link !== 'string') continue;
        const lower = link.toLowerCase();
        if (!linkedin && (lower.includes('linkedin.com/company/') || lower.includes('linkedin.com/in/'))) {
          linkedin = link.split('?')[0];
        } else if (!instagram && lower.includes('instagram.com/') && !lower.includes('/p/')) {
          instagram = link.split('?')[0];
        } else if (!facebook && lower.includes('facebook.com/') && !lower.includes('sharer')) {
          facebook = link.split('?')[0];
        } else if (!twitter && (lower.includes('twitter.com/') || lower.includes('x.com/'))) {
          twitter = link.split('?')[0];
        }
      }
    } catch {
      // Ignore malformed JSON-LD
    }
  });

  // Also scan raw text & HTML for emails (decoding simple obfuscations)
  const textContent = $.text() + ' ' + html;
  const emailRegex = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,10}/g;
  const matches = textContent.match(emailRegex) || [];
  for (const raw of matches) {
    const candidate = raw.toLowerCase();
    if (IGNORED_EMAIL_EXTENSIONS.some((ext) => candidate.endsWith(ext))) continue;
    const domain = candidate.split('@')[1] || '';
    if (!domain || IGNORED_EMAIL_DOMAINS.some((d) => domain === d || domain.endsWith('.' + d))) continue;
    if (candidate.startsWith('noreply@') || candidate.startsWith('no-reply@')) continue;
    emails.add(candidate);
  }

  const title = $('title').first().text().trim();
  const metaDesc = $('meta[name="description"]').attr('content')?.trim() || '';
  const h1 = $('h1').first().text().trim();
  const siteSummary = [title, metaDesc, h1]
    .filter(Boolean)
    .join(' — ')
    .replace(/\s+/g, ' ')
    .slice(0, 500);

  return {
    emails: Array.from(emails),
    whatsapp,
    linkedin,
    instagram,
    facebook,
    twitter,
    contactLinks,
    siteSummary,
  };
}

function compareSemverMajorMinor(ver: string, majorLimit: number, minorLimit: number): boolean {
  const parts = ver.split('.').map((n) => Number.parseInt(n, 10));
  if (!parts.length || Number.isNaN(parts[0])) return false;
  if (parts[0] < majorLimit) return true;
  if (parts[0] === majorLimit && (parts[1] ?? 0) < minorLimit) return true;
  return false;
}

function detectCmsAndAge(
  $: cheerio.CheerioAPI,
  html: string,
  headers: Record<string, string>
): { cms: string; cmsVersion: string; cmsOutdated: boolean; siteYear: number } {
  const lowerHtml = html.toLowerCase();
  const generator = ($('meta[name="generator"]').attr('content') || '').trim();
  const genLower = generator.toLowerCase();
  const xPowered = (headers['x-powered-by'] || '').toLowerCase();
  const xGenerator = (headers['x-generator'] || '').toLowerCase();

  let cms = 'Site sur-mesure';
  let cmsVersion = '';
  let cmsOutdated = false;

  // Detect PHP < 8.0 as outdated runtime signal
  const phpMatch = xPowered.match(/php\/(\d+\.\d+)/i);
  const oldPhp = phpMatch ? compareSemverMajorMinor(phpMatch[1], 8, 0) : false;

  // Detect very old jQuery < 3.0
  const jqMatch = lowerHtml.match(/jquery[.-]?(\d+\.\d+\.\d+)/i);
  const oldJquery = jqMatch ? compareSemverMajorMinor(jqMatch[1], 3, 0) : false;

  if (genLower.includes('wordpress') || lowerHtml.includes('/wp-content/') || lowerHtml.includes('/wp-includes/')) {
    cms = 'WordPress';
    const wpVer = generator.match(/WordPress\s+([\d.]+)/i)?.[1] ||
      html.match(/wp-emoji-release\.min\.js\?ver=([\d.]+)/i)?.[1] || '';
    cmsVersion = wpVer;
    cmsOutdated = (wpVer ? compareSemverMajorMinor(wpVer, 6, 4) : false) || oldPhp || oldJquery;
  } else if (genLower.includes('prestashop') || lowerHtml.includes('prestashop') || lowerHtml.includes('/modules/ps_')) {
    cms = 'PrestaShop';
    const psVer = generator.match(/PrestaShop\s*([\d.]+)/i)?.[1] || '';
    cmsVersion = psVer;
    cmsOutdated = (psVer ? compareSemverMajorMinor(psVer, 8, 0) : false) || oldPhp;
  } else if (lowerHtml.includes('cdn.shopify.com') || lowerHtml.includes('shopify.theme')) {
    cms = 'Shopify';
  } else if (lowerHtml.includes('wixstatic.com') || lowerHtml.includes('wixsite.com') || Boolean(headers['x-wix-request-id'])) {
    cms = 'Wix';
  } else if (lowerHtml.includes('static1.squarespace.com')) {
    cms = 'Squarespace';
  } else if (lowerHtml.includes('website-files.com') || lowerHtml.includes('data-wf-site')) {
    cms = 'Webflow';
  } else if (genLower.includes('joomla') || lowerHtml.includes('/media/jui/')) {
    cms = 'Joomla';
    const jVer = generator.match(/Joomla!\s*([\d.]+)/i)?.[1] || '';
    cmsVersion = jVer;
    cmsOutdated = (jVer ? compareSemverMajorMinor(jVer, 4, 0) : true) || oldPhp;
  } else if (genLower.includes('drupal') || xGenerator.includes('drupal') || lowerHtml.includes('drupalsettings')) {
    cms = 'Drupal';
    const dVer = (generator + ' ' + xGenerator).match(/Drupal\s*(\d+)/i)?.[1] || '';
    cmsVersion = dVer;
    cmsOutdated = (dVer ? Number.parseInt(dVer, 10) < 10 : true) || oldPhp;
  } else if (lowerHtml.includes('mage.cookies') || lowerHtml.includes('/static/version')) {
    cms = 'Magento';
    cmsOutdated = lowerHtml.includes('mage.cookies');
  } else if (
    lowerHtml.includes('jimdo') ||
    lowerHtml.includes('weebly.com') ||
    lowerHtml.includes('site123') ||
    lowerHtml.includes('e-monsite') ||
    lowerHtml.includes('wifeo')
  ) {
    cms = 'Éditeur ancien (Jimdo/Weebly/Site123)';
    cmsOutdated = true;
  } else if (lowerHtml.includes('__next_data__')) {
    cms = 'Next.js';
  } else if (lowerHtml.includes('__nuxt__')) {
    cms = 'Nuxt / Vue';
  } else if (oldPhp || oldJquery) {
    cms = 'HTML / PHP ancien';
    cmsOutdated = true;
  }

  // Detect site copyright / last modified year
  const currentYear = new Date().getFullYear();
  const candidateYears: number[] = [];

  const footerText = ($('footer').text() || '') + ' ' + $('body').text().slice(-2500);
  const copyrightRegex = /(?:©|copyright|\(c\))\s*(?:(?:19|20)\d{2}\s*[-–/]\s*)?((?:19|20)\d{2})/gi;
  let m: RegExpExecArray | null;
  while ((m = copyrightRegex.exec(footerText)) !== null) {
    const yr = Number.parseInt(m[1], 10);
    if (yr >= 1995 && yr <= currentYear) candidateYears.push(yr);
  }

  const modifiedMeta =
    $('meta[property="article:modified_time"]').attr('content') ||
    $('meta[name="revised"]').attr('content') ||
    headers['last-modified'] ||
    '';
  const metaYearMatch = modifiedMeta.match(/\b(20\d{2})\b/);
  if (metaYearMatch) {
    const yr = Number.parseInt(metaYearMatch[1], 10);
    if (yr >= 1998 && yr <= currentYear) candidateYears.push(yr);
  }

  // If no copyright/modified meta, inspect <time datetime="202x-...">
  if (candidateYears.length === 0) {
    $('time[datetime]').each((_, el) => {
      const dt = $(el).attr('datetime') || '';
      const ym = dt.match(/\b(20\d{2})\b/);
      if (ym) {
        const yr = Number.parseInt(ym[1], 10);
        if (yr >= 2005 && yr <= currentYear) candidateYears.push(yr);
      }
    });
  }

  const siteYear = candidateYears.length > 0 ? Math.max(...candidateYears) : 0;
  if (siteYear > 0 && currentYear - siteYear >= 4 && !cmsOutdated && (cms === 'Site sur-mesure' || cms === 'WordPress')) {
    cmsOutdated = true;
  }

  return { cms, cmsVersion: cmsVersion.slice(0, 40), cmsOutdated, siteYear };
}

function analyzeSeo(
  $: cheerio.CheerioAPI,
  finalUrl: string,
  ttfbMs: number,
  hasSitemap: boolean,
  hasRobots: boolean
): { seoScore: number; seoIssues: string[] } {
  let score = 0;
  const issues: string[] = [];

  // 1. HTTPS (15 pts)
  if (finalUrl.startsWith('https://')) {
    score += 15;
  } else {
    issues.push('Site non sécurisé HTTPS (absence SSL)');
  }

  // 2. Title (15 pts)
  const title = $('title').first().text().trim();
  if (title.length >= 20 && title.length <= 70) {
    score += 15;
  } else if (title.length > 0) {
    score += 8;
    issues.push('Balise Title trop courte ou trop longue');
  } else {
    issues.push('Balise Title absente');
  }

  // 3. Meta Description (15 pts)
  const metaDesc = ($('meta[name="description"]').attr('content') || '').trim();
  if (metaDesc.length >= 60 && metaDesc.length <= 170) {
    score += 15;
  } else if (metaDesc.length > 0) {
    score += 8;
    issues.push('Meta description mal calibrée');
  } else {
    issues.push('Meta description absente');
  }

  // 4. H1 tag (15 pts)
  const h1Count = $('h1').length;
  const h1Text = $('h1').first().text().trim();
  if (h1Count === 1 && h1Text.length >= 5) {
    score += 15;
  } else if (h1Count > 1) {
    score += 9;
    issues.push(`Plusieurs balises H1 (${h1Count})`);
  } else {
    issues.push('Aucun titre principal H1 détecté');
  }

  // 5. Mobile viewport (10 pts)
  if ($('meta[name="viewport"]').length > 0) {
    score += 10;
  } else {
    issues.push('Non optimisé mobile (viewport manquant)');
  }

  // 6. Canonical + OpenGraph (10 pts)
  if ($('link[rel="canonical"]').attr('href')) {
    score += 5;
  } else {
    issues.push('Balise canonical absente');
  }
  if ($('meta[property="og:title"]').attr('content')) {
    score += 5;
  } else {
    issues.push('Balises OpenGraph absentes');
  }

  // 7. Schema.org JSON-LD (10 pts)
  if ($('script[type="application/ld+json"]').length > 0) {
    score += 10;
  } else {
    issues.push('Données structurées Schema.org absentes');
  }

  // 8. Images Alt + Robots/Sitemap + TTFB (10 pts)
  const imgs = $('img');
  let imgsWithAlt = 0;
  imgs.each((_, el) => {
    if (($(el).attr('alt') || '').trim().length > 0) imgsWithAlt++;
  });
  if (imgs.length === 0 || imgsWithAlt / imgs.length >= 0.6) {
    score += 4;
  } else {
    issues.push('Images sans texte alternatif (alt)');
  }

  if (hasSitemap || hasRobots) {
    score += 3;
  } else {
    issues.push('Sitemap XML / robots.txt absents');
  }

  if (ttfbMs < 1500) {
    score += 3;
  } else {
    issues.push(`Réponse serveur lente (${ttfbMs} ms)`);
  }

  return {
    seoScore: Math.max(0, Math.min(100, score)),
    seoIssues: issues.slice(0, 6),
  };
}

function parseFollowerCountFromText(text: string): number {
  if (!text) return 0;
  const regex = /([\d\s.,]+)\s*(k|m|k\+|m\+)?\s*(?:abonn[ée]s?|followers?|mentions?\s+j['’]aime|likes?)/gi;
  let best = 0;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(text)) !== null) {
    const rawNum = m[1].replace(/\s/g, '').replace(',', '.');
    let val = Number.parseFloat(rawNum);
    if (!Number.isFinite(val)) continue;
    const suffix = (m[2] || '').toLowerCase();
    if (suffix.startsWith('k')) val *= 1000;
    else if (suffix.startsWith('m')) val *= 1_000_000;
    else if (rawNum.includes('.') && /^\d{1,3}\.\d{3}$/.test(rawNum)) {
      // French/EU thousands separator e.g. "1.420 followers"
      val = Number.parseInt(rawNum.replace('.', ''), 10);
    }
    best = Math.max(best, Math.round(val));
  }
  return best;
}

const ALLOWED_SOCIAL_HOSTS = new Set([
  'linkedin.com',
  'www.linkedin.com',
  'fr.linkedin.com',
  'instagram.com',
  'www.instagram.com',
  'facebook.com',
  'www.facebook.com',
]);

async function crossReferenceSocialProfiles(
  html: string,
  socials: { linkedin: string; instagram: string; facebook: string; twitter: string }
): Promise<{
  socialFollowers: number;
  socialActivity: 'inconnu' | 'inactif' | 'faible' | 'actif';
  linkedinDetails: string;
}> {
  let socialFollowers = 0;
  let linkedinDetails = '';

  const channelsCount = [socials.linkedin, socials.instagram, socials.facebook, socials.twitter].filter(Boolean).length;

  const inspectSocialUrl = async (rawUrl: string): Promise<{ text: string; title: string }> => {
    try {
      const parsed = await assertSafePublicUrl(rawUrl);
      if (!ALLOWED_SOCIAL_HOSTS.has(parsed.hostname.toLowerCase())) {
        return { text: '', title: '' };
      }
      const fetched = await safeFetchHtml(parsed, 0, 2600);
      if (!fetched) return { text: '', title: '' };
      const $s = cheerio.load(fetched.html);
      const title = $s('title').first().text().trim();
      const desc =
        $s('meta[name="description"]').attr('content') ||
        $s('meta[property="og:description"]').attr('content') ||
        '';
      return { text: `${title} ${desc}`, title };
    } catch {
      return { text: '', title: '' };
    }
  };

  if (socials.linkedin) {
    const li = await inspectSocialUrl(socials.linkedin);
    if (li.text) {
      const count = parseFollowerCountFromText(li.text);
      if (count > 0) socialFollowers += count;
      const empMatch = li.text.match(/(\d[\d\s–-]{1,12}\s*(?:employ[ée]s?|employees?))/i);
      const parts = [
        count > 0 ? `${count.toLocaleString('fr-FR')} abonnés` : '',
        empMatch ? empMatch[1] : '',
      ].filter(Boolean);
      linkedinDetails = parts.join(' · ') || 'Page LinkedIn vérifiée';
    } else {
      linkedinDetails = 'Profil LinkedIn détecté';
    }
  }

  if (socials.instagram) {
    const ig = await inspectSocialUrl(socials.instagram);
    if (ig.text) {
      const count = parseFollowerCountFromText(ig.text);
      if (count > 0) socialFollowers += count;
    }
  }

  if (socials.facebook && socialFollowers === 0) {
    const fb = await inspectSocialUrl(socials.facebook);
    if (fb.text) {
      const count = parseFollowerCountFromText(fb.text);
      if (count > 0) socialFollowers += count;
    }
  }

  // Also check if website HTML explicitly mentions recent 2025/2026 posts or follower badges
  const currentYear = new Date().getFullYear();
  const hasRecentYearOnSite =
    html.includes(`${currentYear}-`) ||
    html.includes(`${currentYear - 1}-`) ||
    html.toLowerCase().includes(`/blog/`) ||
    html.toLowerCase().includes(`/actualites`);

  let socialActivity: 'inconnu' | 'inactif' | 'faible' | 'actif' = 'inconnu';
  if (channelsCount === 0) {
    socialActivity = 'inactif';
  } else if (socialFollowers >= 250 || (channelsCount >= 3 && hasRecentYearOnSite)) {
    socialActivity = 'actif';
  } else if (channelsCount >= 1) {
    socialActivity = socialFollowers >= 100 ? 'actif' : 'faible';
  }

  return {
    socialFollowers: Math.min(100_000_000, socialFollowers),
    socialActivity,
    linkedinDetails: linkedinDetails.slice(0, 300),
  };
}

function rankEmails(emails: string[], websiteHost: string): string[] {
  const cleanHost = websiteHost.replace(/^www\./, '').toLowerCase();
  return [...emails].sort((a, b) => {
    const score = (e: string) => {
      let s = 0;
      const [local, dom] = e.split('@');
      if (dom && (dom === cleanHost || cleanHost.endsWith(dom) || dom.endsWith(cleanHost))) s += 50;
      if (['contact', 'bonjour', 'hello', 'info', 'commercial', 'direction', 'accueil'].includes(local)) s += 20;
      if (local.includes('support') || local.includes('rgpd') || local.includes('privacy')) s -= 10;
      return s;
    };
    return score(b) - score(a);
  });
}

function deriveWhatsappFromPhone(phone?: string): string {
  if (!phone) return '';
  let digits = phone.replace(/[^\d+]/g, '');
  if (digits.startsWith('0') && digits.length === 10) {
    // French 10-digit mobile heuristic (06 / 07)
    if (digits.startsWith('06') || digits.startsWith('07')) {
      digits = '+33' + digits.slice(1);
    } else {
      return '';
    }
  }
  const clean = digits.replace(/\D/g, '');
  if (clean.startsWith('336') || clean.startsWith('337')) {
    return `https://wa.me/${clean}`;
  }
  return '';
}

app.post('/api/enrich', verifyFirebaseAuth, async (req: AuthenticatedRequest, res: Response) => {
  const { website, phone, existingSocials } = req.body as {
    website?: string;
    phone?: string;
    existingSocials?: { linkedin?: string; instagram?: string; facebook?: string; twitter?: string };
  };
  if (!website || typeof website !== 'string') {
    const waFromPhone = deriveWhatsappFromPhone(phone);
    const socialCross = await crossReferenceSocialProfiles('', {
      linkedin: existingSocials?.linkedin || '',
      instagram: existingSocials?.instagram || '',
      facebook: existingSocials?.facebook || '',
      twitter: existingSocials?.twitter || '',
    });
    res.json({
      email: '',
      extraEmails: [],
      whatsapp: waFromPhone,
      linkedin: existingSocials?.linkedin || '',
      instagram: existingSocials?.instagram || '',
      facebook: existingSocials?.facebook || '',
      twitter: existingSocials?.twitter || '',
      siteSummary: '',
      pagesScanned: 0,
      siteAudit: {
        cms: 'Aucun site web',
        cmsVersion: '',
        cmsOutdated: false,
        seoScore: 0,
        seoIssues: ['Aucun site web détecté sur Google Maps'],
        siteYear: 0,
        socialFollowers: socialCross.socialFollowers,
        socialActivity: socialCross.socialActivity,
        linkedinDetails: socialCross.linkedinDetails,
      },
    });
    return;
  }

  let normalizedUrl = website.trim();
  if (!/^https?:\/\//i.test(normalizedUrl)) {
    normalizedUrl = `https://${normalizedUrl}`;
  }

  try {
    const targetUrl = await assertSafePublicUrl(normalizedUrl);
    const home = await safeFetchHtml(targetUrl);
    if (!home) {
      res.json({
        email: '',
        extraEmails: [],
        whatsapp: deriveWhatsappFromPhone(phone),
        linkedin: existingSocials?.linkedin || '',
        instagram: existingSocials?.instagram || '',
        facebook: existingSocials?.facebook || '',
        twitter: existingSocials?.twitter || '',
        siteSummary: '',
        pagesScanned: 0,
        siteAudit: {
          cms: 'Site inaccessible',
          cmsVersion: '',
          cmsOutdated: false,
          seoScore: 0,
          seoIssues: ['Site web inaccessible ou expiré'],
          siteYear: 0,
          socialFollowers: 0,
          socialActivity: 'inconnu',
          linkedinDetails: '',
        },
      });
      return;
    }

    const $home = cheerio.load(home.html);
    const homeData = extractContactsFromHtml(home.html, new URL(home.finalUrl));
    const allEmails = new Set<string>(homeData.emails);
    let whatsapp = homeData.whatsapp;
    let linkedin = homeData.linkedin || existingSocials?.linkedin || '';
    let instagram = homeData.instagram || existingSocials?.instagram || '';
    let facebook = homeData.facebook || existingSocials?.facebook || '';
    let twitter = homeData.twitter || existingSocials?.twitter || '';
    let pagesScanned = 1;

    const [hasSitemap, hasRobots] = await Promise.all([
      safeCheckEndpointExists(`${targetUrl.origin}/sitemap.xml`),
      safeCheckEndpointExists(`${targetUrl.origin}/robots.txt`),
    ]);

    const candidateSubpages = [
      ...homeData.contactLinks.slice(0, 2),
      `${targetUrl.origin}/contact`,
      `${targetUrl.origin}/mentions-legales`,
    ];
    const visited = new Set<string>([home.finalUrl, targetUrl.toString()]);

    for (const sub of candidateSubpages) {
      if (pagesScanned >= 3) break;
      if (visited.has(sub)) continue;
      visited.add(sub);
      try {
        const subUrl = await assertSafePublicUrl(sub);
        const subRes = await safeFetchHtml(subUrl);
        if (!subRes) continue;
        pagesScanned++;
        const subData = extractContactsFromHtml(subRes.html, new URL(subRes.finalUrl));
        subData.emails.forEach((e) => allEmails.add(e));
        if (!whatsapp && subData.whatsapp) whatsapp = subData.whatsapp;
        if (!linkedin && subData.linkedin) linkedin = subData.linkedin;
        if (!instagram && subData.instagram) instagram = subData.instagram;
        if (!facebook && subData.facebook) facebook = subData.facebook;
        if (!twitter && subData.twitter) twitter = subData.twitter;
      } catch {
        // Ignore subpage fetch failure
      }
    }

    if (!whatsapp) {
      whatsapp = deriveWhatsappFromPhone(phone);
    }

    const cmsInfo = detectCmsAndAge($home, home.html, home.headers);
    const seoInfo = analyzeSeo($home, home.finalUrl, home.ttfbMs, hasSitemap, hasRobots);
    const socialCross = await crossReferenceSocialProfiles(home.html, {
      linkedin,
      instagram,
      facebook,
      twitter,
    });

    const sortedEmails = rankEmails(Array.from(allEmails), targetUrl.hostname).slice(0, 10);

    res.json({
      email: sortedEmails[0] || '',
      extraEmails: sortedEmails.slice(1),
      whatsapp,
      linkedin,
      instagram,
      facebook,
      twitter,
      siteSummary: homeData.siteSummary,
      pagesScanned,
      siteAudit: {
        cms: cmsInfo.cms,
        cmsVersion: cmsInfo.cmsVersion,
        cmsOutdated: cmsInfo.cmsOutdated,
        seoScore: seoInfo.seoScore,
        seoIssues: seoInfo.seoIssues,
        siteYear: cmsInfo.siteYear,
        socialFollowers: socialCross.socialFollowers,
        socialActivity: socialCross.socialActivity,
        linkedinDetails: socialCross.linkedinDetails,
      },
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Erreur lors de l’enrichissement.';
    res.status(400).json({ error: message });
  }
});

// ============================================================================
// DATA.GOUV / ANNUAIRE DES ENTREPRISES + OPEN GRAPH + DIRIGEANTS + DNS MX
// ============================================================================

const LEGAL_FORM_LABELS: Record<string, string> = {
  '1000': 'Entrepreneur individuel (EI)',
  '5202': 'SNC',
  '5410': 'SARL',
  '5498': 'EURL (SARL unipersonnelle)',
  '5499': 'SARL',
  '5510': 'SA à conseil d’administration',
  '5599': 'SA',
  '5710': 'SAS',
  '5720': 'SASU',
  '5800': 'SE (Société européenne)',
  '6540': 'SCI',
  '6599': 'Société civile',
  '9220': 'Association déclarée',
};

const EMPLOYEE_RANGE_LABELS: Record<string, string> = {
  NN: 'Non employeur',
  '00': '0 salarié',
  '01': '1 ou 2 salariés',
  '02': '3 à 5 salariés',
  '03': '6 à 9 salariés',
  '11': '10 à 19 salariés',
  '12': '20 à 49 salariés',
  '21': '50 à 99 salariés',
  '22': '100 à 199 salariés',
  '31': '200 à 249 salariés',
  '32': '250 à 499 salariés',
  '41': '500 à 999 salariés',
  '42': '1 000 à 1 999 salariés',
  '51': '2 000 à 4 999 salariés',
  '52': '5 000 à 9 999 salariés',
  '53': '10 000 salariés et plus',
};

function sanitizeHttpUrl(raw?: string): string {
  if (!raw || typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!/^https?:\/\//i.test(trimmed)) return '';
  try {
    const u = new URL(trimmed);
    return u.toString().slice(0, 500);
  } catch {
    return '';
  }
}

function normalizeFrenchToken(input: string): string {
  return input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

function formatNameCase(input: string): string {
  return input
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
    .join(' ');
}

interface RawAnnuaireDirigeant {
  nom?: string;
  prenoms?: string;
  qualite?: string;
  type_dirigeant?: string;
  denomination?: string;
}

interface RawAnnuaireItem {
  siren?: string;
  nom_complet?: string;
  nom_raison_sociale?: string;
  nature_juridique?: string;
  activite_principale?: string;
  libelle_activite_principale?: string;
  date_creation?: string;
  tranche_effectif_salarie?: string;
  etat_administratif?: string;
  siege?: {
    siret?: string;
    adresse?: string;
    code_postal?: string;
    libelle_commune?: string;
    latitude?: string | number;
    longitude?: string | number;
    activite_principale?: string;
  };
  dirigeants?: RawAnnuaireDirigeant[];
  finances?: Record<string, { ca?: number; resultat_net?: number }>;
  complements?: {
    est_rge?: boolean;
    est_qualiopi?: boolean;
    est_ess?: boolean;
    est_bio?: boolean;
    est_societe_mission?: boolean;
  };
}

function mapAnnuaireResult(item: RawAnnuaireItem) {
  const siren = item.siren || '';
  const siret = item.siege?.siret || '';
  const companyName = (item.nom_complet || item.nom_raison_sociale || 'Entreprise').trim();
  const njCode = item.nature_juridique || '';
  const legalForm = LEGAL_FORM_LABELS[njCode] || (njCode ? `Code juridique ${njCode}` : '');
  const nafCode = item.activite_principale || item.siege?.activite_principale || '';
  const nafLabel = item.libelle_activite_principale || '';
  const creationDate = item.date_creation || '';
  const empCode = item.tranche_effectif_salarie || '';
  const employeeRange = EMPLOYEE_RANGE_LABELS[empCode] || '';

  let revenue = 0;
  let netIncome = 0;
  let revenueYear = '';
  if (item.finances && typeof item.finances === 'object') {
    const years = Object.keys(item.finances).sort((a, b) => b.localeCompare(a));
    if (years.length > 0) {
      const latest = item.finances[years[0]];
      revenueYear = years[0];
      revenue = typeof latest?.ca === 'number' ? latest.ca : 0;
      netIncome = typeof latest?.resultat_net === 'number' ? latest.resultat_net : 0;
    }
  }

  const labels: string[] = [];
  if (item.complements?.est_rge) labels.push('RGE');
  if (item.complements?.est_qualiopi) labels.push('Qualiopi');
  if (item.complements?.est_ess) labels.push('ESS');
  if (item.complements?.est_bio) labels.push('Bio');
  if (item.complements?.est_societe_mission) labels.push('Société à mission');

  const rawDirs = Array.isArray(item.dirigeants) ? item.dirigeants : [];
  const physicalDirs = rawDirs.filter((d) => d.type_dirigeant !== 'personne morale' && (d.nom || d.prenoms));
  const fallbackDirs = physicalDirs.length > 0 ? physicalDirs : rawDirs;

  const allDirectors = fallbackDirs.slice(0, 6).map((d) => {
    const firstToken = (d.prenoms || '').trim().split(/[\s,]+/)[0] || '';
    const firstName = formatNameCase(firstToken);
    const lastName = formatNameCase(d.nom || d.denomination || '');
    const fullName = [firstName, lastName].filter(Boolean).join(' ').trim();
    return {
      fullName,
      firstName,
      lastName,
      role: (d.qualite || (d.type_dirigeant === 'personne morale' ? 'Personne morale dirigeante' : 'Dirigeant')).trim(),
    };
  }).filter((d) => d.fullName);

  const primaryDir = allDirectors[0] || { fullName: '', firstName: '', lastName: '', role: '' };

  return {
    siren,
    siret,
    companyName,
    legalForm,
    nafCode,
    nafLabel,
    creationDate,
    employeeRange,
    revenue,
    netIncome,
    revenueYear,
    address: item.siege?.adresse || '',
    postalCode: item.siege?.code_postal || '',
    city: formatNameCase(item.siege?.libelle_commune || ''),
    lat: Number(item.siege?.latitude) || 0,
    lng: Number(item.siege?.longitude) || 0,
    labels,
    directorName: primaryDir.fullName,
    directorFirstName: primaryDir.firstName,
    directorLastName: primaryDir.lastName,
    directorRole: primaryDir.role,
    allDirectors,
  };
}

async function queryAnnuaireEntreprises(params: {
  q?: string;
  departement?: string;
  codePostal?: string;
  nafCode?: string;
  trancheEffectif?: string;
  onlyActive?: boolean;
  estRge?: boolean;
  estQualiopi?: boolean;
  page?: number;
  perPage?: number;
}) {
  const url = new URL('https://recherche-entreprises.api.gouv.fr/search');
  if (params.q?.trim()) url.searchParams.set('q', params.q.trim());
  if (params.departement?.trim()) url.searchParams.set('departement', params.departement.trim());
  if (params.codePostal?.trim()) url.searchParams.set('code_postal', params.codePostal.trim());
  if (params.nafCode?.trim()) url.searchParams.set('activite_principale', params.nafCode.trim());
  if (params.trancheEffectif?.trim()) {
    url.searchParams.set('tranche_effectif_salarie', params.trancheEffectif.trim());
  }
  if (params.onlyActive !== false) url.searchParams.set('etat_administratif', 'A');
  if (params.estRge) url.searchParams.set('est_rge', 'true');
  if (params.estQualiopi) url.searchParams.set('est_qualiopi', 'true');
  url.searchParams.set('page', String(Math.max(1, params.page || 1)));
  url.searchParams.set('per_page', String(Math.min(25, Math.max(1, params.perPage || 15))));

  const res = await fetch(url.toString(), {
    headers: {
      Accept: 'application/json',
      'User-Agent': 'ProspecMap/1.0',
    },
    signal: AbortSignal.timeout(7000),
  });

  if (!res.ok) {
    throw new Error(`API Annuaire des Entreprises (${res.status})`);
  }

  const data = (await res.json()) as {
    results?: RawAnnuaireItem[];
    total_results?: number;
    page?: number;
    total_pages?: number;
  };

  return {
    results: (data.results || []).map(mapAnnuaireResult),
    totalResults: data.total_results || 0,
    page: data.page || 1,
    totalPages: data.total_pages || 1,
  };
}

function pickBestAnnuaireMatch(
  results: ReturnType<typeof mapAnnuaireResult>[],
  companyName: string,
  city?: string,
  postalCode?: string
) {
  if (!results.length) return null;
  const targetName = normalizeFrenchToken(companyName);
  const targetCity = normalizeFrenchToken(city || '');
  const targetZip = (postalCode || '').trim();

  let best = results[0];
  let bestScore = -1;

  for (const r of results) {
    let s = 0;
    const rName = normalizeFrenchToken(r.companyName);
    const rCity = normalizeFrenchToken(r.city);
    if (rName === targetName) s += 40;
    else if (rName.includes(targetName) || targetName.includes(rName)) s += 25;
    if (targetZip && r.postalCode === targetZip) s += 30;
    if (targetCity && rCity && (rCity === targetCity || rCity.includes(targetCity))) s += 20;
    if (r.directorName) s += 10;
    if (s > bestScore) {
      bestScore = s;
      best = r;
    }
  }
  return best;
}

function extractOpenGraphAndSchema(html: string) {
  const $ = cheerio.load(html);
  const ogTitle = ($('meta[property="og:title"]').attr('content') || '').trim().slice(0, 200);
  const ogDesc = ($('meta[property="og:description"]').attr('content') || '').trim().slice(0, 400);
  const ogSiteName = ($('meta[property="og:site_name"]').attr('content') || '').trim().slice(0, 120);
  const ogType = ($('meta[property="og:type"]').attr('content') || '').trim().slice(0, 80);
  const ogImageRaw = ($('meta[property="og:image"]').attr('content') || '').trim();
  const ogImage = sanitizeHttpUrl(ogImageRaw);

  const schemaFounders: string[] = [];
  const schemaPhones: string[] = [];
  const schemaEmails: string[] = [];

  $('script[type="application/ld+json"]').each((_, el) => {
    try {
      const raw = $(el).html();
      if (!raw) return;
      const parsed = JSON.parse(raw) as unknown;
      const items = Array.isArray(parsed) ? parsed : [parsed];
      for (const obj of items) {
        if (!obj || typeof obj !== 'object') continue;
        const rec = obj as Record<string, unknown>;
        const founderVal = rec.founder || rec.founders || rec.author;
        const founderList = Array.isArray(founderVal) ? founderVal : founderVal ? [founderVal] : [];
        for (const f of founderList) {
          if (typeof f === 'string' && f.trim()) {
            schemaFounders.push(f.trim().slice(0, 100));
          } else if (f && typeof f === 'object' && typeof (f as { name?: string }).name === 'string') {
            schemaFounders.push(String((f as { name: string }).name).trim().slice(0, 100));
          }
        }
        if (typeof rec.email === 'string' && rec.email.includes('@')) {
          schemaEmails.push(rec.email.replace(/^mailto:/i, '').trim().toLowerCase());
        }
        if (typeof rec.telephone === 'string' && rec.telephone.trim()) {
          schemaPhones.push(rec.telephone.trim());
        }
      }
    } catch {
      // Ignore invalid JSON-LD
    }
  });

  return {
    openGraph: {
      title: ogTitle,
      description: ogDesc,
      siteName: ogSiteName,
      type: ogType,
      image: ogImage,
      schemaFounders: Array.from(new Set(schemaFounders)).slice(0, 5),
    },
    schemaEmails: Array.from(new Set(schemaEmails)),
    schemaPhones: Array.from(new Set(schemaPhones)),
  };
}

const FREE_EMAIL_PROVIDERS = new Set([
  'gmail.com',
  'yahoo.fr',
  'yahoo.com',
  'hotmail.fr',
  'hotmail.com',
  'outlook.fr',
  'outlook.com',
  'orange.fr',
  'wanadoo.fr',
  'free.fr',
  'sfr.fr',
  'laposte.net',
  'icloud.com',
  'live.fr',
]);

async function checkDomainMx(domain: string): Promise<{ mxValid: boolean; mxProvider: string }> {
  if (!domain || FREE_EMAIL_PROVIDERS.has(domain)) {
    return { mxValid: false, mxProvider: '' };
  }
  try {
    const records = await Promise.race([
      dns.resolveMx(domain),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('MX timeout')), 2500)),
    ]);
    if (!records || records.length === 0) {
      return { mxValid: false, mxProvider: '' };
    }
    const sorted = [...records].sort((a, b) => a.priority - b.priority);
    const ex = (sorted[0]?.exchange || '').toLowerCase();
    let provider = ex;
    if (ex.includes('google') || ex.includes('gmail')) provider = 'Google Workspace';
    else if (ex.includes('outlook.com') || ex.includes('protection.outlook')) provider = 'Microsoft 365';
    else if (ex.includes('ovh')) provider = 'OVHcloud';
    else if (ex.includes('ionos') || ex.includes('1and1')) provider = 'IONOS';
    else if (ex.includes('infomaniak')) provider = 'Infomaniak';
    else if (ex.includes('gandi')) provider = 'Gandi';
    else if (ex.includes('zoho')) provider = 'Zoho Mail';
    else if (ex.includes('proton')) provider = 'Proton Mail';
    return { mxValid: true, mxProvider: provider.slice(0, 80) };
  } catch {
    return { mxValid: false, mxProvider: '' };
  }
}

function buildDirectorEmailIntelligence(params: {
  domain: string;
  firstName: string;
  lastName: string;
  scrapedEmails: string[];
  mxValid: boolean;
}) {
  const cleanDomain = params.domain.replace(/^www\./, '').toLowerCase();
  const f = normalizeFrenchToken(params.firstName);
  const l = normalizeFrenchToken(params.lastName);

  // 1. Check if scraped emails already match the director's name
  if (l.length >= 2) {
    const directMatch = params.scrapedEmails.find((em) => {
      const local = normalizeFrenchToken(em.split('@')[0] || '');
      return local.includes(l) || (f.length >= 3 && local.includes(f) && local.includes(l.charAt(0)));
    });
    if (directMatch) {
      return {
        directorEmail: directMatch,
        emailConfidence: 'verifie_site' as const,
        emailCandidates: [directMatch],
      };
    }
  }

  // 2. If domain is usable and we have director first & last name, infer French B2B patterns
  if (cleanDomain && !FREE_EMAIL_PROVIDERS.has(cleanDomain) && f && l) {
    // Detect pattern style from existing nominal emails on the domain
    let preferredStyle: 'first.last' | 'f.last' | 'first' | 'last' = 'first.last';
    for (const em of params.scrapedEmails) {
      const [local, dom] = em.split('@');
      if (dom !== cleanDomain) continue;
      if (/^[a-z]\.[a-z]{2,}$/.test(local)) {
        preferredStyle = 'f.last';
        break;
      }
      if (/^[a-z]{2,}\.[a-z]{2,}$/.test(local)) {
        preferredStyle = 'first.last';
        break;
      }
    }

    const baseCandidates = [
      `${f}.${l}@${cleanDomain}`,
      `${f.charAt(0)}.${l}@${cleanDomain}`,
      `${f}@${cleanDomain}`,
      `${f.charAt(0)}${l}@${cleanDomain}`,
      `${l}@${cleanDomain}`,
    ];

    if (preferredStyle === 'f.last') {
      baseCandidates.sort((a, b) => (a.startsWith(`${f.charAt(0)}.`) ? -1 : b.startsWith(`${f.charAt(0)}.`) ? 1 : 0));
    }

    const uniqueCandidates = Array.from(new Set(baseCandidates));
    const hasGeneric = params.scrapedEmails.length > 0;

    return {
      directorEmail: params.mxValid ? uniqueCandidates[0] : params.scrapedEmails[0] || '',
      emailConfidence: params.mxValid
        ? ('deduit_mx' as const)
        : hasGeneric
        ? ('generique' as const)
        : ('inconnu' as const),
      emailCandidates: uniqueCandidates,
    };
  }

  // 3. Fallback to generic scraped email
  if (params.scrapedEmails.length > 0) {
    return {
      directorEmail: params.scrapedEmails[0],
      emailConfidence: 'generique' as const,
      emailCandidates: params.scrapedEmails.slice(0, 4),
    };
  }

  return {
    directorEmail: '',
    emailConfidence: 'inconnu' as const,
    emailCandidates: [] as string[],
  };
}

async function discoverWebAndLinkedInViaSearch(params: {
  companyName: string;
  city: string;
  siren?: string;
  directorName?: string;
  existingWebsite?: string;
  existingLinkedIn?: string;
}): Promise<{
  website: string;
  companyLinkedIn: string;
  directorLinkedIn: string;
  foundEmail: string;
  foundPhone: string;
}> {
  if (!process.env.GEMINI_API_KEY) {
    return { website: '', companyLinkedIn: '', directorLinkedIn: '', foundEmail: '', foundPhone: '' };
  }

  try {
    const prompt = `Recherche sur le web public français les informations exactes pour cette entreprise :
- Raison sociale : ${params.companyName}
- Ville : ${params.city || 'France'}
${params.siren ? `- SIREN : ${params.siren}` : ''}
${params.directorName ? `- Dirigeant officiel : ${params.directorName}` : ''}
${params.existingWebsite ? `- Site web déjà connu : ${params.existingWebsite}` : '- Site web officiel inconnu : cherche le site web officiel de cette entreprise.'}
${!params.existingLinkedIn ? '- Cherche la page LinkedIn de l entreprise (/company/...) ET le profil LinkedIn personnel du dirigeant (/in/...).' : ''}

Règles strictes :
- Retourne UNIQUEMENT des URLs réelles trouvées dans les résultats de recherche (n'invente jamais d'URL ni d'email).
- Réponds en JSON pur sans markdown avec exactement ces clés :
{"website":"","companyLinkedIn":"","directorLinkedIn":"","foundEmail":"","foundPhone":""}`;

    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: prompt,
      config: {
        tools: [{ googleSearch: {} }],
      },
    });

    const rawText = (response.text || '').trim();
    const jsonMatch = rawText.match(/\{[\s\S]*\}/);
    let parsed: Record<string, string> = {};
    if (jsonMatch) {
      try {
        parsed = JSON.parse(jsonMatch[0]) as Record<string, string>;
      } catch {
        parsed = {};
      }
    }

    // Also inspect groundingChunks to confirm real URLs
    const chunks = response.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
    const chunkUrls = chunks
      .map((c) => (c as { web?: { uri?: string } }).web?.uri || '')
      .filter((u) => /^https?:\/\//i.test(u));

    let website = sanitizeHttpUrl(parsed.website);
    let companyLinkedIn = sanitizeHttpUrl(parsed.companyLinkedIn);
    let directorLinkedIn = sanitizeHttpUrl(parsed.directorLinkedIn);

    for (const u of chunkUrls) {
      const low = u.toLowerCase();
      if (!directorLinkedIn && low.includes('linkedin.com/in/')) {
        directorLinkedIn = u.split('?')[0];
      } else if (!companyLinkedIn && low.includes('linkedin.com/company/')) {
        companyLinkedIn = u.split('?')[0];
      } else if (
        !website &&
        !low.includes('linkedin.com') &&
        !low.includes('societe.com') &&
        !low.includes('pappers.fr') &&
        !low.includes('annuaire-entreprises.data.gouv.fr') &&
        !low.includes('pagesjaunes.fr') &&
        !low.includes('verif.com') &&
        !low.includes('infogreffe.fr')
      ) {
        try {
          const parsedUrl = new URL(u);
          website = parsedUrl.origin;
        } catch {
          // ignore
        }
      }
    }

    // Filter out aggregator domains if Gemini accidentally placed them as company website
    if (website) {
      const lowW = website.toLowerCase();
      if (
        lowW.includes('pappers.fr') ||
        lowW.includes('societe.com') ||
        lowW.includes('annuaire-entreprises.data.gouv.fr') ||
        lowW.includes('pagesjaunes.fr') ||
        lowW.includes('infogreffe.fr') ||
        lowW.includes('linkedin.com') ||
        lowW.includes('facebook.com')
      ) {
        website = '';
      }
    }

    const foundEmail =
      typeof parsed.foundEmail === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(parsed.foundEmail.trim())
        ? parsed.foundEmail.trim().toLowerCase()
        : '';
    const foundPhone =
      typeof parsed.foundPhone === 'string' && parsed.foundPhone.replace(/\D/g, '').length >= 9
        ? parsed.foundPhone.trim().slice(0, 30)
        : '';

    return { website, companyLinkedIn, directorLinkedIn, foundEmail, foundPhone };
  } catch {
    return { website: '', companyLinkedIn: '', directorLinkedIn: '', foundEmail: '', foundPhone: '' };
  }
}

app.post('/api/opendata/search', verifyFirebaseAuth, async (req: AuthenticatedRequest, res: Response) => {
  const {
    q = '',
    departement = '',
    codePostal = '',
    nafCode = '',
    trancheEffectif = '',
    onlyActive = true,
    estRge = false,
    estQualiopi = false,
    page = 1,
    perPage = 15,
  } = req.body as {
    q?: string;
    departement?: string;
    codePostal?: string;
    nafCode?: string;
    trancheEffectif?: string;
    onlyActive?: boolean;
    estRge?: boolean;
    estQualiopi?: boolean;
    page?: number;
    perPage?: number;
  };

  if (!q.trim() && !nafCode.trim() && !departement.trim() && !codePostal.trim()) {
    res.status(400).json({ error: 'Saisissez un mot-clé, un code NAF ou une zone géographique.' });
    return;
  }

  try {
    const data = await queryAnnuaireEntreprises({
      q,
      departement,
      codePostal,
      nafCode,
      trancheEffectif,
      onlyActive,
      estRge,
      estQualiopi,
      page,
      perPage,
    });
    res.json(data);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Erreur lors de la requête Data.gouv.';
    res.status(502).json({ error: message });
  }
});

app.post('/api/opendata/cross-reference', verifyFirebaseAuth, async (req: AuthenticatedRequest, res: Response) => {
  const {
    companyName = '',
    city = '',
    postalCode = '',
    siren = '',
    website = '',
    phone = '',
    email = '',
    directorName = '',
    existingSocials = {},
    useWebSearch = true,
  } = req.body as {
    companyName?: string;
    city?: string;
    postalCode?: string;
    siren?: string;
    website?: string;
    phone?: string;
    email?: string;
    directorName?: string;
    existingSocials?: { linkedin?: string; instagram?: string; facebook?: string; twitter?: string };
    useWebSearch?: boolean;
  };

  if (!companyName.trim() && !siren.trim()) {
    res.status(400).json({ error: 'Nom d’entreprise ou SIREN requis.' });
    return;
  }

  try {
    // 1. Query Data.gouv Annuaire des Entreprises
    let annuaireMatch: ReturnType<typeof mapAnnuaireResult> | null = null;
    try {
      const searchQ = siren.trim() || `${companyName.trim()} ${city.trim()}`.trim();
      const annuaireRes = await queryAnnuaireEntreprises({
        q: searchQ,
        onlyActive: false,
        perPage: 5,
      });
      annuaireMatch = pickBestAnnuaireMatch(annuaireRes.results, companyName, city, postalCode);
    } catch {
      // Continue even if Annuaire lookup fails temporarily
    }

    const effectiveDirectorName = annuaireMatch?.directorName || directorName.trim();
    const effectiveDirectorFirst =
      annuaireMatch?.directorFirstName || formatNameCase(effectiveDirectorName.split(/\s+/)[0] || '');
    const effectiveDirectorLast =
      annuaireMatch?.directorLastName ||
      formatNameCase(effectiveDirectorName.split(/\s+/).slice(1).join(' '));

    let resolvedWebsite = sanitizeHttpUrl(website);
    let linkedin = sanitizeHttpUrl(existingSocials.linkedin);
    let instagram = sanitizeHttpUrl(existingSocials.instagram);
    let facebook = sanitizeHttpUrl(existingSocials.facebook);
    let twitter = sanitizeHttpUrl(existingSocials.twitter);
    let directorLinkedIn = '';
    let resolvedPhone = phone.trim();

    // 2. Web + LinkedIn Dirigeant Cross-Reference (when website or director LinkedIn missing)
    let searchDiscoveredEmail = '';
    if (useWebSearch && (!resolvedWebsite || (effectiveDirectorName && !directorLinkedIn))) {
      const webHints = await discoverWebAndLinkedInViaSearch({
        companyName: annuaireMatch?.companyName || companyName,
        city: annuaireMatch?.city || city,
        siren: annuaireMatch?.siren || siren,
        directorName: effectiveDirectorName,
        existingWebsite: resolvedWebsite,
        existingLinkedIn: linkedin,
      });
      if (!resolvedWebsite && webHints.website) resolvedWebsite = webHints.website;
      if (!linkedin && webHints.companyLinkedIn) linkedin = webHints.companyLinkedIn;
      if (webHints.directorLinkedIn) directorLinkedIn = webHints.directorLinkedIn;
      if (!resolvedPhone && webHints.foundPhone) resolvedPhone = webHints.foundPhone;
      if (webHints.foundEmail) searchDiscoveredEmail = webHints.foundEmail;
    }

    // 3. Website Scrape + Open Graph + Schema.org + Site Audit
    const allEmails = new Set<string>();
    if (email.trim()) allEmails.add(email.trim().toLowerCase());
    if (searchDiscoveredEmail) allEmails.add(searchDiscoveredEmail);

    let whatsapp = '';
    let siteSummary = '';
    let openGraph = {
      title: '',
      description: '',
      siteName: '',
      type: '',
      image: '',
      schemaFounders: [] as string[],
    };
    let siteAudit = {
      cms: resolvedWebsite ? 'Site web' : 'Aucun site web',
      cmsVersion: '',
      cmsOutdated: false,
      seoScore: 0,
      seoIssues: resolvedWebsite ? ([] as string[]) : ['Aucun site web détecté'],
      siteYear: 0,
      socialFollowers: 0,
      socialActivity: 'inconnu' as 'inconnu' | 'inactif' | 'faible' | 'actif',
      linkedinDetails: '',
    };
    let domain = '';

    if (resolvedWebsite) {
      try {
        const targetUrl = await assertSafePublicUrl(resolvedWebsite);
        domain = targetUrl.hostname.replace(/^www\./, '').toLowerCase();
        const home = await safeFetchHtml(targetUrl);

        if (home) {
          const $home = cheerio.load(home.html);
          const homeData = extractContactsFromHtml(home.html, new URL(home.finalUrl));
          const ogAndSchema = extractOpenGraphAndSchema(home.html);
          openGraph = ogAndSchema.openGraph;
          ogAndSchema.schemaEmails.forEach((e) => allEmails.add(e));
          if (!resolvedPhone && ogAndSchema.schemaPhones[0]) resolvedPhone = ogAndSchema.schemaPhones[0];

          homeData.emails.forEach((e) => allEmails.add(e));
          if (homeData.whatsapp) whatsapp = homeData.whatsapp;
          if (!linkedin && homeData.linkedin) {
            if (homeData.linkedin.toLowerCase().includes('linkedin.com/in/')) {
              directorLinkedIn = directorLinkedIn || homeData.linkedin;
            } else {
              linkedin = homeData.linkedin;
            }
          }
          if (!instagram && homeData.instagram) instagram = homeData.instagram;
          if (!facebook && homeData.facebook) facebook = homeData.facebook;
          if (!twitter && homeData.twitter) twitter = homeData.twitter;
          siteSummary = homeData.siteSummary || ogAndSchema.openGraph.description;

          const [hasSitemap, hasRobots] = await Promise.all([
            safeCheckEndpointExists(`${targetUrl.origin}/sitemap.xml`),
            safeCheckEndpointExists(`${targetUrl.origin}/robots.txt`),
          ]);

          let pagesScanned = 1;
          const candidateSubpages = [
            ...homeData.contactLinks.slice(0, 2),
            `${targetUrl.origin}/mentions-legales`,
            `${targetUrl.origin}/contact`,
          ];
          const visited = new Set<string>([home.finalUrl, targetUrl.toString()]);
          for (const sub of candidateSubpages) {
            if (pagesScanned >= 3) break;
            if (visited.has(sub)) continue;
            visited.add(sub);
            try {
              const subUrl = await assertSafePublicUrl(sub);
              const subRes = await safeFetchHtml(subUrl);
              if (!subRes) continue;
              pagesScanned++;
              const subData = extractContactsFromHtml(subRes.html, new URL(subRes.finalUrl));
              subData.emails.forEach((e) => allEmails.add(e));
              if (!whatsapp && subData.whatsapp) whatsapp = subData.whatsapp;
              if (!directorLinkedIn && subData.linkedin?.toLowerCase().includes('linkedin.com/in/')) {
                directorLinkedIn = subData.linkedin;
              } else if (!linkedin && subData.linkedin) {
                linkedin = subData.linkedin;
              }
            } catch {
              // ignore subpage errors
            }
          }

          const cmsInfo = detectCmsAndAge($home, home.html, home.headers);
          const seoInfo = analyzeSeo($home, home.finalUrl, home.ttfbMs, hasSitemap, hasRobots);
          const socialCross = await crossReferenceSocialProfiles(home.html, {
            linkedin: linkedin || directorLinkedIn,
            instagram,
            facebook,
            twitter,
          });
          siteAudit = {
            cms: cmsInfo.cms,
            cmsVersion: cmsInfo.cmsVersion,
            cmsOutdated: cmsInfo.cmsOutdated,
            seoScore: seoInfo.seoScore,
            seoIssues: seoInfo.seoIssues,
            siteYear: cmsInfo.siteYear,
            socialFollowers: socialCross.socialFollowers,
            socialActivity: socialCross.socialActivity,
            linkedinDetails: socialCross.linkedinDetails,
          };
        }
      } catch {
        // Website unreachable or blocked; still keep Open Data & LinkedIn hints
      }
    }

    if (!whatsapp && resolvedPhone) {
      whatsapp = deriveWhatsappFromPhone(resolvedPhone);
    }

    // 4. DNS MX & Dirigeant Email Discovery
    const sortedEmails = rankEmails(Array.from(allEmails), domain).slice(0, 10);
    const mxInfo = domain ? await checkDomainMx(domain) : { mxValid: false, mxProvider: '' };
    const finalDirName = effectiveDirectorName || openGraph.schemaFounders[0] || '';
    const finalDirFirst = effectiveDirectorFirst || formatNameCase(finalDirName.split(/\s+/)[0] || '');
    const finalDirLast =
      effectiveDirectorLast || formatNameCase(finalDirName.split(/\s+/).slice(1).join(' '));

    const emailIntel = buildDirectorEmailIntelligence({
      domain,
      firstName: finalDirFirst,
      lastName: finalDirLast,
      scrapedEmails: sortedEmails,
      mxValid: mxInfo.mxValid,
    });

    const linkedinKeywords = [finalDirName, annuaireMatch?.companyName || companyName]
      .filter(Boolean)
      .join(' ');
    const directorLinkedInSearchUrl = linkedinKeywords
      ? `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(linkedinKeywords)}`
      : '';

    const primaryEmail =
      emailIntel.emailConfidence === 'verifie_site'
        ? emailIntel.directorEmail
        : sortedEmails[0] || emailIntel.directorEmail || '';

    res.json({
      website: resolvedWebsite,
      phone: resolvedPhone,
      email: primaryEmail,
      extraEmails: Array.from(new Set([...sortedEmails, ...emailIntel.emailCandidates])).filter(
        (e) => e !== primaryEmail
      ).slice(0, 10),
      whatsapp,
      linkedin,
      instagram,
      facebook,
      twitter,
      siteSummary,
      siteAudit,
      openData: {
        siren: annuaireMatch?.siren || siren || '',
        siret: annuaireMatch?.siret || '',
        legalForm: annuaireMatch?.legalForm || '',
        nafCode: annuaireMatch?.nafCode || '',
        nafLabel: annuaireMatch?.nafLabel || '',
        creationDate: annuaireMatch?.creationDate || '',
        employeeRange: annuaireMatch?.employeeRange || '',
        revenue: annuaireMatch?.revenue || 0,
        netIncome: annuaireMatch?.netIncome || 0,
        revenueYear: annuaireMatch?.revenueYear || '',
        labels: annuaireMatch?.labels || [],
        directorName: finalDirName,
        directorFirstName: finalDirFirst,
        directorLastName: finalDirLast,
        directorRole: annuaireMatch?.directorRole || (finalDirName ? 'Dirigeant' : ''),
        directorLinkedIn,
        directorLinkedInSearchUrl,
        directorEmail: emailIntel.directorEmail,
        emailConfidence: emailIntel.emailConfidence,
        emailCandidates: emailIntel.emailCandidates,
        mxValid: mxInfo.mxValid,
        mxProvider: mxInfo.mxProvider,
        allDirectors: annuaireMatch?.allDirectors || [],
        openGraph,
        matchedAt: new Date().toISOString(),
      },
      annuaireCompany: annuaireMatch,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Erreur lors du croisement Open Data.';
    res.status(500).json({ error: message });
  }
});

function analyzeSpamRisk(subject: string, body: string, includeUnsubscribe: boolean) {
  const warnings: string[] = [];
  let score = 100;

  const combined = `${subject} ${body}`.toLowerCase();
  const spamTriggers = [
    'gratuit',
    '100%',
    'urgent',
    'offre exceptionnelle',
    'cliquez ici',
    'argent facile',
    'garanti sans risque',
    'promotion limitée',
    'free',
    'act now',
  ];

  const foundTriggers = spamTriggers.filter((t) => combined.includes(t));
  if (foundTriggers.length > 0) {
    score -= foundTriggers.length * 12;
    warnings.push(`Mots sensibles détectés : ${foundTriggers.join(', ')}`);
  }

  const exclamations = (subject + body).match(/!/g)?.length || 0;
  if (exclamations > 1) {
    score -= 10;
    warnings.push('Trop de points d’exclamation (préférez 0 ou 1 maximum).');
  }

  if (subject === subject.toUpperCase() && subject.length > 5) {
    score -= 18;
    warnings.push('Objet entièrement en majuscules.');
  }

  if (subject.length > 65) {
    score -= 8;
    warnings.push('Objet un peu long (> 65 caractères), risque de troncature mobile.');
  }

  const urlCount = (body.match(/https?:\/\//gi) || []).length;
  if (urlCount > 1) {
    score -= (urlCount - 1) * 12;
    warnings.push('Plusieurs liens détectés : en prospection froide, limitez à 0 ou 1 lien.');
  }

  const wordCount = body.trim().split(/\s+/).filter(Boolean).length;
  if (wordCount > 180) {
    score -= 8;
    warnings.push(`Message long (${wordCount} mots) : visez 60 à 140 mots pour maximiser les réponses.`);
  }

  if (!includeUnsubscribe && !combined.includes('ne plus') && !combined.includes('désinscrire') && !combined.includes('pas intéressé')) {
    score -= 6;
    warnings.push('Ajoutez une phrase courtoise de désinscription pour préserver votre réputation Gmail.');
  }

  return {
    score: Math.max(0, Math.min(100, score)),
    warnings,
  };
}

app.post('/api/ai/generate-email', verifyFirebaseAuth, async (req: AuthenticatedRequest, res: Response) => {
  const {
    prospect,
    offerContext,
    senderName,
    senderRole,
    tone,
    stepNumber,
    stepObjective,
    includeUnsubscribe,
    previousSubject,
  } = req.body as {
    prospect?: {
      companyName?: string;
      category?: string;
      city?: string;
      rating?: number;
      reviewCount?: number;
      website?: string;
      siteSummary?: string;
      siteAudit?: {
        cms?: string;
        cmsVersion?: string;
        cmsOutdated?: boolean;
        seoScore?: number;
        seoIssues?: string[];
        siteYear?: number;
        socialFollowers?: number;
        socialActivity?: string;
        linkedinDetails?: string;
      };
      scoring?: {
        score?: number;
        matchedProduct?: string;
        reasons?: string[];
      };
      openData?: {
        siren?: string;
        legalForm?: string;
        nafLabel?: string;
        creationDate?: string;
        employeeRange?: string;
        directorName?: string;
        directorRole?: string;
        openGraph?: {
          title?: string;
          description?: string;
        };
      };
    };
    offerContext?: string;
    senderName?: string;
    senderRole?: string;
    tone?: string;
    stepNumber?: number;
    stepObjective?: string;
    includeUnsubscribe?: boolean;
    previousSubject?: string;
  };

  if (!prospect?.companyName) {
    res.status(400).json({ error: 'Données du prospect manquantes.' });
    return;
  }

  try {
    const stepIdx = stepNumber || 1;
    const auditLines: string[] = [];
    if (prospect.openData) {
      const od = prospect.openData;
      if (od.directorName) {
        auditLines.push(`- Dirigeant officiel (Data.gouv) : ${od.directorName}${od.directorRole ? ` (${od.directorRole})` : ''}`);
      }
      if (od.legalForm || od.employeeRange || od.creationDate) {
        auditLines.push(
          `- Profil légal : ${[od.legalForm, od.employeeRange, od.creationDate ? `créée en ${od.creationDate.slice(0, 4)}` : '']
            .filter(Boolean)
            .join(' · ')}`
        );
      }
      if (od.openGraph?.description) {
        auditLines.push(`- Positionnement Open Graph du site : ${od.openGraph.description}`);
      }
    }
    if (prospect.siteAudit) {
      const a = prospect.siteAudit;
      if (a.cms) auditLines.push(`- CMS / Techno : ${a.cms}${a.cmsVersion ? ` (${a.cmsVersion})` : ''}${a.cmsOutdated ? ' [version/site daté]' : ''}`);
      if (typeof a.seoScore === 'number') auditLines.push(`- Score SEO technique : ${a.seoScore}/100${a.seoIssues?.length ? ` (Points faibles : ${a.seoIssues.slice(0, 3).join(', ')})` : ''}`);
      if (a.siteYear) auditLines.push(`- Année estimée du site : ${a.siteYear}`);
      if (a.socialActivity) auditLines.push(`- Activité réseaux & LinkedIn : ${a.socialActivity}${a.socialFollowers ? ` (${a.socialFollowers} abonnés)` : ''}${a.linkedinDetails ? ` — ${a.linkedinDetails}` : ''}`);
    }
    if (prospect.scoring?.matchedProduct) {
      auditLines.push(`- Offre/Produit le plus adapté (Score ${prospect.scoring.score || 0}/100) : ${prospect.scoring.matchedProduct}`);
      if (prospect.scoring.reasons?.length) {
        auditLines.push(`- Signaux détectés : ${prospect.scoring.reasons.slice(0, 3).join(' | ')}`);
      }
    }

    const prompt = `Rédige un message de prospection B2B ultra-personnalisé en français pour le prospect suivant :
- Entreprise : ${prospect.companyName}
- Secteur / Catégorie : ${prospect.category || 'Entreprise locale'}
- Ville : ${prospect.city || ''}
- Note Google Maps : ${prospect.rating ? `${prospect.rating}/5 (${prospect.reviewCount || 0} avis)` : 'Non renseignée'}
- Site web : ${prospect.website || 'Aucun site détecté'}
- Contexte extrait du site : ${prospect.siteSummary || 'Aucun résumé disponible'}
${auditLines.length ? `\nDonnées dirigeant, Open Data & Audit technique :\n${auditLines.join('\n')}` : ''}

Contexte de l'expéditeur :
- Expéditeur : ${senderName || 'Votre nom'} (${senderRole || 'Votre rôle'})
- Offre / Proposition de valeur : ${offerContext || 'Accompagnement acquisition digitale et visibilité locale'}
- Ton souhaité : ${tone || 'professionnel'}
- Étape de séquence : Étape ${stepIdx} — Objectif : ${stepObjective || 'Premier contact personnalisé'}
${previousSubject ? `- Objet du mail précédent (si relance, rester cohérent dans le fil) : ${previousSubject}` : ''}
${includeUnsubscribe ? '- Inclure à la toute fin une phrase naturelle et polie de sortie (ex: "Si ce n\'est pas d\'actualité, dites-le moi simplement pour que je ne vous relance plus.").' : ''}

Règles anti-spam strictes :
1. Si le nom du dirigeant est connu, adresse-toi directement à lui naturellement (ex: "Bonjour [Prénom Nom],"). Appuie-toi subtilement sur 1 ou 2 constats concrets (activité, ancienneté, site/CMS, SEO ou présence sociale) sans jamais paraître robotique.
2. Aucun mot promotionnel agressif ("gratuit", "100%", "urgent", "offre exceptionnelle").
3. Maximum 110 mots pour le corps de l'e-mail, style conversationnel humain en texte brut (pas de HTML, pas de puces marketing excessives, 0 lien dans le corps).
4. Un objet court (< 55 caractères), sobre et sans majuscules abusives.
5. Génère aussi une variante courte pour WhatsApp (max 50 mots) et une note d'approche LinkedIn adressée au dirigeant (max 45 mots).`;

    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: prompt,
      config: {
        systemInstruction:
          'Tu es un expert en prospection B2B française et délivrabilité Gmail. Tu écris des messages courts, authentiques, personnalisés et orientés prise de rendez-vous sans aucun jargon spam.',
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            subject: { type: Type.STRING, description: 'Objet court de l e-mail (max 55 caractères).' },
            body: { type: Type.STRING, description: 'Corps complet de l e-mail en texte brut.' },
            whatsappMessage: { type: Type.STRING, description: 'Message WhatsApp court et conversationnel.' },
            linkedinMessage: { type: Type.STRING, description: 'Note d approche courte pour LinkedIn.' },
            personalizationAngle: {
              type: Type.STRING,
              description: 'Brève explication de l angle de personnalisation utilisé.',
            },
          },
          required: ['subject', 'body', 'whatsappMessage', 'linkedinMessage', 'personalizationAngle'],
        },
      },
    });

    const parsed = JSON.parse((response.text ?? '{}').trim()) as {
      subject?: string;
      body?: string;
      whatsappMessage?: string;
      linkedinMessage?: string;
      personalizationAngle?: string;
    };

    const subject = parsed.subject || `Question rapide — ${prospect.companyName}`;
    const body = parsed.body || '';
    const spamAudit = analyzeSpamRisk(subject, body, Boolean(includeUnsubscribe));

    res.json({
      subject,
      body,
      whatsappMessage: parsed.whatsappMessage || '',
      linkedinMessage: parsed.linkedinMessage || '',
      personalizationAngle: parsed.personalizationAngle || '',
      spamScore: spamAudit.score,
      spamWarnings: spamAudit.warnings,
    });
  } catch (err: unknown) {
    console.error('Gemini error:', err);
    const message = err instanceof Error ? err.message : 'Erreur lors de la génération IA.';
    res.status(500).json({ error: message });
  }
});

app.post('/api/ai/spam-check', verifyFirebaseAuth, (req: AuthenticatedRequest, res: Response) => {
  const { subject = '', body = '', includeUnsubscribe = true } = req.body as {
    subject?: string;
    body?: string;
    includeUnsubscribe?: boolean;
  };
  res.json(analyzeSpamRisk(subject, body, includeUnsubscribe));
});

async function startServer() {
  const port = Number(process.env.PORT) || 3000;

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`Server listening on http://0.0.0.0:${port}`);
  });
}

startServer();
